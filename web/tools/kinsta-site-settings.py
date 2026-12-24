"""Read menus, redirect rules and allowlisted settings from the SQL dump in a protected Kinsta ZIP.

The result is a private JSON file for an editor to review; nothing is written to the CMS.
Only the WordPress tables named below are parsed. Gravity Forms tables (form entries),
users and every option outside the allowlist are skipped, so secrets stored as options
are never copied. The only thing printed is counts. See docs/wordpress-import.md.
"""

import importlib.util
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
import zipfile

SPEC = importlib.util.spec_from_file_location("media_extract", Path(__file__).with_name("kinsta-media-extract.py"))
media = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(media)
preflight, Rejected = media.preflight, media.Rejected

MAX_SQL = 512 * 1024 * 1024
OLD_HOSTS = {"princetonterraceclub.org", "www.princetonterraceclub.org", "terracefclub.org", "www.terracefclub.org"}
TABLES = ("posts", "postmeta", "terms", "term_taxonomy", "term_relationships", "options", "redirection_items")
# None keeps a scalar option; a tuple keeps only those keys of an array option.
OPTIONS = {
    **dict.fromkeys(("blogname", "blogdescription", "timezone_string", "gmt_offset", "date_format", "time_format",
                     "start_of_week", "posts_per_page", "permalink_structure", "show_on_front", "page_on_front",
                     "page_for_posts")),
    "wpseo_social": ("facebook_site", "instagram_url", "twitter_site", "youtube_url", "linkedin_url"),
    "wpseo_titles": ("separator", "title-home-wpseo", "metadesc-home-wpseo"),
    "et_divi": ("divi_facebook_url", "divi_twitter_url", "divi_instagram_url"),
    "tribe_events_calendar_options": ("eventsSlug", "singleEventSlug", "postsPerPage", "dateWithoutYearFormat"),
}
# Unrolled string patterns: linear even when a damaged dump never closes a quote.
TOKEN = re.compile(r"'[^'\\]*(?:(?:\\.|'')[^'\\]*)*'|\"[^\"\\]*(?:\\.[^\"\\]*)*\"|`[^`]*`|--[^\n]*|/\*.*?\*/|[();,]|\s+|[^'\"`();,\s/-]+|.", re.S)
ESCAPES = {"0": "\0", "b": "\b", "n": "\n", "r": "\r", "t": "\t", "Z": "\x1a", "%": "\\%", "_": "\\_"}


def statements(sql):
    current = []
    for match in TOKEN.finditer(sql):
        token = match.group()
        if token in ("'", '"', "`"):
            raise Rejected("The SQL dump is truncated or damaged.")
        if token == ";":
            yield current
            current = []
        elif not (token.isspace() or token.startswith(("--", "/*"))):
            current.append(token)


def literal(token):
    if token.startswith("'"):
        return re.sub(r"\\(.)|''", lambda m: "'" if m.group(1) is None else ESCAPES.get(m.group(1), m.group(1)),
                      token[1:-1], flags=re.S)
    return None if token.upper() == "NULL" else token


def groups(tokens):
    """Top-level parenthesised groups, each split at its commas."""
    depth, group, cell = 0, [], []
    for token in tokens:
        if token == "(":
            depth += 1
            if depth == 1:
                group, cell = [], []
                continue
        elif token == ")":
            depth -= 1
            if depth == 0:
                yield group + [cell]
                continue
        elif token == "," and depth == 1:
            group.append(cell)
            cell = []
            continue
        if depth:
            cell.append(token)


def read_tables(sql):
    columns, rows = {}, {}
    for statement in statements(sql):
        head = [token.upper() for token in statement[:2]]
        if head == ["CREATE", "TABLE"] or head == ["INSERT", "INTO"]:
            name = next((token.strip("`") for token in statement[2:] if token.startswith("`")), "")
            if not name.endswith(tuple("_" + table for table in TABLES)):
                continue
            start = statement.index("`" + name + "`") + 1
            if head[0] == "CREATE":
                body = next(groups(statement[start:]), [])
                columns[name] = [cell[0].strip("`") for cell in body if cell and cell[0].startswith("`")]
                continue
            values = next((i for i, token in enumerate(statement) if token.upper() == "VALUES"), None)
            if values is None:
                raise Rejected("The SQL dump uses an unsupported INSERT form.")
            named = next(groups(statement[start:values]), None)
            names = [cell[0].strip("`") for cell in named] if named else columns.get(name)
            if not names:
                raise Rejected("The SQL dump does not describe a needed table.")
            for row in groups(statement[values + 1:]):
                if len(row) != len(names):
                    raise Rejected("The SQL dump has a row that does not match its table.")
                rows.setdefault(name, []).append(dict(zip(names, (literal(cell[-1] if cell[-1].startswith("'") else "".join(cell)) if cell else None for cell in row))))
    prefixes = sorted((name[: -len("options")] for name in rows if name.endswith("_options")), key=len)
    if not prefixes:
        raise Rejected("The SQL dump has no WordPress options table.")
    return {table: rows.get(prefixes[0] + table, []) for table in TABLES}


def unserialize(data):
    """PHP serialize() without objects or references."""
    def parse(at):
        kind = data[at:at + 2]
        if kind == b"N;":
            return None, at + 2
        if kind in (b"b:", b"i:", b"d:"):
            end = data.index(b";", at + 2)
            raw = data[at + 2:end].decode()
            return (raw == "1" if kind == b"b:" else int(raw) if kind == b"i:" else float(raw)), end + 1
        if kind == b"s:":
            colon = data.index(b":", at + 2)
            start, size = colon + 2, int(data[at + 2:colon])
            if size < 0 or data[start + size:start + size + 2] != b'";':
                raise ValueError("string")
            return data[start:start + size].decode("utf-8", "replace"), start + size + 2
        if kind == b"a:":
            colon = data.index(b":", at + 2)
            count = int(data[at + 2:colon])
            at, result = colon + 2, {}
            for _ in range(count):
                key, at = parse(at)
                result[key], at = parse(at)
            return result, at + 1
        raise ValueError("unsupported")
    value, end = parse(0)
    if end != len(data):
        raise ValueError("trailing")
    return value


def scalar(value):
    return value[:2000] if isinstance(value, str) else value if isinstance(value, (int, float, type(None))) else None


def settings_from(rows, skipped):
    out = {}
    for row in rows:
        name = row.get("option_name")
        if name not in OPTIONS:
            continue
        keys = OPTIONS[name]
        if keys is None:
            out[name] = scalar(row.get("option_value"))
            continue
        try:
            value = unserialize((row.get("option_value") or "").encode())
            out[name] = {key: scalar(value[key]) for key in keys if key in value}
        except (ValueError, TypeError, IndexError, RecursionError):
            skipped.append({"option": name, "reason": "unreadable"})
    return out


def target_of(meta, hosts, redirects, by_path, planned):
    kind = meta.get("_menu_item_type")
    object_id = int(meta.get("_menu_item_object_id") or 0)
    if kind == "post_type":
        if object_id in redirects:
            return {"path": redirects[object_id]}
        return {"unresolved": "no-public-route" if object_id in planned else "not-in-plan", "targetWpId": object_id}
    if kind != "custom":
        return {"unresolved": str(kind or "unknown")[:40], "termOrObjectId": object_id}
    url = meta.get("_menu_item_url") or ""
    if not url or url.startswith("#"):
        return {"unresolved": "placeholder"}
    parts = urlsplit(url)
    if parts.scheme in ("mailto", "tel"):
        return {"url": url}
    if parts.scheme not in ("", "http", "https"):
        return {"unresolved": "scheme"}
    if parts.hostname and parts.hostname.lower() not in hosts:
        return {"url": url}
    path = parts.path.rstrip("/") or "/"
    anchor = "#" + parts.fragment if parts.fragment else ""
    if not parts.query and path == "/":
        return {"path": "/" + anchor}
    if not parts.query and path in by_path:
        return {"path": by_path[path] + anchor}
    return {"unresolved": "no-new-path", "oldUrl": url}


def locations_from(rows):
    """Menu term ID to its theme locations, from the active theme's mods. Nothing else in that option is read."""
    options = {row.get("option_name"): row.get("option_value") for row in rows}
    try:
        mods = unserialize((options.get("theme_mods_" + (options.get("stylesheet") or "")) or "").encode())
        chosen = {}
        for location, term in mods["nav_menu_locations"].items():
            if int(term) > 0:
                chosen.setdefault(int(term), []).append(str(location)[:60])
        return chosen
    except (ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError):
        return {}


def menus_from(tables, plan):
    redirects = {item["wpId"]: item["destination"] for item in plan.get("redirects", [])}
    by_path = {item["sourcePath"].rstrip("/") or "/": item["destination"] for item in plan.get("redirects", [])}
    titles = {doc["wpId"]: doc["data"].get("title") for doc in plan["docs"]}
    hosts = OLD_HOSTS | ({urlsplit(doc["data"].get("sourceUrl") or "").hostname for doc in plan["docs"]} - {None})
    names = {row["term_id"]: row for row in tables["terms"]}
    menus = {row["term_taxonomy_id"]: names[row["term_id"]] for row in tables["term_taxonomy"]
             if row.get("taxonomy") == "nav_menu" and row.get("term_id") in names}
    member = {row["object_id"]: row["term_taxonomy_id"] for row in tables["term_relationships"]
              if row.get("term_taxonomy_id") in menus}
    meta = {}
    for row in tables["postmeta"]:
        if (row.get("meta_key") or "").startswith("_menu_item_"):
            meta.setdefault(row["post_id"], {})[row["meta_key"]] = row.get("meta_value")
    located = locations_from(tables["options"])
    result = {key: {"termId": int(term["term_id"]), "name": term["name"], "slug": term["slug"],
                    **({"locations": located[int(term["term_id"])]} if int(term["term_id"]) in located else {}),
                    "items": []} for key, term in menus.items()}
    for row in tables["posts"]:
        if row.get("post_type") != "nav_menu_item" or row.get("post_status") != "publish" or row.get("ID") not in member:
            continue
        item = meta.get(row["ID"], {})
        wp_id = int(item.get("_menu_item_object_id") or 0)
        result[member[row["ID"]]]["items"].append({
            "wpId": int(row["ID"]), "parent": int(item.get("_menu_item_menu_item_parent") or 0) or None,
            "order": int(row.get("menu_order") or 0),
            # A taxonomy item's object ID is a term ID, which must not be looked up among posts.
            "title": row.get("post_title") or (titles.get(wp_id) if item.get("_menu_item_type") == "post_type" else None) or "",
            **target_of(item, hosts, redirects, by_path, titles)})
    for menu in result.values():
        menu["items"].sort(key=lambda item: (item["order"], item["wpId"]))
    return sorted(result.values(), key=lambda menu: menu["slug"])


def redirect_rules(rows):
    rules, skipped = [], 0
    for row in rows:
        source, target = row.get("url") or "", row.get("action_data") or ""
        if (row.get("status") != "enabled" or row.get("action_type") != "url" or row.get("regex") != "0"
                or not source.startswith("/") or target.startswith("a:") or not target):
            skipped += 1
            continue
        rules.append({"source": source, "target": target, "code": int(row.get("action_code") or 301)})
    return rules, skipped


def extract(zip_path, plan_path, out):
    report = preflight.inspect(zip_path)
    plan = media.read_plan(plan_path)
    if not out.is_absolute() or os.path.lexists(out):
        raise Rejected("The output must be a new absolute file.")
    media.private_output(out)
    with zipfile.ZipFile(zip_path) as archive:
        # The same file the preflight accepted: the one SQL dump beside the public directory.
        members = {preflight.entry_path(info): info for info in archive.infolist() if not info.is_dir()}
        root = next(path[:-2] for path in members if len(path) in (2, 3) and path[-2:] == ("public", "wp-load.php"))
        dump = next(info for path, info in members.items() if path[:-1] == root and path[-1].lower().endswith(".sql"))
        if dump.file_size > MAX_SQL:
            raise Rejected("The SQL dump exceeds the supported size.")
        tables = read_tables(archive.read(dump).decode("utf-8", "replace"))
    skipped = []
    rules, skipped_rules = redirect_rules(tables["redirection_items"])
    result = {"schemaVersion": 1, "kind": "wp-site-settings", "planSha256": plan["planSha256"],
              "archiveSha256": report["sha256"], "menus": menus_from(tables, plan),
              "settings": settings_from(tables["options"], skipped), "redirectRules": rules,
              "skipped": skipped, "skippedRedirectRules": skipped_rules}
    with open(os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as handle:
        json.dump(result, handle, indent=2)
        handle.write("\n")
    return {"menus": len(result["menus"]), "menuItems": sum(len(menu["items"]) for menu in result["menus"]),
            "unresolvedItems": sum("unresolved" in item for menu in result["menus"] for item in menu["items"]),
            "settings": len(result["settings"]), "redirectRules": len(rules),
            "skippedRedirectRules": skipped_rules, "skippedOptions": len(skipped)}


def main(args):
    if len(args) != 3:
        print("Usage: kinsta-site-settings.py /private/backup.zip /private/plan.json /private/new-settings.json", file=sys.stderr)
        return 2
    try:
        result = extract(*(Path(arg) for arg in args))
    except Rejected as error:
        print(str(error), file=sys.stderr)
        return 1
    except Exception:  # error text can quote private content
        print("Site settings extraction failed.", file=sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
