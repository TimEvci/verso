---
name: design-principles
description: Architectural invariants and design tradeoffs for Verso. Use before changing src/serve.ts, src/manifest.ts, src/overlay.ts, src/styles.ts, or proposing new UI, transport, or dependency patterns.
---

# Verso Design Principles

Hard invariants come first; tradeoffs follow. Rules already enforced by `pnpm check` are noted so prose focuses on design judgment.

## Hard Invariants

- **Local-only execution boundary:** Verso stays a local prototype (`127.0.0.1` server, loopback/local overlay hosts, matching `manifest.app` origin). Never add production runtime hooks, remote telemetry, or unapproved deploys.
- **Strict command allowlist and secret hygiene:** `src/serve.ts` and `src/manifest.ts` are `auth` critical paths. Run only manifest-declared commands on `POST` from `manifest.app` origin, never send `run` text or `cwd` to the browser, bound regexes/bodies/paths, and keep private app data, absolute paths, and personal emails out of the repo.
- **Manifest and example parity:** Every manifest field must be exercised in `checklists/example.yaml` and validated in `src/manifest.ts` (checked by `test/example.test.ts`).
- **Synced skills stay upstream:** Never edit locked skills under `.agents/skills/` locally; upstream changes to `TimEvci/skills` (checked by `.agents/verify-skills.py`).
- **Release-blocking vote rules:** A `fail` vote requires a non-empty note. A `skip` on `money` or `auth` tags blocks release and stays visually distinct as a blocking skip, not a plain pass or generic failure.
- **WCAG 2.2 AA and touch bars:** Keep >= 4.5:1 text contrast, >= 3:1 non-text/focus/status/switch contrast in light and dark modes, 24px desktop / 44px coarse-pointer targets, and visible-text accessible names (enforced in `test/styles.test.ts` and `test/overlay.test.ts`).

## Tradeoffs and Defaults

- **Framework-agnostic Web Component:** Ship one shadow-DOM `<verso-overlay>` element so host apps need no framework coupling. Keeping vs replacing `@ui-sdk/web` is an owner decision, not an incidental cleanup.
- **Compact, unobtrusive chrome:** On desktop, float as a short bottom-right card that opens check details on demand; never cover or push the host page with a full-height sidebar. Switch to a bottom sheet below 768px.
- **Neutral surfaces, semantic color only:** Follow Linear-style restraint. Keep buttons on raised neutral surfaces in both light and dark modes (never inverted solid fills or decorative accents); reserve green, red, and grey strictly for pass, fail, and skip.
- **Keyboard-first without host interference:** `Alt+V` toggles globally; all other shortcuts act only while focus is inside the overlay, never stealing host-app input, with a persistent switch to disable single-key shortcuts.
- **Prefer incremental, non-blocking primitives:** Keep hot-path server reads free of sync fs calls (background `fs.watch` snapshots, newline-aligned incremental polling cursors). Escalate competing architectures (e.g., SSE vs polling) to the owner instead of silently replacing shipped models.
