import argparse
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path, PurePosixPath

SKIP = re.compile(r"(^|/)(node_modules|vendor|dist|build|docs|\.next|\.agents|\.claude|lint)/|\.(lock|map|min\.js|md|mdx|txt|css|svg|png)$|(^|/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|package\.json)$")
UI = re.compile(r"\.(tsx|jsx|vue|svelte|astro|html)$")
TEST = re.compile(r"(^|/)(tests?|__tests__|__mocks__|e2e|fixtures)/|\.(test|spec)\.\w+$|(^|/)test_[^/]+$")
NAMES = {
    "money": re.compile(r"(billing|invoice|payment|checkout|payout|refund|subscription|stripe|moneybird|ledger|bookkeeping)", re.I),
    "schema": re.compile(r"(^|/)(migrations?/|schema\.prisma$|drizzle\.config\.\w+$|alembic\.ini$|[^/]*\.sql$)", re.I),
    "deploy": re.compile(r"(^|/)(Dockerfile|wrangler\.toml|fly\.toml|vercel\.json|netlify\.toml|firebase\.json|cloudbuild\.ya?ml|app\.ya?ml|Procfile)$"),
    "auth": re.compile(r"(^|/)[^/]*(auth|permission|session|rbac|acl)[^/]*(/|\.\w+$)", re.I),
}
CONTENT = {
    "money": re.compile(r"""(\bfrom\s+['"]?|\bimport\s+['"]?|require\(\s*['"])@?(stripe|moneybird|mollie|paddle|lemonsqueezy|braintree|adyen|paypal)\b""", re.I),
    "deploy": re.compile(r"\b(gcloud (run|functions) deploy|wrangler (deploy|publish)|npm publish|twine upload|firebase deploy|vercel deploy|fly deploy|kubectl apply|docker push|gh release create|environment:\s*\S*prod)", re.I),
    "secrets": re.compile(r"\$\{\{\s*secrets\.(?!GITHUB_TOKEN)"),
    "schema": re.compile(r"\b(prisma (db push|migrate)|alembic upgrade|drizzle-kit (push|migrate))\b"),
}
TEXT = (".py", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".go", ".rb", ".php", ".yml", ".yaml", ".toml", ".json", ".sh")


def files(repo):
    r = subprocess.run(["git", "-C", str(repo), "ls-files"], capture_output=True, text=True, check=True)
    return [f for f in r.stdout.splitlines() if not SKIP.search(f) and not TEST.search(f)]


def scan(repo):
    found = defaultdict(set)
    for f in files(repo):
        for kind, rx in NAMES.items():
            if rx.search(f) and not (kind in ("money", "auth") and UI.search(f)):
                found[kind].add(f)
        if f.endswith(TEXT) or f.startswith(".github/workflows/"):
            try:
                text = (Path(repo) / f).read_text(errors="ignore")
            except OSError:
                continue
            for kind, rx in CONTENT.items():
                if kind == "money" and (UI.search(f) or f.endswith((".json", ".toml", ".yml", ".yaml"))):
                    continue
                if kind == "deploy" and not (f.startswith(".github/workflows/") or f.endswith((".sh", ".yml", ".yaml", ".toml"))):
                    continue
                if rx.search(text):
                    found[kind].add(f)
    return found


def collapse(paths_, limit=3):
    by_dir = defaultdict(list)
    for p in sorted(paths_):
        by_dir[str(PurePosixPath(p).parent)].append(p)
    out = []
    for d, items in sorted(by_dir.items()):
        if len(items) >= limit and d != ".":
            out.append(f"{d}/**")
        else:
            out.extend(items)
    folders = [g[:-3] for g in out if g.endswith("/**")]
    return [g for g in out if not any(g != f + "/**" and g.startswith(f + "/") for f in folders)]


def main(argv):
    ap = argparse.ArgumentParser(description="Suggest a `## Critical paths` block for a repo. An agent reviews it before it goes into AGENTS.md.")
    ap.add_argument("repo", nargs="?", default=".")
    args = ap.parse_args(argv)
    found = scan(args.repo)
    print("## Critical paths\n")
    for kind in ("money", "schema", "auth", "secrets", "deploy"):
        for glob in collapse(found.get(kind, ())):
            print(f"- `{glob}`: {kind}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
