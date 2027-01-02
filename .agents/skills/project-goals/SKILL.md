---
name: project-goals
description: Product scope, subsystem priorities, and measurable verification bars for Verso. Use when scoping changes, triaging PRs, or deciding whether work is ready to merge.
---

# Verso Project Goals

Verso is a local human-verification checklist overlay (`<verso-overlay>`) and companion server (`src/serve.ts`) for checking release behavior that requires human judgment, with verdicts saved as Markdown.

## Subsystem Priorities

1. **P0: Server and manifest security (`src/serve.ts`, `src/manifest.ts`, `src/regex.ts`):** Preserve strict loopback `Host` and `manifest.app` `Origin` checks, manifest-only command execution, zero `run`/`cwd` leakage, path containment, ReDoS protection, lossless time-budgeted evidence cursors, and non-blocking `fs.watch` snapshots.
2. **P1: Keyboard and touch review UX (`src/overlay.ts`, `src/styles.ts`, `src/keys.ts`):** Keep reviewing fast on desktop card and mobile sheet, preserve focus/scroll/drafts across updates, surface `money`/`auth` blocking skips clearly, and maintain WCAG 2.2 AA contrast and target sizes.
3. **P2: Lean bundle and repo parity (`scripts/build.mjs`, `checklists/example.yaml`, CI):** Keep `pnpm` tooling green, bundle size within budget, `checklists/example.yaml` covering all manifest fields, and synced skills untouched.
4. **P3: Target design (`docs/spec.md`, deferred):** Hosted vote service, GitHub commit statuses, DOM `data-verify` markers, and Glimpse integration remain future scope unless explicitly requested.

## Measurable Verification Bars

- **Full pipeline:** `pnpm check` passes (TypeScript `tsc`, Biome with `noExplicitAny: error`, Vitest suite, esbuild, and `python3 .agents/verify-skills.py`).
- **Bundle budgets (`test/build.test.ts`):** CSS < 20 KB, raw `dist/verso.js` < 240 KB, gzipped < 85 KB, and no `@ui-sdk/web` `web.css` import.
- **Server limits (`src/serve.ts`):** `POST /results` <= 1 MiB (413 above), evidence regex <= 512 chars, tail <= 256 KiB, line <= 16,384 UTF-16 code units, scan budget <= 200 ms with cursor resuming on the first unscanned line. Cached `GET /manifest.json` and `GET /verso.js` make zero sync or hot-path `stat`/`readFile` calls; `GET /evidence/*` may call async `stat`.
- **Accessibility (`test/styles.test.ts`):** >= 4.5:1 text/fail contrast and >= 3:1 control/focus/status/switch contrast in light and dark modes; `--target-min` 24px desktop and 44px on `pointer: coarse`.
- **Critical-path proof:** Any change to `src/serve.ts` or `src/manifest.ts` requires a failing-before / passing-after test and observed HTTP verification in the PR.

## Out of Scope Without Owner Approval

- Publishing `@tevci/verso` to npm, removing `private: true`, adding a license, or adding deployment workflows.
- Replacing core dependencies (`@ui-sdk/web`) or transport/UX models (polling vs SSE, blocking-skip semantics) when open PRs conflict on design.
