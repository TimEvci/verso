import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate
import paths
import scan

BLOCK = """# Repo

## Critical paths

- `prisma/schema.prisma`: schema
- `src/billing/**`: money
- `.github/workflows/deploy*.yml`: deploy

## Other
- `not/this`: x
"""


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=True).stdout


class Globs(unittest.TestCase):
    def test_double_star_spans_folders(self):
        rx = paths.glob_regex("src/billing/**")
        self.assertTrue(rx.match("src/billing/a/b.ts"))
        self.assertFalse(rx.match("src/billingx/a.ts"))

    def test_single_star_stays_in_one_folder(self):
        rx = paths.glob_regex(".github/workflows/deploy*.yml")
        self.assertTrue(rx.match(".github/workflows/deploy-prod.yml"))
        self.assertFalse(rx.match(".github/workflows/x/deploy.yml"))

    def test_leading_double_star(self):
        self.assertTrue(paths.glob_regex("**/migrations/**").match("db/migrations/001.sql"))
        self.assertTrue(paths.glob_regex("**/migrations/**").match("migrations/001.sql"))


class Declared(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def test_reads_only_its_section(self):
        (self.dir / "AGENTS.md").write_text(BLOCK)
        entries = paths.declared(self.dir / "AGENTS.md")
        self.assertEqual([g for g, _ in entries], ["prisma/schema.prisma", "src/billing/**", ".github/workflows/deploy*.yml"])

    def test_missing_block_is_none(self):
        (self.dir / "AGENTS.md").write_text("# Repo\n")
        self.assertIsNone(paths.declared(self.dir / "AGENTS.md"))
        self.assertIsNone(paths.declared(self.dir / "absent.md"))

    def test_empty_block_means_nothing_critical(self):
        (self.dir / "AGENTS.md").write_text("## Critical paths\n\nNone.\n")
        self.assertEqual(paths.declared(self.dir / "AGENTS.md"), [])


class Gate(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        git(self.repo, "init", "-q", "-b", "main")
        (self.repo / "AGENTS.md").write_text(BLOCK)
        (self.repo / "README.md").write_text("x")
        self.commit()
        self.base = git(self.repo, "rev-parse", "HEAD").strip()

    def commit(self):
        git(self.repo, "add", "-A")
        git(self.repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "c")

    def run_gate(self, agents="AGENTS.md"):
        r = subprocess.run([sys.executable, str(Path(gate.__file__)), self.base, "HEAD", "--agents-md", agents],
                           cwd=self.repo, capture_output=True, text=True)
        return r.returncode, r.stdout

    def test_harmless_change_passes(self):
        (self.repo / "README.md").write_text("y")
        self.commit()
        self.assertEqual(self.run_gate()[0], 0)

    def test_money_change_waits(self):
        (self.repo / "src/billing").mkdir(parents=True)
        (self.repo / "src/billing/charge.ts").write_text("x")
        self.commit()
        code, out = self.run_gate()
        self.assertEqual(code, 1)
        self.assertIn("src/billing/charge.ts: matches `src/billing/**` (money)", out)

    def test_repo_without_block_counts_as_all_critical(self):
        (self.repo / "README.md").write_text("y")
        self.commit()
        code, out = self.run_gate(agents="NONE.md")
        self.assertEqual(code, 1)
        self.assertIn("every change counts as critical", out)

    def test_leading_dash_base_ref_fails_closed_via_cli(self):
        (self.repo / "src/billing").mkdir(parents=True)
        (self.repo / "src/billing/charge.ts").write_text("x")
        self.commit()
        marker = self.repo / "marker"
        r = subprocess.run(
            [sys.executable, str(Path(gate.__file__)), "--", f"--output={marker}", "HEAD"],
            cwd=self.repo,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("invalid base ref", r.stderr)
        self.assertFalse(marker.exists())
        self.assertFalse((self.repo / "marker...HEAD").exists())

    def test_changed_rejects_leading_dash_and_empty_refs(self):
        marker = self.repo / "marker"
        for base, head in (
            (f"--output={marker}", "HEAD"),
            (self.base, f"--output={marker}"),
            ("", "HEAD"),
            (self.base, ""),
        ):
            with self.assertRaises(SystemExit):
                gate.changed(base, head)
        self.assertFalse(marker.exists())
        self.assertFalse((self.repo / "marker...HEAD").exists())


class Scan(unittest.TestCase):
    def test_finds_money_schema_deploy_and_skips_tests(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            git(repo, "init", "-q", "-b", "main")
            files = {
                "prisma/schema.prisma": "model A {}",
                "src/lib/pay.ts": "import Stripe from 'stripe'",
                "src/billing/invoice.ts": "x",
                "src/billing/invoice.test.ts": "x",
                "src/app/invoices/page.tsx": "Stripe invoices",
                "docs/billing.md": "stripe",
                "logger.py": "# deploy notes",
                ".github/workflows/ship.yml": "run: gcloud run deploy app\nenv: ${{ secrets.STRIPE_KEY }}",
                "src/ui/button.tsx": "x",
            }
            for rel, text in files.items():
                (repo / rel).parent.mkdir(parents=True, exist_ok=True)
                (repo / rel).write_text(text)
            git(repo, "add", "-A")
            found = scan.scan(repo)
        self.assertEqual(found["schema"], {"prisma/schema.prisma"})
        self.assertEqual(found["money"], {"src/lib/pay.ts", "src/billing/invoice.ts"})
        self.assertIn(".github/workflows/ship.yml", found["deploy"])
        self.assertIn(".github/workflows/ship.yml", found["secrets"])
        everything = set().union(*found.values())
        for quiet in ("src/ui/button.tsx", "src/app/invoices/page.tsx", "docs/billing.md", "logger.py"):
            self.assertNotIn(quiet, everything)

    def test_collapse_folds_a_busy_folder(self):
        self.assertEqual(scan.collapse(["a/1", "a/2", "a/3", "b/1"]), ["a/**", "b/1"])

    def test_collapse_drops_what_a_folder_glob_covers(self):
        self.assertEqual(scan.collapse(["a/1", "a/2", "a/3", "a/x/1", "a/x/2", "a/x/3", "a/y/1"]), ["a/**"])


if __name__ == "__main__":
    unittest.main()
