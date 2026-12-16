---
name: testing
description: Prove a change with the right test, show it fails before the change and passes after, and remove tests that guard nothing. Use when adding or changing a test, proving a fix or a feature, testing a money path or a schema change, turning a rule into a check, or when asked how to test something.
---

# Testing

A test guards one behavior someone relies on. It fails when that behavior breaks, and only then.

1. Name the behavior in one sentence, from the view of whoever relies on it.
2. Pick the proof for the kind of change from [references/proof.md](references/proof.md). For a behavior, pick the kind of test from [references/kinds.md](references/kinds.md); when two kinds fit, take the one higher in the table.
3. When the change touches a path in the repo's `## Critical paths` block, also apply the reference for that path:
   - money: [references/money.md](references/money.md)
   - schema or stored data: [references/schema.md](references/schema.md)
4. Run the test without the change and see it fail for the reason you expect. Then run it with the change and see it pass. That failure is the proof the PR shows.
5. When the rule can be decided from the source without running it, write a check instead: [references/checks.md](references/checks.md).
6. When you touch a test file, remove the tests in it that guard nothing: [references/pruning.md](references/pruning.md).

Done: the repo's check command passes, and the PR shows each failure from step 4.
