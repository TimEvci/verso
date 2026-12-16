---
name: file-pr
description: Push, open or update a PR with the PR template and screen recordings, watch CI, and build PR stacks with `gh stack`. Use when the user asks to push, or to file, open, or create a PR or a stack.
---

# File a PR

1. `gh pr view <branch> --json state,url`. Open: the push updates it. Merged or closed: stop and ask.
2. Push. On a gitleaks hit from the pre-push hook, remove the secret from the commits. Never bypass the hook. Then remove the branch's worktree with `git worktree remove <path>` if it is clean and nothing is unpushed. The user never checks out a worktree; a later fix starts a fresh one from the pushed branch. Keep worktrees of local-only branches (prototypes, harnesses).
3. When the repo has no `.github/pull_request_template.md`, add [references/pr-template.md](references/pr-template.md) there in this PR. Fill in `.github/pull_request_template.md` as `body.md` next to the screenshots and recordings. From that folder, run `gh pr create --body-file body.md --attach <file>` (one `--attach` per file). Reference media as `![alt](./file.webm)`; `gh` rewrites the link. No `](./` may remain after. Add media later with `gh pr edit --attach`.
4. Show the same evidence in the thread. The user often reads remotely, where Markdown images and local paths do not load. Run `python3 <this skill>/scripts/evidence-page.py <scratchpad>/evidence.html "<caption>=<file>[,<file>...]" ...` with the key screenshots and recordings. Files after one caption sit side by side, so pass before and after as two files; never glue screenshots into one image with a filler colour. It embeds them in self-contained pages and splits large sets. Then call `html_preview` and `html_render` on each page it prints. Never point to media by a local path alone.
5. Watch the PR with the harness's PR watcher. On red, read only the failing step (`gh run view <id> --log-failed`), fix, push. After 2 red rounds, ask one question with your recommended fix.

Fix a pushed branch with a new commit, and update it by merging its base. Never rewrite pushed history.

## Stacks

"Stack" means GitHub native stacked PRs via `gh stack`, not just a chained `--base`.

- New: `gh stack init <branch>`, `gh stack add <next>`, `gh stack submit --auto --open`. Existing PRs: `gh stack link <bottom> ... <top>`.
- After a lower PR changes, merge it upward and push normally. No `gh stack rebase` (it needs a force push, and managed settings block force pushes and `git rebase`).
- After the bottom PR is squash-merged, merge the default branch into the next PR. Its old copies of the bottom PR's files conflict; keep the next PR's side, then run the checks before you push.
- Before the bottom PR merges, retarget the next PR to the default branch, or GitHub closes it.
