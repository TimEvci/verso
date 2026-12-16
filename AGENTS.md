# Verso

- Check command: `pnpm check` (includes TypeScript type checking, Biome linting and formatting, Vitest tests, esbuild bundling, and skill verification). CI runs it on every PR and on pushes to `main`.
- Lint and format locally: `pnpm lint` (`biome check .`) and `pnpm format` (`biome check --write .`).
- `private: true` stays in `package.json`. Publishing to npm and the license are the owner's open decisions.
- `checklists/example.yaml` must show every manifest field. When you add a field, add it there; `test/example.test.ts` loads it.

## Critical paths

- `src/serve.ts`: auth
- `src/manifest.ts`: auth

Deploys: nothing. No workflow deploys, publishes or releases.

The companion server runs shell commands. It must run only commands the manifest declares, only for a POST from the manifest's `app` origin, and it must never send a command's `run` text to the browser.
