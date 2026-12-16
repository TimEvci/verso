# Verso

Verso is a checklist overlay for verifying a release by hand. A person works through each check in the running app: they follow the steps, watch evidence tailed from the app's logs, and vote Pass, Fail or Skip. The votes are saved as a Markdown file.

It has two parts:

- `<verso-overlay>`: a Web Component built on [UI SDK](https://ui-sdk.dev/) (`@ui-sdk/web`). It starts only on a local host.
- `src/serve.ts`: a small companion server. It serves the overlay and the manifest, tails evidence files, runs the setup and action commands the manifest declares, and writes the results.

## Try it

```sh
npm ci
npm run build
npm run serve -- --manifest checklists/example.yaml --port 4870
```

Then load the overlay in the app named by the manifest's `app` field:

```html
<script type="module" src="http://127.0.0.1:4870/verso.js"></script>
```

Results go to `results/<manifest id>.md`.

## Manifest

[checklists/example.yaml](checklists/example.yaml) shows every field: evidence sources, items with a `setup` command, `steps` with `{{variables}}`, `expect`, `evidence`, `actions`, `tags`, `pr` and `start`. Paths in a manifest are relative to its folder. A setup command prints a last JSON line, `{"start": "/path", "vars": {...}}`, which fills the variables.

## Develop

`npm run check` runs the typecheck, the tests, the build and the skills check.

## Open decisions

- License: none yet.
- npm: the package `@tevci/verso` is private and unpublished.
- [docs/spec.md](docs/spec.md) holds the target design beyond this prototype.
