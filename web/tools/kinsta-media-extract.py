"""Copy the plan's media originals out of a protected Kinsta ZIP into a private directory.

Only `public/wp-content/uploads/` members that the import plan references, of an
allowed type, are copied. The SQL dump, plugins, themes and configuration are
never read as data, and nothing under a Gravity Forms upload directory (form
submissions) is ever copied. Output names are WordPress IDs; the only thing
printed is counts. See docs/wordpress-import.md.
"""

import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit
import zipfile

SPEC = importlib.util.spec_from_file_location("preflight", Path(__file__).with_name("kinsta-backup-preflight.py"))
preflight = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preflight)

MAX_FILE = 10 * 1024 * 1024  # the CMS upload limit
MAX_PLAN = 128 * 1024 * 1024
TYPES = {
    "image/jpeg": (".jpg", lambda data: data[:3] == b"\xff\xd8\xff"),
    "image/png": (".png", lambda data: data[:8] == b"\x89PNG\r\n\x1a\n"),
    "image/webp": (".webp", lambda data: data[:4] == b"RIFF" and data[8:12] == b"WEBP"),
    "application/pdf": (".pdf", lambda data: data[:5] == b"%PDF-"),
}
Rejected = preflight.Rejected


def relative_upload(data):
    """Path under wp-content/uploads as parts, or None when the plan gives nothing safe."""
    source = data.get("sourceFile")
    if not source:
        path = unquote(urlsplit(data.get("sourceUrl") or "").path)
        _, found, source = path.partition("/wp-content/uploads/")
        if not found:
            return None
    parts = tuple(source.split("/"))
    if any(part in ("", ".", "..") or "\\" in part or ":" in part or any(ord(c) < 32 for c in part) for part in parts):
        return None
    return parts


def read_plan(path):
    if path.stat().st_size > MAX_PLAN or path.stat().st_mode & 0o077:
        raise Rejected("The plan must be a private file of reasonable size.")
    plan = json.loads(path.read_bytes())
    if plan.get("kind") != "wp-import-plan" or not isinstance(plan.get("planSha256"), str):
        raise Rejected("This is not a WordPress import plan.")
    return plan


def private_output(out):
    if not out.is_absolute() or os.path.lexists(out):
        raise Rejected("The output must be a new absolute directory.")
    parent = out.parent.resolve(strict=True)
    if any((path / ".git").exists() for path in (parent, *parent.parents)):
        raise Rejected("The output must be outside every Git checkout.")
    info = parent.stat()
    if info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise Rejected("The output's parent directory must be private and owned by you.")


def extract(zip_path, plan_path, out):
    report = preflight.inspect(zip_path)
    plan = read_plan(plan_path)
    private_output(out)
    out.mkdir(mode=0o700)
    files, skipped = [], []
    with zipfile.ZipFile(zip_path) as archive:
        members = {preflight.entry_path(info): info for info in archive.infolist() if not info.is_dir()}
        root = next(path[:-2] for path in members if len(path) in (2, 3) and path[-2:] == ("public", "wp-load.php"))
        uploads = root + ("public", "wp-content", "uploads")
        for doc in plan["docs"]:
            if doc.get("collection") != "media":
                continue
            wp_id, data = doc["wpId"], doc["data"]
            if type(wp_id) is not int or wp_id <= 0:
                raise Rejected("The plan has an invalid media ID.")
            parts = relative_upload(data)
            mime = data.get("mimeType")
            member = members.get(uploads + parts) if parts else None
            reason = None
            if parts is None:
                reason = "no-upload-path"
            elif any(part.lower().startswith("gravity") for part in parts):
                reason = "gravity-forms-excluded"
            elif mime not in TYPES:
                reason = "type-not-allowed"
            elif member is None:
                reason = "not-in-archive"
            elif not 0 < member.file_size <= MAX_FILE:
                reason = "empty-or-too-large"
            if reason is None:
                content = archive.read(member)
                if not TYPES[mime][1](content):
                    reason = "content-does-not-match-type"
            if reason:
                skipped.append({"wpId": wp_id, "reason": reason})
                continue
            stored = f"{wp_id}{TYPES[mime][0]}"
            with open(os.open(out / stored, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as handle:
                handle.write(content)
            # The website drops media URLs whose name starts with punctuation or holds "..", so neither may be stored.
            safe = "".join(c if c.isascii() and (c.isalnum() or c in "._-") else "-" for c in parts[-1])
            name = re.sub(r"\.{2,}", ".", safe)[-120:].lstrip("._-")
            files.append({"wpId": wp_id, "file": stored, "name": name if "." in name else stored, "mimeType": mime,
                          "bytes": len(content), "sha256": hashlib.sha256(content).hexdigest()})
    manifest = {"schemaVersion": 1, "kind": "wp-import-media-manifest", "planSha256": plan["planSha256"],
                "archiveSha256": report["sha256"], "files": files, "skipped": skipped}
    with open(os.open(out / "manifest.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as handle:
        json.dump(manifest, handle, indent=2)
        handle.write("\n")
    reasons = {}
    for item in skipped:
        reasons[item["reason"]] = reasons.get(item["reason"], 0) + 1
    return {"extracted": len(files), "extractedBytes": sum(item["bytes"] for item in files), "skipped": reasons}


def main(args):
    if len(args) != 3:
        print("Usage: kinsta-media-extract.py /private/backup.zip /private/plan.json /private/new-directory", file=sys.stderr)
        return 2
    try:
        result = extract(*(Path(arg) for arg in args))
    except Rejected as error:
        print(str(error), file=sys.stderr)
        return 1
    except Exception:  # error text can quote private names or bytes
        print("Media extraction failed. Remove any partial output directory before retrying.", file=sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
