---
name: critical-paths
description: Find the paths in a repo where a mistake costs money, data, access or production, declare them in the repo's AGENTS.md, and gate releases on them. Use when setting up a repo, when its AGENTS.md has no `## Critical paths` block, when a change adds a payment, schema, auth, secret or deploy path, or before a release.
---

# Critical paths

A critical path is a file or folder where one bad change moves money wrongly, loses or exposes data, opens access, or reaches production. The repo declares them; the gate reads the declaration, so no agent has to remember it. A repo with no block counts as all critical.

1. Draft: `python3 <this skill>/scripts/scan.py`. It suggests paths by kind from names, SDK imports and workflow commands.
2. Review the draft against [references/kinds.md](references/kinds.md). Drop what only shows or mentions the thing (a page that lists invoices), add what the scan cannot see (a config file that sets prices), and widen to a folder glob where the whole folder is critical.
3. Write the block into `AGENTS.md` in the format of [references/declaration.md](references/declaration.md), with the repo's `Deploys:` line. Ship it as its own PR by the repo's rules.
4. Wire the gate into the release or deploy workflow as [references/gate.md](references/gate.md) says.
5. When a later change adds a critical path, add it to the block in the same PR.

Done: `python3 <this skill>/scripts/gate.py <last release> HEAD` lists the critical files a release would ship, and the release workflow runs it.
