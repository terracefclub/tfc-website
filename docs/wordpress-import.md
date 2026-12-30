# WordPress to Payload import job

Repeatable, repo-local tooling that turns a WordPress WXR export into Payload documents. It builds on the
[parity plan](wordpress-parity-plan.md) and reuses the offline preflight's bounded, strict WXR parser
(`web/tools/wxr-preflight.ts`, `loadWxr`/`readWxr`); there is no second parser.

**Status.** Dry run and apply are verified against the synthetic fixture and the local preview database only.
The real export has had dry runs (aggregate counts below) and a rehearsal apply on a throwaway local database, and **no apply to any real target**. Media bytes, menus and plugin
settings wait for the Kinsta backup ZIP (see [What the Kinsta ZIP adds](#what-the-kinsta-zip-adds)). Historical
Gravity Forms entries are excluded, as the owner decided.

## Architecture and why

Two stages joined by a private plan file:

| Stage | Where | Does | Why here |
| --- | --- | --- | --- |
| Plan / dry run | `web/tools/wp-import/` | Parse WXR, map, sanitize, hash, build redirects and the reconciliation report. Pure: no database, network or clock. | The strict parser's dependency (`@rgrove/parse-xml`) lives in `web/`; CI runs these tests without PostgreSQL. |
| Apply / CMS dry run / rollback | `cms/tools/wp-import.ts` | Reads the plan, validates it again, and writes through Payload's **local API** with the run ledger. | Payload hooks, access rules, drafts/versions and migrations are owned by `cms/`; the local API reuses them and gives real transactions. |

`web/tools/wp-import/plan-schema.ts` and `sanitize.ts` are dependency-free and shared by both stages. The applier
re-validates every plan (hash seal, field allowlist per collection, URL/slug/date shapes, and re-checks every HTML
field with the sanitizer), so a hand-edited plan cannot smuggle unsafe markup or unknown fields into the CMS. Publication is *derived* during
validation, not trusted from the plan: a document may be published only if its source status is `publish`, it is not
password protected, its `wpStatus` equals the source status, `wpReviewFlags` equals its flags and none is a blocking
flag; redirect destinations are re-derived from the document slug. **The plan hash is an integrity check, not
authenticity**: anyone who can write the plan file can re-seal it, so keep plan files private and only apply plans you
generated. Blocking review flags and sanitizer findings are
**supplied by the plan**; the applier re-derives only these from the stored text, with the planner's own functions: HTML safety, `empty-body` (a post or page body under 200 characters) and `leftover-shortcode` (a document must carry the flag or its `-reviewed` form), plus publication eligibility, flag consistency and redirect destinations. It **cannot** re-derive the other flags (`divi-layout-review`, the builder, form and plugin shortcode flags, event date and media flags), because they depend on source markup and metadata the plan does not carry, so a consistently rewritten plan can still clear those. The applier also cannot verify that a `-reviewed` flag came from an override file: a re-sealed plan can set one and publish an empty or shortcode-only body. Treat the plan file as trusted operator input protected by its file mode, and
re-run the planner from the WXR instead of ever editing a plan. Validation cannot know the real WordPress status of a record whose status fields were rewritten consistently.

The plan file holds titles and bodies. Treat it like the export itself: a private, owner-only directory outside every
Git checkout, never committed. Both tools create their outputs exclusively with mode `0600` (existing files and
symlinks are refused) using the same writer as the preflight (`web/tools/private-output.ts`).

## Commands

From the repository root; `EXPORT` is the protected WXR, `PRIV` an existing `0700` directory **outside every Git checkout**.
Use a directory such as `~/.terrace-private` (`mkdir -m 700 ~/.terrace-private`), never `.state/` or any other path inside a
checkout: the tools refuse a directory that has a `.git` anywhere above it **even when Git ignores it**, because an ignored file is
one `git add -f`, backup or sync away from leaving the machine. The refusal says why in fixed text and never quotes the path.

```sh
# 1. Dry run: reads the WXR, writes ONLY the safe reconciliation report. Nothing else is touched.
direnv exec web bun web/tools/wp-import/import.ts dry-run --report $PRIV/wp-import-dryrun-DATE.safe.json < $EXPORT

# 2. Plan: same, plus the full private plan the CMS stage applies. Add --reviewed $PRIV/review.json after you reviewed documents
#    (see "Content quality gates"); `buildPlan` itself refuses to run against a stale route manifest (see "Redirect map").
direnv exec web bun web/tools/wp-import/import.ts plan --out $PRIV/wp-import-plan.json --report $PRIV/plan-report.json < $EXPORT

# 3. Against the local preview CMS (`tools/local-stack`, migrations applied; see docs/local-preview.md):
cd cms
direnv exec . tools/with-local bun tools/wp-import.ts dry-run  --plan $PRIV/wp-import-plan.json --report $PRIV/cms-dryrun.json
direnv exec . tools/with-local bun tools/wp-import.ts apply    --plan $PRIV/wp-import-plan.json --report $PRIV/cms-apply.json
# 4. Later, publish the eligible drafts that are already imported (journaled; see "Publishing already-imported drafts"):
direnv exec . tools/with-local bun tools/wp-import.ts publish  --plan $PRIV/wp-import-plan.json --report $PRIV/cms-publish.json [--dry-run]
direnv exec . tools/with-local bun tools/wp-import.ts rollback --run wpimport-YYYYMMDDHHMMSS-abcdef
```

`bun run import:wordpress -- ...` is the same entry point from `web/` and `cms/`. Apply options: `--publish`,
`--run-id ID` (default generated), `--overwrite-edited`. Publish options: `--run-id ID`, `--dry-run`. Rollback option: `--discard-edits`. Every
writing command also takes `--confirm-production`, required against a production target (see "Production target"). The CMS tool refuses a
non-local `DATABASE_URI` (Unix socket or loopback only) unless `--allow-nonlocal-database` is passed for an approved
target. "Local" means a Unix-socket `host=` path or loopback host; an empty host does not count (libpq would fall back to `PGHOST`), `PGHOST` must itself be unset or local, and loopback also admits an SSH tunnel to a remote database, so the flag guards intent rather than topology. A `hostaddr`, a comma in a host, or any query parameter other than `host`, `port`, `user`, `password`, `sslmode` and `application_name` makes the database not local, for the applier and the roster tool alike. Terminal output is always aggregate counts and fixed error text, never record contents, paths or URLs.
The plan path must be absolute, like every report path.

**Production target.** On a host the production PostgreSQL is itself a local socket, so the local-database guard alone cannot tell a rehearsal from
production. The applier therefore decides "production" exactly as the roster tool does: a public deployment (`CMS_PUBLIC_DEPLOYMENT=1`, which the
host's CMS environment always sets; no other spelling counts), or a database that is not local, whatever that variable says. Every command that
writes (`apply`, `publish` without `--dry-run`, `rollback`) to a production target needs `--confirm-production`, and in a public deployment also the
valid production configuration; `dry-run` and `publish --dry-run` need neither, and a local rehearsal database needs neither flag. So an approved
non-local target takes both `--allow-nonlocal-database` and, for writes, `--confirm-production`. The one difference from the roster tool: the roster
tool refuses a non-local database without `CMS_PUBLIC_DEPLOYMENT=1` as an inconsistent configuration, while the applier accepts it as an approved
target named by `--allow-nonlocal-database` (CI's fixture run uses that against its database service). A production apply is still a separate, explicit operator decision taken after a
verified backup and a rehearsal of the same plan against a local copy.

### Running the applier on a host

The CMS release bundle ships this CMS applier as `bin/wp-import`: the same command line built for Node (`tools/release/README.md`, "Operator tools"),
so a host needs no Bun and no source checkout. Planning (steps 1 and 2) stays on the operator's machine with the export; only the private plan file
goes to the host. Run it like `bin/sweep`: as the CMS's own operating-system account, with exactly the CMS runtime environment of `bin/start`. The
plan, its directory and the reports must belong to that account (mode 0600 in an owner-only directory outside every Git checkout), and every path must be absolute:

```sh
/path/to/release/cms/bin/wp-import dry-run --plan /private/dir/wp-import-plan.json --report /private/dir/prod-dryrun.json
/path/to/release/cms/bin/wp-import apply   --plan /private/dir/wp-import-plan.json --report /private/dir/prod-apply.json --confirm-production
```

A host whose `DATABASE_URI` names a user with an empty host (`postgresql://user@/db?host=/socket/dir`, the Womb form) counts as not local, so
there every command also needs `--allow-nonlocal-database`.

On a Womb host the CMS environment is a root-only file rendered by the secret manager, and the platform provides
`terrace-cms-tool wp-import ARGS...` (root only), which runs `bin/wp-import` with it as the CMS account; the operator procedure is in
[`docs/website-host.md`](https://github.com/terracefclub/womb/blob/trunk/docs/website-host.md) in the infrastructure repository. It is proven in VM tests only; nothing has been run on a real host. Do not copy or `source` the rendered file by hand.

### Trying the synthetic fixture

The committed plan `cms/test/fixtures/wp-import-plan.synthetic.json` is checked out by Git with mode `0644`, and the CMS tool refuses any plan that
group or others can read (the mode check is deliberately not relaxed for fixtures). To try it, copy it into your private directory first:

```sh
PRIV=~/.terrace-private   # mkdir -m 700 $PRIV once; outside every Git checkout
cp cms/test/fixtures/wp-import-plan.synthetic.json $PRIV/fixture-plan.json && chmod 600 $PRIV/fixture-plan.json
cd cms
direnv exec . tools/with-local bun tools/wp-import.ts dry-run --plan $PRIV/fixture-plan.json --report $PRIV/fixture-dryrun.json
direnv exec . tools/with-local bun tools/wp-import.ts apply   --plan $PRIV/fixture-plan.json --report $PRIV/fixture-apply.json --run-id wpimport-fixture-1
direnv exec . tools/with-local bun tools/wp-import.ts rollback --run wpimport-fixture-1
```

Without the `chmod`, the tool prints that the plan file must be readable only by its owner and should be copied outside the checkout with mode 0600; it never prints the path or any content.
`cms/test/wp-import-fixture-cli.test.ts` runs these steps (and the refusals) so the documented path cannot rot.

Regenerate the committed synthetic plan used by the CMS tests: `direnv exec web bun web/tools/wp-import/write-fixture-plan.ts`.

## Identity and idempotency

Every imported document carries `wpId` (WordPress post ID, unique index) and `wpGuid`, plus `wpStatus`,
`wpPasswordProtected`, `wpReviewFlags`, `wpContentHash`, `wpAppliedHash` and `wpImportRun`. They exist on Media, Events,
Newsletters, Initiatives and the new Posts and Pages collections (Redirects carry the ID, hashes and run). Migration
`20261119_014504` adds the columns, the new collections and the run ledger. Only the importer writes them (field access
denies API updates; staff can read, the public API never sees them).

For each plan document the applier looks up `wpId` and decides:

- **create** when none exists;
- **skipped / unchanged** when the stored `wpContentHash` equals the plan's `targetHash`;
- **skipped / locally-edited** when an editor changed the document since the import (the stored `wpAppliedHash` no
  longer matches the newest saved state, including draft-only saves). Source changes never clobber editors. Re-run with
  `--overwrite-edited` to take the source anyway;
- **update** otherwise, clearing fields the source no longer supplies. Updates never change publication status, and an update to an already **published** document is written as a draft version, so the public page does not change until an editor reviews and publishes it (the `wp*` hashes on the live row move with it, and the applied hash is also stamped on the draft version so publishing that draft keeps re-runs idempotent).

Applying the same plan twice therefore yields identical state and writes nothing (tested). Re-running after a changed
export updates only what changed.

## Mapping

| WordPress | Target | Notes |
| --- | --- | --- |
| `post` with a newsletter category/title **and** a PDF attachment (child attachment or linked upload) | Newsletters | Issue date from the GMT date. No issue date: unmapped. Never guessed from name alone. |
| other `post` | Posts (new) | Sanitized `bodyHtml`, excerpt, categories, tags, SEO, display-name byline, featured media. Served at `/news/` and `/news/{slug}/`. |
| `page` | Pages (new) | Same fields plus parent ID and menu order. Pages already living at `/about`, `/contact`, `/donate`, `/merchandise`, `/shows-archive`, `/newsletter`, `/events`, `/initiatives` are marked served-in-place. Others target `/pages/{slug}`, served by the frontend. |
| `tribe_events` | Events | `_EventStartDateUTC`/`EndDateUTC` are the instants. Local times, timezone string and all-day flag are kept. Venue name and address and organizer name are stored as text (no emails, phones or sites). Category from event category terms, defaulting to `community` with a review flag. |
| `project` | Initiatives | Summary from the excerpt. |
| `attachment` | Media, **reference only** | `sourceUrl`, `sourceFile`, alt, caption, mime (from extension), width/height from attachment metadata. No bytes, never public. |
| venues, organizers | folded into Events | Not standalone documents (reason `embedded-in-events-not-standalone`). |
| nav menu items, Divi layouts, custom CSS, global styles | unmapped (menus come from the [SQL dump](#importing-the-menus)) | Reasons `menus-need-database-backup-or-review`, `divi-layout-library-not-imported`, `theme-styles-not-imported`. |
| trash, auto-draft, revision, unknown type/status, duplicate or invalid IDs | unmapped | Never imported, listed with a reason. |

Event date policy: when the UTC pair is missing and the zone is a recognized IANA zone the local time is converted;
a WordPress fixed offset (`UTC-4`) is applied as that fixed offset, never guessed into a DST-aware zone, and is
flagged `event-timezone-review`. No dates, or an unconvertible zone, means no event. An end not after the start is
dropped and flagged. A missing venue becomes "Location to be confirmed" and is flagged.

Slugs are normalized per collection; the lowest WordPress ID keeps a duplicated slug and the rest get `-{id}`
(`slug-deduplicated`). A slug already taken by a non-imported document gets `-wp{id}`.

### Status and publication

Everything is created as a **draft** unless apply is run with `--publish`, and then only documents the plan marks
eligible: source status `publish`, no password, and no blocking review flag (`unsafe-html-stripped`,
`builder-code-dropped`, `form-shortcode-dropped`, `plugin-shortcode-dropped`, `event-date-review`,
`event-timezone-review`, `event-venue-missing`, `event-end-invalid`, `media-bytes-pending`, and the content gates
`empty-body`, `leftover-shortcode` and `divi-layout-review` below). Draft, pending, private,
future and password-protected sources stay drafts (staff-only); passwords are never copied. Items referencing
reference-only media cannot publish until bytes exist, because the Events/Newsletters/Initiatives publish hooks
require public media. `--publish` only affects documents created by that run (a run that publishes nothing says so in its report `notes`);
to publish drafts that are already imported use the `publish` command, or publish in the CMS.

### Content quality gates

Publication eligibility also needs content an editor would accept. The planner flags, and **blocks from `--publish`** and from
the `publish` command:

| Flag | When | Why it blocks |
| --- | --- | --- |
| `empty-body` | A post or page whose sanitized body has fewer than 200 characters of text (`minBodyTextChars` in `web/tools/wp-import/content-gates.ts`): a heading with little else, or a body that is only a shortcode. Events and initiatives (short summaries) are not gated. | The page would be nearly blank. |
| `leftover-shortcode` | Any WordPress shortcode that survives conversion in a post, page, event or initiative: `[name key=value ...]` with an attribute, a closing `[/name]`, or a bare `[name]` whose name contains `_` or `-` (`[tt-event ...]`). Ordinary bracketed prose (`[sic]`, `[1]`, `[citation needed]`) does not match. | Raw shortcode text would appear on the page. |
| `divi-layout-review` | The source used the Divi builder (`_et_pb_use_builder`). | The layout was flattened to text and basic HTML; an editor must compare it with the old page. |

The safe report lists the **distinct leftover shortcode names with the number of documents** (names only, never attributes or
surrounding text) under `contentGates.leftoverShortcodeNames`. `unresolved-links` (next section) does not block.

**Per-document override after review.** Open the document in the CMS draft (or the old page), decide it is fine, then record
that decision for that document only in a private JSON file passed to the planner with `--reviewed`:

```json
{ "kind": "wp-import-review", "schemaVersion": 1,
  "reviewed": [ { "ordinal": 17, "sourceHash": "<64 hex from the safe report>", "flags": ["divi-layout-review"] } ] }
```

`ordinal` and `sourceHash` come from the safe report's `documents` list. Only `divi-layout-review`, `empty-body` and
`leftover-shortcode` can be cleared; the flag becomes `<flag>-reviewed` (non-blocking, still visible in `wpReviewFlags`), so
the review is on record. A decision applies only while the document's source hash is unchanged: if the export changes that
record the decision is ignored (`reviewsUnmatched` counts them) and the flag blocks again. Every other blocking flag stays
non-overridable. The applier re-validates that a `-reviewed` flag exists only for those three flags and never next to its original.
The plan schema is now **version 2**; a version 1 plan is refused (plan again from the export).

### Publishing already-imported drafts

`apply --publish` only affects documents created by the same run, so an operator who imported drafts first used to have to roll
back to publish. `publish --plan PLAN` does it explicitly: it validates the plan, then publishes each plan document that is
**publish-eligible, already imported as a draft, still exactly as imported, and not edited**, as its own journaled run
(`wp-import-runs`/`wp-import-journal`). It never touches a document that is already published (`already-published`), that an editor
changed since the import, drafts included (`locally-edited`), whose stored content differs from this plan (`differs-from-plan`), that was never imported
(`not-imported`), or that the plan does not mark eligible. Redirect rows of each published document are activated by the same transaction
(next section) and the report says how many (`redirectsActivated`). `--dry-run` reports what would be published and writes nothing.
It is safe to repeat. `rollback --run ID` of a publish run sets exactly those documents back to draft (their redirects deactivate with them) and refuses with
`status-changed-since-import` if an editor changed a document's publication since.

### HTML and shortcodes

Bodies pass through `convertBody`: Divi layout shortcodes are stripped keeping their text; `et_pb_image`,
`et_pb_button`, `et_pb_blurb` title, `caption` and `embed` are converted; Gravity Forms and plugin shortcodes are
dropped and flagged; Divi code modules are dropped whole. A tokenizing allowlist sanitizer then keeps only basic
text, list, table, link and image elements, drops every other attribute, requires `http`, `https`, `mailto`, `tel` or
relative URLs (entity-decoded and control-character-stripped before checking), removes script/style/iframe/object/embed/
form/svg/math and similar **with their contents**, drops comments and declarations, and always escapes text. Output is a
fixed point (`isSafeHtml`), checked again by the applier and, as defence in depth, by a CMS hook on Posts/Pages. Sources
that needed stripping are flagged and never auto-published. Events and Initiatives store plain text because the current
frontend renders textareas as text.

## Redirect map

For every published, unprotected mapped item the plan lists old path to new path. Only path-only URLs on the known
Terrace hosts are representable by the Redirects collection (`/a/b`, no query, dots or percent-encoding). Others are
listed as unmapped with `redirect-query-or-fragment-route`, `redirect-foreign-origin`, `redirect-unrepresentable-path`,
`redirect-site-root` or `redirect-duplicate-source-path`; queries are never dropped to force a match. Source paths
are stored without the trailing slash; the redirect layer must trim one trailing slash before lookup (the tests use
`resolveOldUrl`, which does). Dry runs put the map in the report; apply writes it to `redirects` as 301s with
`active: false` until the target is published, so nothing public redirects to a draft. **Publication keeps the rows in step in the CMS**:
`afterChange`/`afterDelete` hooks on Posts, Pages, Events, Newsletters and Initiatives (`cms/src/collections/redirect-sync.ts`) activate the importer's
redirect rows of a document when an editor (or the `publish` command) publishes it and deactivate them on unpublish or delete, inside the same
transaction, without re-running `apply`. A draft saved over a published document does not unpublish it, so its redirect stays active; a renamed slug moves the
destination along. Only a row that belongs to the document is touched: it carries the importer's run id, the document's WordPress ID, its destination is
that collection's route and nobody edited it since the importer wrote it (an editor-changed row is theirs). Activation also needs the same-site rules:
a local source that is not a route the site serves or reserves (below), a local destination and a source different from the destination; deactivation is
always allowed. The hook keeps the importer's hashes consistent, so the next `apply` finds the row unchanged, and `rollback` does not count the
activation flip as an edit. Served-in-place pages need no row. Sources that are, or sit under (case-insensitively), routes the new site serves or reserves are never redirected (`redirect-reserved-route`), and a source equal to its destination is skipped (a WordPress page at `/join` or `/apply` therefore gets no row: the site has those routes). **The reserved list is derived, not hand-kept**: `web/tools/route-manifest.ts` scans `web/src/routes` (a directory with a `+page` or `+server` file is a route; a route with a dynamic segment reserves everything below its static part) and writes the checked-in manifests `web/src/lib/route-manifest.ts` and `cms/src/lib/route-manifest.ts`, plus the explicit prefixes (`/members`, `/auth`, `/preview`, `/api`, `/admin`, `/_app`, `/events`, `/newsletter`, `/news`, `/pages`, `/donate`). `bun test` fails when either manifest no longer matches the route tree, and the planner refuses to run against a stale one (`bun web/tools/route-manifest.ts` regenerates them), so a new route can never be shadowed or yield a dead row. The planner, the applier's validation, the website's redirect consumer and the CMS hook all use that one list. Existing redirects on the same source path
that the importer did not create are left alone (`source-path-taken`).  The frontend consumes the active rows (see [Frontend](#frontend)).

### Links in imported bodies

The planner audits the links of every post and page body (paths only, offline). Two non-fatal findings are reported in the safe
report under `links` and flag the document `unresolved-links` (**non-blocking**):

- **Unresolved internal targets**: a link to the old site (relative, or on the old hosts) that the new site will not answer once the plan is applied with
  `--publish`: not an app route, not a redirect source of a publish-eligible document and not the new path of one. A link to a document that stays a draft counts
  too (it would 404 until that document is published), and so does a link with a query string (the redirect layer never matches one).
  Listed once each as `unresolvedInternalTargets`.
- **Old-site upload links**: links and images that point at `/wp-content/uploads/...`, absolute (`https://<old host>/wp-content/uploads/...`) or relative. They keep working only while the old site
  is up, so they break at cutover; the render policy already drops body images that are not on the CMS media path. Listed once each as `oldSiteUploadLinks`
  with per-document counts (`perDocument`: ordinal, unresolved targets, upload links, upload images).

Once the originals are attached, the [`finish-media` step](#upload-links-and-pending-media) rewrites upload links and images
that match an attached file to the local media path. The planner itself downloads and rewrites nothing.

## Credential scan

The export, and anything pasted into a WordPress page, may hold passwords or keys. The planner and the applier both check
before anything is written (`web/tools/wp-import/credential-scan.ts`). A finding names a place (collection and source
ordinal, field) and a rule, **never the text**, plus a 16-character ID bound to that text.

| Where | On a finding |
| --- | --- |
| What would be imported: every field of every plan document, redirect paths, the `menus` of the settings file | **Refused.** `plan` writes no plan; every applier command that takes `--plan` (the dry run too) stops before the database is opened, so there is no document, run or journal row. Exit status 1. `rollback` is not checked |
| Anywhere else in the export (post meta that is not imported, comments, skipped records) | Listed on standard error and in the report's `credentialScan.exportFindings`; the plan is still written. Change a real credential anyway |

A plan, settings file or export that cannot be read, or a scan that fails, also stops the command.

It looks for private keys and common token formats (GitHub, GitLab, Slack, Stripe, AWS, Google, SendGrid, Mailchimp,
JWT); values given to names such as `password` or `API_KEY`, in code, SQL rows or a sentence; authorization headers;
passwords in addresses and on command lines; `define(...)` keys, salts and passwords; PHP-serialized options and post
meta; WordPress application passwords as WordPress shows them; `meta_key`/`option_name` and name/value rows whose name is
a credential's; and base64 wrapping any of these, at most twice. The rules follow Womb's `tools/windmill-import-plan.py`,
narrowed for prose. A label and its value in neighbouring table cells or blocks are read as `label: value`. A link with a
`?token=` (or similar) value is flagged on purpose, since such a link often grants access; accept it if it does not.

**For a real finding**, change the credential where it is used, remove it from WordPress, then export and plan again.
**For a false alarm**, read the whole named field, then pass its ID to both stages: `--accept-findings ID,ID` on `plan`
(or `dry-run`) and on each applier command. A changed text gets a new ID.

**False alarms that remain** include a quoted title after "Secret" or "Secrets" (`Secrets: "What we never told you"`, or a
heading "The Secret" above a quoted line). Accept these by ID.

**It does not find:**

- anything inside media files (PDF, Office, image or other attachments), which `attach-media` uploads unread;
- a password that no name or word introduces (`login("club", "sunshine")`), or one that is itself a plain name (`my_password`);
- in a sentence: a token with no digit, a password introduced only by "pass", "secret" or "credential", or a word-only password followed by more words ("the password is sunshine for now"), or one that is a word such as "different" or "posted";
- in what would be imported, a label and value in separate `<div>` blocks of a post or page (the sanitizer drops the `div` tags first; the export findings still list it);
- a label and value in separate table columns (a header row above a value row), list items or separate paragraphs;
- long random text of no known format (there is no entropy rule, unlike Womb);
- base64 broken over lines or with nothing that says what it is, and hexadecimal, URL-encoded, compressed or encrypted text;
- a `define(...)`, serialized value or sentence split over two lines or paragraphs;
- a value under four characters, a `..._key` name whose value does not mix letters and digits, or an application password written without spaces and without a name;
- XML comments, and content the planner never sees (the SQL dump and its other tables).

A clean result is not proof that the content holds no credential; still review it.

## Reports

- **Planner report** (`kind: wp-import-dry-run-report`): counts by source type and status, mapped counts by collection,
  unmapped counts by reason, review-flag counts, per-document `sourceHash` (raw source fields) and `targetHash` (mapped
  document), unmapped list, redirect map, a reproduction check against the preflight (`itemCount`,
  publish-status candidates), the content-gate summary (leftover shortcode names with counts, reviews applied) and link findings (paths only), and the deferred-to-ZIP status. Documents are identified by source ordinal only. No titles,
  bodies, author names, emails, WordPress IDs, GUIDs or metadata values. Redirect paths appear only for published,
  unprotected items, which are public URLs.
- **CMS report** (`wp-import-run-report`): created/updated/skipped/failed per collection and for redirects, per-document
  action and reason, plus `appliedHash` (hash of the stored fields).

## Run ledger and rollback

Apply creates a `wp-import-runs` row and, per write, a `wp-import-journal` row in the **same transaction** as the write
(admin-readable only). Created documents are journaled with their post-write hash; updates also store the full
pre-image of the managed fields. Every write is tagged with the run ID in `wpImportRun`.

`rollback --run ID` first checks every row without writing, and **refuses** (listing reasons, changing nothing) when:

- `later-run-depends-on-document`: a later, not rolled back run wrote the same document (roll back newest first);
- `edited-since-import`: the document changed after the run wrote it (override with `--discard-edits`);
- `published-since-import`: an editor published a document the run created as a draft (override with `--discard-edits`);
- `referenced-by-other-documents`: media created by the run is referenced by a document outside the run;
- `status-changed-since-import`: for an **updated** row, the document's publication state differs from what the run left (an editor published or unpublished it); `_status` is never restored by rollback;
- the run is unknown, already rolled back, or still `running`. A crashed apply is marked `failed` and can be rolled back. A
  run left `running` by a killed process needs `--take-over-stale`, and only once the run has been idle for more than one hour: staleness is measured from the run row's `updated_at`, which every write bumps as a heartbeat, so a long but live apply is never stale
  (`run-not-stale` otherwise). Lowering the threshold needs the extra explicit `--stale-after-minutes N` (an integer of at least 1); the threshold exists to avoid taking over a live apply.

Otherwise it processes rows newest first inside **one transaction that first locks the run row and re-checks every precondition** (any failure changes nothing, so a retry is always safe). Every apply write takes the same lock first and requires the run to still be `running`, so an in-flight apply that is taken over is refused at its next write, stops, and its final status update (conditional on `running`) cannot overwrite `rolled-back`. It deletes documents the run created and restores updated documents from
their pre-image (published documents receive the restored content as a draft version), then marks the run `rolled-back`. A `publish` run's rows are undone by setting the documents back to draft. Journal rows written before `postStatus` existed skip the status check. A redirect row whose only change since the run is `active` (flipped with its document's publication) is not an edit. Rollback is covered by tests for
refusal and success paths.

A failed document does not stop the run: it is counted as failed with a fixed reason code, the run is marked `failed`,
and everything it did write can still be rolled back.

## Migration note

`cms/migrations/20261119_014504.ts` was generated by `payload migrate:create`; its `down` was hand-edited to
`DROP ... IF EXISTS` because the generated rollback dropped constraints that `DROP TABLE ... CASCADE` had already
removed. Verified locally: `migrate`, `migrate:down`, `migrate` again, and a second `migrate` as a no-op.
`cms/tools/ci.ts` derives the expected ledger from `cms/migrations/index.ts` (`tools/release/migrations.ts`), so it needs no count update.

## What the Kinsta ZIP adds

Not yet supplied. When it arrives, first run `web/tools/kinsta-backup-preflight.py` (see the parity plan), then
[bring over the media originals](#media-originals-from-the-zip), [finish upload links](#upload-links-and-pending-media) and
[import the menus and read settings](#menus-and-settings-from-the-sql-dump). All of it is tested with synthetic data only.

| ZIP content | Result |
| --- | --- |
| `public/wp-content/uploads/` bytes | Originals attached to the Media records the plan references; upload links in post and page bodies rewritten to them. |
| SQL dump, menus | A private file, then [draft menus](#importing-the-menus) in the CMS. |
| SQL dump, redirect-plugin rules | The same private review file. Nothing is written to the site. |
| SQL dump, plugin options | An allowlist of site, social and events settings in the same file. Every other option is skipped. |
| SQL dump, users and Gravity Forms tables | Never read into any output. |
| Kinsta redirects, Nginx and DNS | **Not in the ZIP** (provider settings). Export separately; see the parity plan. |

## Media originals from the ZIP

Tested with a synthetic ZIP only (`web/tests/test_kinsta_media_extract.py`, `cms/test/wp-import-media.test.ts`);
never run on a real Kinsta export. The order is: preflight, plan from the WXR, `apply`, extract, attach. All paths are
absolute, in private `0700` directories outside every Git checkout.

```sh
# From the repository root. Copies only uploads the plan references; prints counts.
python3 -B web/tools/kinsta-media-extract.py /private/kinsta.zip /private/plan.json /private/media

# Against the CMS that already has the plan applied: preview, then attach.
cd cms
direnv exec . tools/with-local bun tools/wp-import.ts attach-media --plan /private/plan.json --media /private/media --dry-run
direnv exec . tools/with-local bun tools/wp-import.ts attach-media --plan /private/plan.json --media /private/media --report /private/media-report.json
# Undo: records become references again and their files are removed.
direnv exec . tools/with-local bun tools/wp-import.ts rollback --run RUN_ID
```

On a host the same command is `bin/wp-import attach-media ...` ([host use](#running-the-applier-on-a-host)); it needs
`--confirm-production` on a production target, the CMS media directory writable, and the extracted directory owned by
the CMS account. Extraction runs on the operator's machine; copy the directory to the host, not the ZIP.

- Copied: JPEG, PNG, WebP and PDF up to 10 MiB whose bytes match their type. The manifest records every skipped
  attachment with a reason (`not-in-archive`, `type-not-allowed`, `empty-or-too-large`, ...).
- Never copied: the SQL dump, plugins, themes, configuration, and anything under a Gravity Forms upload directory.
  Form entries and their uploaded files stay excluded.
- Attached files stay private. A record an editor changed, or that already has a file, is left alone.
- Not imported: unreferenced uploads and resized derivatives.
- Roll back in reverse order: the `finish-media` run, then the attach run, then the apply run that created the records.
- If an attached file is really gone, rollback refuses with `media-file-not-found`. First check `CMS_MEDIA_DIR`; then
  pass `--allow-missing-files`. A `file-removal-failed` entry names the file left in the media directory; delete it by hand.

## Limits and open items

- The redirect consumer and body rendering have the limits listed under [Frontend](#frontend).
- Divi layouts are flattened to text and basic HTML; pages flagged `divi-layout-review` need visual comparison.
- Media `alt` falls back to the title or filename when the export has none (`alt-missing`); editors must review.
- Effective public access (membership/password plugins) is still unproven; "publish" status is a candidate only.
- The pg driver prints a "client.query() already executing" deprecation warning during Payload's transactional writes. `cms` pins `pg` at exactly 8.16.3 and Payload's Postgres adapter carries its own copy; pg 9 turns the warning into an error, so do not upgrade either until Payload stops issuing concurrent queries on one client.
- Plain-text fields (titles, summaries, Events/Initiatives bodies) are stored entity-decoded and must only ever be rendered as text. Only `bodyHtml` is HTML.
- The fixture uses the club's public host with invented paths: it exercises the production host allowlist unchanged, and no real post is reproduced.

## Frontend

Imported content is read by the SvelteKit site from the CMS's public REST API (published documents only), in the same
way as events and newsletters (`web/src/lib/server/payload.ts`). The sample site (no CMS) shows the empty states.

| Route | Content | Notes |
| --- | --- | --- |
| `/news/` | Published Posts, newest first, 12 per page (`?page=N`; a page past the end is a 404) | Title, date, excerpt, empty state. Listed in the footer navigation; the header was left unchanged. |
| `/news/{slug}/` | One post | Title (the only `h1`), date and byline, body, older/newer links (same-instant posts are ordered by id, as in the list). |
| `/pages/{slug}/` | One Page | Same layout without date. Served-in-place pages keep their hand-built routes. |

Titles and excerpts are rendered as text. The date is shown in `America/New_York`, like events. `<title>` uses `seoTitle` then
the title; the description uses `seoDescription` then the excerpt; each page has a canonical URL from the request origin.
Draft, private and missing slugs (and malformed ones) all return the identical 404 page, so a draft's existence is not
disclosed; the API request itself also asks only for `_status=published` and the client refuses any document that is not.
The existing editor preview toggle only switches between sample and published content, so posts and pages follow it.
**Known gap: no draft preview exists for any collection.** Events, Newsletters, Initiatives, Posts and Pages all have
Payload drafts (`versions: { drafts: true }`), but none configures Payload live preview or an admin preview URL, and the
website reads only published documents with no preview route or secret. Editors therefore review an imported draft in the
Payload admin (the fields and the rich text) and see how it looks on the site only after publishing. Building a draft preview
(a signed preview route in the website plus a preview URL in the collections, with the same editorial access checks) is
deliberately not done here and needs an owner decision on how editors authenticate to the website. A CMS outage is a 503
on these routes, as for events.

### Render-time sanitization

`bodyHtml` is never trusted, although the importer and a CMS hook already sanitized it. The importer's sanitizer now
lives in `web/src/lib/html-sanitize.ts` (`web/tools/wp-import/sanitize.ts` re-exports it, behaviour and tests unchanged).
`renderBody` (`web/src/lib/render-body.ts`, run on the server in the page load) sanitizes with the same allowlist, applies
the image and link policy below, then sanitizes again so the output is always a fixed point of the allowlist. Only that
output reaches `{@html}` (`RenderedBody.svelte`). Script, handlers, `javascript:` and `data:` URLs, styles, forms, frames,
SVG and unknown attributes are stripped; a body `h1` is demoted to `h2`, so each page has one `h1`.

The two routes also send a `Content-Security-Policy` as a backstop: `base-uri 'none'; object-src 'none'; frame-src 'none';
frame-ancestors 'none'; form-action 'self'; img-src 'self' data:` plus the CMS public media origin. The app had no CSP, so
`script-src` and `style-src` are deliberately not set here (SvelteKit's inline hydration script would need nonces); this
neither weakens an existing policy nor claims to replace the sanitizer. All existing headers are unchanged.

### Image policy (decision: drop, no placeholder)

Media bytes are not imported yet, so a body image survives only if it points at the CMS public media path
(`/api/media/file/<name>`, no query, on `CMS_PUBLIC_ORIGIN`; a relative form is anchored to that origin; the file name starts with a letter or digit and has no `%` or `..`). `CMS_PUBLIC_ORIGIN` is required: the internal `CMS_ORIGIN` is never used for visitors, so with only that set every body image is dropped and the CSP names no media origin. Every other image
(old WordPress uploads, other hosts, relative paths) is removed with no placeholder. A figure left without its image keeps
its caption as a paragraph, and a link left empty by the removal is deleted. Nothing broken is rendered. When media bytes
arrive and Media records become public, images using that path appear without code changes.

### Links in bodies

Every link carries `rel="noopener noreferrer"` (the sanitizer re-emits it with a fixed value; `target` is never allowed).
Links to the old site (relative paths, or the importer's known hosts) without a query string are looked up in the redirect
map and rewritten to the new same-site path, keeping a `#fragment`; at most 25 distinct links per page are looked up, in sequential batches of 4 that are
exempt from the 404-flood cap and skip the loop check, so every mapped link rewrites on the first render (a cold page with 25
links costs up to about 7 round trips). Unmapped or failing lookups leave the link as written.

### Redirect consumer

`web/src/hooks.server.ts` answers a request with the stored redirect **only when no route matched** (`event.route.id`
is null), before rendering the 404, for GET and HEAD. So a redirect row can never shadow a real route, and `/news/old/` or
`/events/old/` keep their own 404s. Rules (`web/src/lib/server/redirects.ts`, covered by `web/tests/redirects.test.ts`):

- Path normalisation: one trailing slash trimmed, case matched exactly as stored. Only paths that could be stored sources
  (`/a/b-c_d`, at most 500 characters, no `//`, no dots or percent-encoding, so no static asset or `__data.json`) reach the CMS.
- Never answered, never queried: the generated route manifest (`web/src/lib/route-manifest.ts`, derived from the route tree): every exact app route (`/about`, `/contact`, `/join`, `/apply`,
  `/merchandise`, `/shows-archive`, `/initiatives`, ...; their old sub-paths such as `/about/history` may redirect) and every prefix with its sub-paths (`/members`, `/auth`, `/preview`, `/api`, `/admin`, `/_app`, `/events`, `/newsletter`, `/news`,
  `/pages`, `/donate`).
- Only the `active` row for the exact source is used (the CMS also hides inactive rows from the public API, and the client
  re-checks). The destination must be a same-site path: external URLs, `//`, backslashes, schemes, dot segments, queries and
  fragments are refused, and so is a destination equal to its source. A trailing slash is added to avoid a second hop.
- One hop only: the destination is never followed. A two-step loop (A to B while B points back to A) is refused.
- The status is the stored 301 or 302. The **query string is dropped**: stored sources have none and the importer never maps
  routes that depend on one. HEAD is handled as GET; other methods are untouched.
- Cache: in memory, bounded to 500 entries (least recently used dropped, so hot redirects survive a flood of unknown paths), 5 minutes for hits, 1 minute for misses, 10 seconds for CMS
  failures, concurrent lookups of one path shared, at most 8 lookups in flight (more are answered as a plain 404), 1.5 s
  timeout. The cache is per server process and is not purged when an editor changes a redirect, so a change can take
  up to five minutes to appear (use the one-minute miss window for new rows).
- Fail open: an unreachable, slow or malformed CMS answer is the ordinary 404 page. With the CMS unreachable, each distinct unmatched path waits up to 1.5 s once, then the 10 s failure cache answers instantly.
- A redirect whose destination is a draft redirects and then shows the 404, so redirects must be activated only after their target is published (the importer and the CMS publication hooks do this).
- Limits: it relies on the public API hiding inactive rows (`activeRedirectOrStaff`); a 302 or 301 from a cache outlives a
  later deactivation in browsers (`Cache-Control: public, max-age=300` is sent). Redirect rules held only by Kinsta or
  Nginx are not part of this.

## Verification

```sh
direnv exec web bun run check && direnv exec web bun test           # includes web/tests/wp-import.test.ts
cd cms && direnv exec . bun run check && direnv exec . bun run check:release
direnv exec . tools/with-local bun run migrate && direnv exec . tools/with-local bun test
```

### Real export dry run (2026-11-18)

Dry run only, report written `0600` beside the preflight report. It reproduces the preflight: **245 items** and
**87 publish-status candidates** (equal). Mapped 215 documents (122 media, 41 posts, 25 pages, 14 events, 12 newsletters,
1 initiative); 30 records unmapped by design (11 venues/organizers, 11 menu items, 4 Divi layouts, 3 style records, 1
event with no start date); 88 published items yield 86 redirects (80 redirect, 6 served in place) and two explicit gaps
(the site root and one source that collides with a reserved route; this is the final dry run, after the reserved-route rule); 56 documents are publish-eligible by status and review flags (everything else needs review first).

### Real export after the quality gates and publishing workflow (2026-11-18)

Planner dry run, then a rehearsal apply on a throwaway local database (aggregate counts only; nothing was applied to any real target).
The 245 items and 87 publish-status candidates still reproduce the preflight. **Publish-eligible documents fell from 56 to 36**: 20 were
blocked by the new gates, 11 of them carrying `empty-body` (9 pages and 2 posts; the pages are headings with under 200 characters), 5
documents carry `leftover-shortcode` (distinct names: `integrate_google_drive`, `simpay_error`, `simpay_payment_receipt`, `tt-event`; the post whose whole body is a raw `tt-event`
shortcode is one of them) and 24 documents carry `divi-layout-review`, which now blocks (14 of the 20 newly blocked have only or also that flag). Redirects are 85 (79 redirect, 6 served in place): the
dead `/join` row is gone and three explicit gaps remain (the site root and two reserved routes). Link findings (non-blocking `unresolved-links`): 15 documents, 5 distinct unresolved internal
targets and 39 distinct old-site upload paths.

Rehearsal on the local stack: `apply` created 215 documents and 79 redirects (inactive); `publish --dry-run` and `publish` published the 36 eligible drafts and activated their 36
redirects; a second `publish` published nothing; re-applying the plan was a no-op; unpublishing and publishing one post in the Payload admin flipped its redirect immediately; and `rollback` of the
publish run, then of the apply run, left no imported rows.

## Upload links and pending media

Run after `attach-media`, with the same plan.

```sh
cd cms
direnv exec . tools/with-local bun tools/wp-import.ts finish-media --plan /private/plan.json --dry-run
direnv exec . tools/with-local bun tools/wp-import.ts finish-media --plan /private/plan.json --report /private/finish-report.json
```

- Post and page links and images under `/wp-content/uploads/` that match an attached original (resized names fall back to
  the original) point at `/api/media/file/...`. Links to files that are not held stay as they were.
- `media-bytes-pending` is cleared where every referenced record has a file. Nothing is published and no media becomes
  public: an editor does both, and a rewritten link does not load for visitors until its media is public.
- A published document gets a draft version. Edited documents are skipped. The `unresolved-links` flag is not recalculated.

## Menus and settings from the SQL dump

```sh
# From the repository root, on the operator's machine. Writes one new 0600 file and prints counts.
python3 -B web/tools/kinsta-site-settings.py /private/kinsta.zip /private/plan.json /private/site-settings.json
```

The file holds each menu with its order, nesting and new-site paths (items that cannot be mapped say `unresolved`),
enabled non-regex redirect rules, and the allowlisted settings. Menus are imported from it (below); redirect rules and settings
have no automatic equivalent, so an editor applies what is wanted by hand.

### Importing the menus

Run after `apply`, with the same plan (a settings file made for another plan is refused). Both files must be owner-only (mode 0600).

```sh
cd cms
direnv exec . tools/with-local bun tools/wp-import.ts menus --plan /private/plan.json --settings /private/site-settings.json --report /private/menus-dryrun.json --dry-run
direnv exec . tools/with-local bun tools/wp-import.ts menus --plan /private/plan.json --settings /private/site-settings.json --report /private/menus-report.json
direnv exec . tools/with-local bun tools/wp-import.ts rollback --run RUN_ID
```

On a host: `bin/wp-import menus ...`, with `--confirm-production` for a production target.

- Menus arrive as **drafts** in **Menus** in the admin. The website changes only when an editor publishes one. The WordPress theme
  locations `primary-menu`, `footer-menu` and `secondary-menu` become Header, Footer: first column and Footer: second column; other
  menus have no location.
- Links to imported content are rewritten: pages become page links, other content becomes its new path. Custom links to routes
  the site already has (`/about`, `/events`, ...) keep working. A link to a document that is still a draft is kept and reported as
  `target-not-published`: a page link stays hidden until the page is published, any other such path is a 404 until then.
- A `#` item with sub-items becomes a heading. Three levels are kept; deeper items are moved up to the third (`nesting-too-deep`).
- The report's `findings` lists every dropped, moved or changed item with its reason (`not-in-plan`, `no-public-route`,
  `no-new-path`, `taxonomy`, `parent-missing`, ...). Only items WordPress had published are read.
- A re-run changes nothing that is unchanged and never overwrites a menu an editor edited. A change to a published menu is saved
  as a draft. A location already held by another menu is left empty (`location-taken`).
- Roll back the menus run before the `apply` run: rollback refuses to delete a page that another menu links to.

## Navigation menus

Editors manage them under **Menus**: ordered items (drag to reorder), up to three levels, each linking to a Page, a path on this
site, an external `http(s)`, `mailto` or `tel` address, or being a heading. One menu per location. The website shows published
menus only and caches them for a minute per server process. A location with no published menu, or a CMS outage with nothing
cached, shows the built-in links; the "Support Terrace" button and the footer email address are always there.
A header item with sub-items has its own toggle button (Enter, Space or tap opens it; Escape closes it); the lower two levels show
together. Without JavaScript the submenu opens on hover or focus.

`cms/tools/test-menus-browser.ts` checks the admin editor and the website in Chromium (desktop, keyboard only, an emulated touch
phone, no JavaScript). It deletes every menu in the local database and is not part of CI. From a clean checkout:

```sh
cd web && direnv exec . bun install --frozen-lockfile && direnv exec . bun run build
cd ../cms && direnv exec . bun install --frozen-lockfile && direnv exec . tools/local-up
direnv exec . tools/with-local bun run migrate && direnv exec . tools/with-local bun run bootstrap:local
direnv exec . tools/with-local bun tools/test-menus-browser.ts
```
