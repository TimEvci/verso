import argparse
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths


def changed(base, head):
    for name, ref in (("base", base), ("head", head)):
        if not ref or ref.startswith("-"):
            raise SystemExit(f"invalid {name} ref: {ref!r}")
    r = subprocess.run(
        ["git", "diff", "--name-only", "--end-of-options", f"{base}...{head}", "--"],
        capture_output=True,
        text=True,
    )
    if r.returncode != 0:
        raise SystemExit(f"git diff {base}...{head} failed: {r.stderr.strip()}")
    return [line for line in r.stdout.splitlines() if line]


def main(argv):
    ap = argparse.ArgumentParser(description="Fail when a change touches a path in the repo's `## Critical paths` block.")
    ap.add_argument("base", help="the commit the change starts from, such as origin/main or the last release tag")
    ap.add_argument("head", nargs="?", default="HEAD")
    ap.add_argument("--agents-md", default="AGENTS.md")
    args = ap.parse_args(argv)
    entries = paths.declared(args.agents_md)
    if entries is None:
        print(f"{args.agents_md} has no `## Critical paths` block, so every change counts as critical.")
        return 1
    hits = paths.touched(entries, changed(args.base, args.head))
    for file, glob, kind in hits:
        print(f"{file}: matches `{glob}`" + (f" ({kind})" if kind else ""))
    if hits:
        print("This change touches a critical path: it waits for the owner's approval.")
        return 1
    print("No critical path touched.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
