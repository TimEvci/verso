# Checks instead of prose

A check replaces a rule written in prose. When it lands, delete that prose in the same PR.

Take the first form that can decide the rule:

1. A type that makes the wrong state impossible to write. Prove it with a type test.
2. A rule that ships with the repo's linter. Turn it on.
3. A custom lint rule, when the rule is a pattern in one file: a call without an option, an import from a forbidden place.
4. A scan test, when the rule spans files or needs a table: list files with `git ls-files`, read them as text, and fail with each offending `file:line` and what to do instead. Also test the matcher on small strings, so a broken pattern cannot pass by matching nothing.
5. A behavior test, when only running the code shows the rule holds.

## UI checks

Turn repeated UI review feedback into one of these checks instead of prose:

| UI rule | Check |
|---|---|
| Design tokens (no raw colors, spacing, or radii) | Stylelint with `stylelint-declaration-strict-value` enforcing token variables. |
| Copy and style guide | Vale lint on prose, UI strings, and docs. |
| Accessibility | `eslint-plugin-jsx-a11y` for static JSX checks, paired with `axe-core` on rendered pages ([kinds.md](kinds.md)). |
| Visual regression | Playwright `toHaveScreenshot` on seeded states ([kinds.md](kinds.md)). |
| Layout invariants | Layout property tests: no overflow across widths 320 to 1600 px, long strings, empty and error states, and dark mode ([kinds.md](kinds.md)). |

Prove each check: it fails on a bad fixture and passes on a good one. Fix existing violations whose fix changes no behavior; list the rest on an allowlist with one issue.
