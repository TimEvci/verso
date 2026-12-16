# Verso: target design

This is the design Verso grows toward. The code in this repo is a local prototype of part of it: a manifest file, the overlay, and a companion server. Where they differ, the code and `checklists/example.yaml` describe what exists.

Verso asks a reviewer to check only what needs human judgment. A PR cannot merge until the reviewer works through its checklist in the preview build. Glimpse is the machine half. It checks first, so the reviewer sees only items that already work.

The name comes from *pollice verso*, "with a turned thumb": the verdict gesture in the Roman arena. Glimpse is the quick machine look. Verso is the human verdict.

Assumptions:

- The app is a web app. The reviewer opens the preview in a mobile browser. Native apps are an open decision.
- The repo is on GitHub.
- Names marked *(assumed Glimpse interface)* are not settled.

## 1. Build: one Web Component

The overlay is one custom element, `<verso-overlay>`. It works in any app, whatever its framework, because it reads only the DOM and the manifest.

- Built on [UI SDK](https://ui-sdk.dev/) (Vercel Labs, Apache 2.0, beta). `@ui-sdk/core` gives the behaviors. `@ui-sdk/web` turns them into custom elements.
- Parts it uses:
  - Drawer for the bottom sheet.
  - Popover for the marker detail.
  - Toast for "Expected state seen" and sync state.
  - `bindViewport` and `bindAvoidKeyboard` keep the sheet and the note field above the phone keyboard during dictation.
  - `createPointerKind` sizes targets for touch.
- Shadow DOM isolates its styles from the app, and the app's styles from it.
- The app loads it with one line, behind the preview flag:

```js
if (import.meta.env.VERSO_PREVIEW) import('@tevci/verso')
```

- Package: `@tevci/verso`. It is private and unpublished for now.
- The element finds the manifest at `/__verso/manifest.json` on the preview host.
- UI SDK is in beta, so the package pins an exact version. Tests on the element catch a breaking upgrade.

## 2. Manifest

CI writes one manifest per preview build. It is a build artifact, not a committed file.

The agent writes the item text. CI merges that text with Glimpse's diff data, frames and hashes. Where the agent keeps the text is an open decision (default: a fenced block in the PR description).

Example:

```yaml
version: 1
pr: 142
commit: 9f3c2e1
base: main@4b7a0d2
items:
  - id: checkout.pay.declined
    kind: action
    target: checkout.pay-button
    marker: changed
    tags: [money]
    start: /__verso/start?world=cart-with-declined-card
    step: Tap Pay with the declined test card.
    expect: A red message shows under the button. The button stays enabled.
    action: { type: tap, on: checkout.pay-button }
    assert:
      timeout_ms: 3000
      all:
        - { id: checkout.pay-error, state: visible }
        - { id: checkout.pay-button, state: enabled }
    why: Declined cards used to clear the form.
    frames: { before: frames/a1.png, after: frames/a2.png }
    hash: 5e1d…
  - id: checkout.summary.spacing
    kind: look
    target: checkout.summary
    marker: changed
    start: /__verso/start?world=cart-3-items
    step: Look at the order summary.
    expect: The total lines up with the item prices.
    why: Fixed a 4 px offset on small screens.
    frames: { before: frames/b1.png, after: frames/b2.png }
    hash: 77ac…
  - id: checkout.promo.removed
    kind: removed
    target: checkout.promo-link
    marker: removed
    start: /__verso/start?world=cart-3-items
    step: Look where the promo link was.
    expect: No gap. The summary moves up.
    last_bounds: { x: 16, y: 412, w: 120, h: 24 }
    frames: { before: frames/c1.png }
    hash: 0b9e…
```

Fields:

- `id`: stable item ID, `screen.element.case`.
- `kind`: `action` (do something, then check a state), `look` (looking only), or `removed` (the element is gone).
- `target`: the `data-verify` ID of the element that changed. It gets the marker.
- `marker`: `new`, `changed`, `moved`, or `removed`.
- `tags`: optional risk tags, such as `money` or `auth`. The status rule reads them.
- `start`: seeded deep link. It opens the app in the right state, with login and setup done. *(World states: assumed Glimpse interface.)*
- `step`, `expect`: text for the human. One action, one expected result.
- `action`: machine form of `step`, for `action` items. `type` is `tap`, `type-text`, `swipe`, or `select`. `on` is the `data-verify` ID to act on. It can differ from `target`. The overlay listens for this event. Glimpse replays it headless. *(Journey IR: assumed Glimpse interface.)*
- `assert`: machine form of `expect`. Each entry is a `data-verify` ID and a state: `visible`, `hidden`, `enabled`, `disabled`, `focused`, or `text:<value>`. `timeout_ms` bounds the wait.
- `why`: one line on what changed and why.
- `last_bounds`: only for `removed`. It draws the ghost outline, because no element exists.
- `frames`: before and after screenshots.
- `hash`: the vote key. See section 4.

Fallback without Glimpse: CI maps changed files to routes and components and finds `data-verify` IDs in the diff. A headless browser takes frames at the `start` link. Asserts are not pre-run, so those items show "not pre-checked".

## 3. Overlay on a phone

Open: the PR comment links to `<preview>/?verso=1`.

Layout:

- A bottom sheet, collapsed to one bar: "Verso 2 of 6 · checkout.pay". The app stays usable above it.
- Markers are small dots on the changed elements, with one letter: N, C, M, or R. A removed element shows a dashed ghost outline.
- Tap a marker: the sheet opens to that item. It shows the before and after frames (swipe to compare), the `why` line, the step and the expectation.

Flow for one item:

1. The overlay opens the `start` link.
2. It pulses the `on` element and shows the step.
3. `action`: the reviewer does the step. The overlay detects the event on the `on` ID, then waits for `assert`. Pass: "Expected state seen". Fail: "Expected state not seen", and the downvote button is first.
4. `look` and `removed`: no detection. The vote buttons show at once.
5. Vote:
   - Thumb up: one tap.
   - Thumb down: the note field opens with the mic ready. The note is required. The overlay attaches a screenshot with the target bounds, the ID, the step and the frames.
   - Skip: one tap. Recorded as skipped.
6. The sheet moves to the next item.

Phone rules:

- Every control is at least 44 px and sits in the bottom third of the screen.
- The sheet never covers the target. It moves up or down.
- A drag handle hides the overlay for a clean look.
- Votes queue offline and sync when the network returns.

## 4. Votes and PR status

Vote record: `pr`, `item id`, `hash`, `vote` (up, down, or skip), `note`, `attachments`, `reviewer`, `time`.

Vote key: a vote belongs to `(item id, hash)`, not to a commit. The hash covers:

- the item text, `action` and `assert`;
- the source diff of the target;
- a perceptual fingerprint of the after frame, so a shared-CSS change that alters how an item looks reopens it.

After a push, CI builds a new manifest. A vote whose hash still matches carries over. An item with a new hash opens again with a marker. A rebase on `main` that changes a screen also changes its fingerprint, so that item reopens. Small render noise stays under the fingerprint's tolerance.

Who posts the status:

- On each push, CI posts `verso: pending` on the head commit. It then asks the vote service to recompute from carried-over votes.
- On each vote, the vote service posts the new status on the current head commit.
- The status is a commit status. A commit status needs only a token with push access. A check run needs a GitHub App ([GitHub docs](https://docs.github.com/en/rest/checks/runs)).

Status rule. Text: "verso: 5/6 approved, 1 rejected, 0 skipped".

- Red: any item is rejected.
- Pending: any item has no vote.
- Green: every item is approved or skipped, and no skipped item has a `money` or `auth` tag.

The repo can make the status required for merge.

After a downvote: each downvote becomes a fix task for the agent, with the item, the note and the attachments. The agent fixes and pushes. The item gets a new hash and opens again.

Taste loop: downvote notes go to Glimpse as candidate Design.md rules. *(Assumed Glimpse interface.)*

Who may vote: a reviewer who signs in with GitHub and has write access to the repo. The vote service checks this.

## 5. Production safety

Each rule has a machine check.

When a preview server and production run the same image, a build flag cannot keep Verso out of production. There the guard must be a runtime env var, such as `VERSO_URL`, set only where Verso may run, plus the host check below.

- **The overlay is preview-only.** Check: the `VERSO_PREVIEW` flag gates the only import. The production build drops it as dead code.
- **No overlay code ships.** Check: CI scans the production bundle for the overlay's own symbols, including `verso-overlay` and `/__verso/`. Any hit fails. It does not scan for UI SDK, because the app may use UI SDK itself.
- **No `data-verify` ships.** Check: a build plugin strips the attribute. The same scan fails on any `data-verify` in production HTML or JS.
- **The overlay cannot start in production.** Check: the element's `connectedCallback` checks the host against a preview allowlist and refuses to start. A unit test covers it.
- **Seeded start links stay in preview.** Check: `/__verso/start` exists only behind the flag. CI proves the production build returns 404 for it.
- **Every changed interactive element is tagged.** Check: a lint rule fails if a changed interactive element has no `data-verify` ID or no accessible name.

## 6. Draft skill: `verso`

```markdown
---
name: verso
description: Write the Verso checklist (human verification) for a UI change. Use when a PR changes what a user can see or feel in a web app with preview builds.
---

# Verso

## When an item is needed
- Add an item for each change a person can see or feel: layout, colour, copy, motion, feedback, flow.
- Add no item for refactors, types, tests, or changes Glimpse proves alone.
- If Glimpse can assert the whole expectation and nothing is visual, skip the item.

## Write an item
- One action and one expected result. "Tap Pay with the declined test card. Expect: a red message under the button. The button stays enabled."
- Name what the reviewer sees, not the code.
- Give every `action` item an `action` and an `assert` that match the text.
- Use `look` for visual-only changes. Use `removed` for anything you deleted.
- Tag items on payments or sign-in with `money` or `auth`.
- Pick the `start` world state that skips the most setup.
- Write `why` in one line, from the user's view.

## Name IDs
- `screen.element`, lower case, hyphens inside a part: `checkout.pay-button`.
- Never rename an ID that exists. Before and after match by ID.
- Item IDs add a case: `checkout.pay.declined`.

## After a downvote
- Read the note and the attachments. Fix only that item.
- Change the item text only if the expectation was wrong. Say so in the PR.
```

## 7. Open decisions

Each has a recommended default first.

1. **Vote service and status poster.** Default: a small serverless function with a free-tier key-value store, on a free plan with no card. It holds votes and posts the commit status with a repo-scoped token. Alternative: a GitHub App with check runs, for a richer check page, at the cost of app setup.
2. **Where the agent keeps item text.** Default: a fenced `verso` block in the PR description. Nothing lands in `main`. Alternative: a fixed file `.verso/items.yaml` that a post-merge job clears.
3. **Do skips pass?** Default: yes, except items tagged `money` or `auth`. The status text always shows the skip count.
4. **Glimpse contract.** To settle with Glimpse: the journey IR for `action` and `assert`, world-state names behind `start`, the frame format and fingerprint, and the taste-loop input.
5. **Who may vote.** Default: anyone with write access. Alternative: only the PR's requested reviewers.
6. **Native apps.** Default: web only for v1. Native needs accessibility IDs instead of `data-verify` and a native overlay.
7. **Item cap per PR.** Default: warn above 8 items, fail above 15. A long checklist means the PR is too big.
8. **Missing items.** Default: CI fails if a tagged change has no item and no `no-verso: <reason>` line.
