---
name: file-issue
description: Write and file GitHub issues, either one issue or a parent split into tracer-bullet sub-issues with blockers linked. Use when the user asks to file, open, create, or plan an issue, or to break a plan, spec, or feature into issues.
---

# File an issue

The issue is a worker's spec: a worker with no other context must be able to build it and prove it. A small change is one issue. A big feature is a parent issue plus one sub-issue per tracer bullet.

## 1. Read first

Read the source: the conversation, or the full body and comments of a linked issue or spec. Look at the code it touches, and use the project's own domain words in titles. Look for a prefactor that makes the change easy.

## 2. Slice

- A tracer bullet cuts a narrow but complete path through every layer (schema, API, UI, tests). Never one horizontal layer on its own.
- Each slice is one PR that a worker can build and prove in a day, and is demoable or verifiable on its own.
- A prefactor goes first, as its own sub-issue.
- Give each slice only the blockers that truly gate it, so independent slices can run in parallel.

A wide refactor (one mechanical change that breaks many call sites, so no slice can land green) uses expand-contract instead:
1. Expand: add the new form beside the old, so nothing breaks.
2. Migrate in batches sized by blast radius (per package or folder), each blocked by the expand and green on its own.
3. Contract: remove the old form, blocked by every batch.

## 3. Check the breakdown

Show the numbered list (title, blocked by, what it delivers) in the thread, then file it. Stop only when a slice boundary would change the result. Then ask one question with your recommendation first.

## 4. File

- When the repo has no templates in `.github/ISSUE_TEMPLATE/`, copy [references/feature.md](references/feature.md) and [references/bug.md](references/bug.md) there, by the repo's own merge rules.
- Write each body with the repo's template: the bug template for a bug, the feature template for the rest. Fill every section; write "None" rather than drop one. Then `gh issue create --title <title> --body-file body.md`.
- Create in dependency order, blockers first, and link: `gh issue create --parent <n> --blocked-by <n>`. Fix links with `gh issue edit --parent / --add-blocked-by / --add-sub-issue`. When the source was an existing issue, file the slices as its sub-issues and leave its body as it is.
- Reuse labels from `gh label list`. When their descriptions start with `Type:` and `Area:`, use one type plus one area per moving part.
- When the repo has a `triage` skill, run it on the new issues.
- No real data: no customer names, email addresses, amounts, ids, tokens or keys. A security bug states the impact, not the steps to exploit it.
- No file paths or code snippets. They go stale. The exception is a snippet from a prototype that states a decision better than prose (a schema, a type, a state machine). Trim it to the decision and say it came from a prototype.
