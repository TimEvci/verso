# The declaration in AGENTS.md

```markdown
## Critical paths

- `prisma/schema.prisma`: schema
- `src/features/payouts/**`: money
- `src/app/api/stripe/webhook/**`: money
- `src/features/auth/**`: auth
- `.github/workflows/deploy-*.yaml`: deploy

Deploys: a GitHub release deploys to production. A merge to main deploys only the preview.
```

- One entry per line: a glob in backticks, a colon, its kind. `*` stays in one folder; `**` spans folders.
- The block ends at the next heading. `gate.py` reads only the entries in it.
- `None.` as the only content means the repo has no critical path. Write that only after a scan found none.
- The `Deploys:` line says what reaches production and when: on merge, on release, on tag, or by hand.
