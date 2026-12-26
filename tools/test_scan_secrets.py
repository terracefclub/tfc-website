#!/usr/bin/env python3
"""tools/scan-secrets refuses the kinds of secret history holds. Needs gitleaks: PATH or first argument."""
import os
import pathlib
import secrets
import shutil
import string
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
GITLEAKS = sys.argv.pop(1) if len(sys.argv) > 1 and not sys.argv[1].startswith("-") else shutil.which("gitleaks")


def synthetic():
    return "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(64))


@unittest.skipUnless(GITLEAKS, "gitleaks is not installed")
class ScanSecrets(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.repo = pathlib.Path(temporary.name)
        self.git("init", "-q")
        # A developer's setting that makes gitleaks report truncated paths.
        self.git("config", "diff.noprefix", "true")
        shutil.copy(ROOT / ".gitleaks.toml", self.repo)
        self.git("add", "-A")
        self.commit()

    def git(self, *args):
        subprocess.run(["git", "-C", str(self.repo), *args], check=True, capture_output=True)

    def commit(self):
        self.git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false",
                 "-c", "core.hooksPath=/dev/null", "commit", "-qm", "t", "--allow-empty")

    def scan(self, mode, value=None):
        result = subprocess.run(["bash", str(ROOT / "tools/scan-secrets"), mode], cwd=self.repo, text=True,
                                capture_output=True, env={**os.environ, "GITLEAKS": GITLEAKS})
        if value:
            self.assertNotIn(value, result.stdout + result.stderr)
        return result.returncode

    def add(self, path, text):
        target = self.repo / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        self.git("add", "-f", path)

    def test_clean_repository_passes(self):
        self.add(".env.example", "SECRET_KEY=\n")
        self.add("settings.py", 'SECRET_KEY = os.environ.get("SECRET_KEY")\n')
        self.assertEqual(self.scan("staged"), 0)
        self.commit()
        self.assertEqual(self.scan("all"), 0)

    def test_secrets_are_refused_without_being_printed(self):
        key = synthetic()
        for path, text, value in (
            ("settings.py", f"SECRET_KEY = '{key[:20]}$(!{key[20:45]}'\n", key[20:45]),
            ("deploy.yml", f"  TINYCLOUD_API_KEY: {key[:48].lower()}\n", key[:48].lower()),
            ("fixtures.json", f'"password": "pbkdf2_sha256$216000${key[:12]}${key[12:56]}="\n', key[12:56]),
            ("app.env.yml", f"DJANGO_SECRET_KEY={key[:40]}\n", key[:40]),
            ("db.sqlite3", "\0binary", None),
            ("data/APP.DB", "\0binary", None),
            ("prod.env", "A=1\n", None),
            (".env", "A=1\n", None),
            ("terraform.tfvars", "a = 1\n", None),
        ):
            with self.subTest(path=path):
                self.add(path, text)
                self.assertNotEqual(self.scan("staged", value), 0)
                self.commit()
                self.assertNotEqual(self.scan("all", value), 0)
                self.git("reset", "-q", "--hard", "HEAD~1")

    def test_file_removed_again_is_still_refused(self):
        for path in ("db.sqlite3", "cms/.env"):
            with self.subTest(path=path):
                self.add(path, "A=1\n")
                self.commit()
                self.git("rm", "-q", path)
                self.commit()
                self.assertNotEqual(self.scan("all"), 0)
                self.git("reset", "-q", "--hard", "HEAD~2")


if __name__ == "__main__":
    unittest.main()
