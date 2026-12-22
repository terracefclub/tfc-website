import base64
import hashlib
import json
from pathlib import Path
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile


TOOL = Path(__file__).resolve().parents[1] / "tools" / "kinsta-backup-preflight.py"
SQL = b"synthetic-private-sql"


class KinstaBackupPreflightTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.path = self.root / "private-backup.zip"

    def archive(self, *, prefix="", upload=True, sql=SQL, extras=(), compression=zipfile.ZIP_STORED):
        with zipfile.ZipFile(self.path, "w", compression=compression) as archive:
            if sql is not None:
                archive.writestr(prefix + "private-site.sql", sql)
            archive.writestr(prefix + "public/wp-load.php", b"<?php /* never executed */")
            if upload:
                archive.writestr(prefix + "public/wp-content/uploads/private-member.jpg", b"synthetic")
            for entry, content in extras:
                archive.writestr(entry, content)
        self.path.chmod(0o600)

    def run_tool(self, path=None):
        return subprocess.run([sys.executable, "-B", TOOL, path or self.path],
                              capture_output=True, text=True, timeout=10)

    def assert_rejected(self, error, path=None):
        result = self.run_tool(path)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, error + "\n")

    def test_inventory_has_only_counts_and_exact_archive_hash(self):
        self.archive()
        before = self.path.read_bytes()
        result = self.run_tool()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "")
        self.assertEqual(json.loads(result.stdout), {
            "archiveBytes": len(before),
            "expandedBytes": len(SQL) + len(b"<?php /* never executed */synthetic"),
            "sha256": hashlib.sha256(before).hexdigest(),
            "siteFiles": 2,
            "sqlBytes": len(SQL),
            "uploadFiles": 1,
            "zipEntries": 3,
        })
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_wrapper_layout_and_zero_uploads(self):
        self.archive(prefix="private-wrapper/", upload=False, compression=zipfile.ZIP_DEFLATED)
        result = self.run_tool()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["uploadFiles"], 0)

    def test_missing_empty_and_ambiguous_sql(self):
        expected = "ZIP must contain one nonempty SQL file beside the public directory."
        for sql, extras in [(None, ()), (b"", ()), (SQL, (("other.sql", b"second"),))]:
            with self.subTest(sql_present=bool(sql), extra=bool(extras)):
                self.archive(sql=sql, extras=extras)
                self.assert_rejected(expected)

    def test_rejects_path_escape_and_symlink_member(self):
        link = zipfile.ZipInfo("public/private-link")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for entry in ("public/../private-path", "/private-path", "public\\private-path", link):
            with self.subTest(entry_type=type(entry)):
                self.archive(extras=((entry, b"private-target"),))
                self.assert_rejected("ZIP contains an unsupported entry.")

    def test_rejects_file_used_as_directory(self):
        self.archive(extras=(("public/private", b"file"), ("public/private/nested", b"nested")))
        self.assert_rejected("ZIP contains conflicting file and directory paths.")

    def test_member_crc_failure_is_private(self):
        self.archive()
        self.path.write_bytes(self.path.read_bytes().replace(SQL, b"x" * len(SQL), 1))
        self.assert_rejected("ZIP could not be read or failed its integrity check.")

    def test_member_size_mismatch_rejected_even_if_crc_matches(self):
        self.archive()
        data = bytearray(self.path.read_bytes())
        central_header = data.index(b"PK\x01\x02")
        struct.pack_into("<I", data, central_header + 24, len(SQL) + 1)
        self.path.write_bytes(data)
        self.assert_rejected("ZIP member size did not match its directory entry.")

    def test_requires_protected_file_and_rejects_final_symlink(self):
        self.archive()
        self.path.chmod(0o644)
        self.assert_rejected("The ZIP must be a private regular file owned by the current user.")
        self.path.chmod(0o600)
        alias = self.root / "alias.zip"
        alias.symlink_to(self.path)
        self.assert_rejected("ZIP could not be read or failed its integrity check.", alias)

    def test_rejects_checkout_and_public_directory(self):
        self.archive()
        marker = self.root / ".git"
        marker.touch()
        self.assert_rejected("Use an absolute ZIP path in a private directory outside Git.")
        marker.unlink()
        self.root.chmod(0o755)
        self.assert_rejected("The ZIP directory must be private and owned by the current user.")



EXTRACT = TOOL.parent / "kinsta-media-extract.py"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
PDF = b"%PDF-1.4\nsynthetic\n%%EOF\n"
SECRET = b"synthetic-gravity-entry"
UPLOADS = "public/wp-content/uploads/"


class KinstaMediaExtractTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()

    def run_tool(self, docs, members, out=None):
        archive = self.root / "backup.zip"
        with zipfile.ZipFile(archive, "w") as handle:
            handle.writestr("site.sql", b"INSERT INTO wp_gf_entry VALUES ('" + SECRET + b"');")
            handle.writestr("public/wp-load.php", b"<?php /* never executed */")
            for name, content in members.items():
                handle.writestr(name, content)
        archive.chmod(0o600)
        plan = self.root / "plan.json"
        plan.write_text(json.dumps({"kind": "wp-import-plan", "planSha256": "a" * 64, "docs": [
            {"collection": "media", "wpId": wp_id, "data": data} for wp_id, data in docs] + [
            {"collection": "posts", "wpId": 99, "data": {}}]}))
        plan.chmod(0o600)
        return subprocess.run([sys.executable, "-B", EXTRACT, archive, plan, out or self.root / "media"],
                              capture_output=True, text=True, timeout=20)

    def manifest(self):
        return json.loads((self.root / "media" / "manifest.json").read_text())

    def test_copies_only_referenced_allowed_originals(self):
        base = "https://old.invalid/wp-content/uploads/"
        docs = [
            (1, {"mimeType": "image/png", "sourceFile": "2024/03/photo one.png"}),
            (2, {"mimeType": "application/pdf", "sourceUrl": base + "2024/03/news%20letter.pdf"}),
            (3, {"mimeType": "image/png", "sourceFile": "gravity_forms/1/secret.png"}),
            (4, {"mimeType": "image/png", "sourceFile": "2024/03/missing.png"}),
            (5, {"mimeType": "image/png", "sourceFile": "../../../site.sql"}),
            (6, {"mimeType": "image/png", "sourceFile": "2024/03/fake.png"}),
            (7, {"mimeType": "application/octet-stream", "sourceFile": "2024/03/odd.xyz"}),
            (8, {"mimeType": "image/png", "sourceUrl": "https://old.invalid/elsewhere/a.png"}),
        ]
        members = {UPLOADS + "2024/03/photo one.png": PNG, UPLOADS + "2024/03/news letter.pdf": PDF,
                   UPLOADS + "gravity_forms/1/secret.png": PNG + SECRET, UPLOADS + "2024/03/fake.png": b"<?php",
                   UPLOADS + "2024/03/odd.xyz": b"x", UPLOADS + "2024/03/unreferenced.png": PNG}
        result = self.run_tool(docs, members)
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = self.manifest()
        self.assertEqual([(item["wpId"], item["file"], item["name"]) for item in manifest["files"]],
                         [(1, "1.png", "photo-one.png"), (2, "2.pdf", "news-letter.pdf")])
        self.assertEqual(manifest["files"][0]["sha256"], hashlib.sha256(PNG).hexdigest())
        self.assertEqual({item["wpId"]: item["reason"] for item in manifest["skipped"]}, {
            3: "gravity-forms-excluded", 4: "not-in-archive", 5: "no-upload-path", 6: "content-does-not-match-type",
            7: "type-not-allowed", 8: "no-upload-path"})
        out = self.root / "media"
        self.assertEqual(sorted(path.name for path in out.iterdir()), ["1.png", "2.pdf", "manifest.json"])
        self.assertEqual(stat.S_IMODE(out.stat().st_mode), 0o700)
        for path in out.iterdir():
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.assertNotIn(SECRET, path.read_bytes())
        self.assertNotIn("photo", result.stdout + result.stderr)

    def test_long_names_stay_acceptable_to_the_attach_step(self):
        name = "a" * 10 + "-" + "b" * 115 + ".png"
        self.assertEqual(self.run_tool([(1, {"mimeType": "image/png", "sourceFile": name})], {UPLOADS + name: PNG}).returncode, 0)
        self.assertRegex(self.manifest()["files"][0]["name"], r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$")

    def test_refuses_an_existing_or_checkout_output(self):
        docs = [(1, {"mimeType": "image/png", "sourceFile": "a.png"})]
        members = {UPLOADS + "a.png": PNG}
        (self.root / "taken").mkdir()
        checkout = self.root / "checkout"
        (checkout / ".git").mkdir(parents=True)
        for out in (self.root / "taken", checkout / "media"):
            self.assertEqual(self.run_tool(docs, members, out).returncode, 1)
        self.assertFalse((checkout / "media").exists())


if __name__ == "__main__":
    unittest.main()
