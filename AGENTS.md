# Verso

- Check command: `pnpm check` (includes TypeScript type checking, Biome linting and formatting, Vitest tests, esbuild bundling, and skill verification). CI runs it on every PR and on pushes to `main`.
- Lint and format locally: `pnpm lint` (`biome check .`) and `pnpm format` (`biome check --write .`).
- Pre-commit hook: `.githooks/pre-commit` runs `npm run typecheck` and `python3 .agents/verify-skills.py` before each commit. `pnpm install` (or `npm install`) activates it automatically via the `prepare` script, or run `git config core.hooksPath .githooks` manually. Run `pnpm check` for full local parity with CI (which also runs linting, tests, and build).
- `private: true` stays in `package.json`. Publishing to npm and the license are the owner's open decisions.
- `checklists/example.yaml` must show every manifest field. When you add a field, add it there; `test/example.test.ts` loads it.

## Critical paths

- `src/serve.ts`: auth
- `src/manifest.ts`: auth

Deploys: nothing. No workflow deploys, publishes or releases.

The companion server runs shell commands. It must run only commands the manifest declares, only for a POST from the manifest's `app` origin, and it must never send a command's `run` text to the browser.

## Repository contract

- Use [.agents/skills/design-principles/SKILL.md](.agents/skills/design-principles/SKILL.md) for constraints and tradeoffs.
- Use [.agents/skills/project-goals/SKILL.md](.agents/skills/project-goals/SKILL.md) for priorities and acceptance criteria.
- Read [.agents/project.json](.agents/project.json) for core paths and the check command.
- For changes to this guide or skills, use the cases in [.agents/evals/](.agents/evals/).
- Link the pull request to an open issue assigned to its author (`Fixes #N`).
