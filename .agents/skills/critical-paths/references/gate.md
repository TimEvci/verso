# Wiring the gate

`scripts/gate.py <base> [head]` diffs `base...head`, prints each changed file that matches the block, and exits 1 when any does, or when the repo has no block.

- **Release workflow:** run it against the last release before the deploy step, for example `python3 .agents/skills/critical-paths/scripts/gate.py "$(git describe --tags --abbrev=0)" HEAD`. On exit 1, the deploy job waits for an approval only the owner can give.
- **Approval:** where the repo's plan allows a GitHub environment with required reviewers, put the deploy job in that environment and make it depend on the gate's result. Check with `gh api repos/{owner}/{repo}/environments`. Where it does not, the release stays a stop for the agent: it shows the gate's output and asks.
- **On a PR:** run it as an information step, so the PR shows which critical paths it touches before review.
- Fetch enough history for the diff: `actions/checkout` with `fetch-depth: 0`.
