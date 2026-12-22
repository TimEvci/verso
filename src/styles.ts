export const overlayCss = `
:host {
  all: initial;
  --bg: #ffffff;
  --bg-2: #f7f8f9;
  --bg-3: #eff0f2;
  --hover: #f1f2f4;
  --border: #e5e6e9;
  --border-2: #d8d9dd;
  --text: #1c1d21;
  --text-2: #5b5f67;
  --text-3: #676b73;
  --control: #ffffff;
  --control-edge: #767a84;
  --control-strong: #5b5f67;
  --control-press: #eceef1;
  --control-shadow: 0 1px 0 rgb(0 0 0 / .04), 0 1px 2px rgb(0 0 0 / .06);
  --focus: #4a4e57;
  --soft: #eff0f2;
  --pass: #218758;
  --fail: #c23834;
  --skip: #6b7382;
  --ring-track: #e6e8ec;
  --on-status: #ffffff;
  --overlay: oklch(1 0 0 / 0.7);
  --shadow: 0 0 0 1px rgb(0 0 0 / .04), 0 8px 24px rgb(0 0 0 / .10), 0 2px 6px rgb(0 0 0 / .06);
  --mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --target-min: 24px;
  color-scheme: light;
  font: 13px/1.5 var(--font-inter, "Inter"), -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
  color: var(--text);
}
@media (prefers-color-scheme: dark) {
  :host {
    --bg: #17181b;
    --bg-2: #1d1e22;
    --bg-3: #24262b;
    --hover: #222428;
    --border: #2b2d32;
    --border-2: #383a40;
    --text: #ecedef;
    --text-2: #a4a8b0;
    --text-3: #9094a0;
    --control: #24262b;
    --control-edge: #7a7e88;
    --control-strong: #989ca6;
    --control-press: #1d1f23;
    --control-shadow: 0 1px 0 rgb(255 255 255 / .04) inset, 0 1px 2px rgb(0 0 0 / .4);
    --focus: #b8bcc4;
    --soft: #2a2d33;
    --pass: #4cb782;
    --fail: #eb6b67;
    --skip: #8b93a1;
    --ring-track: #2c2f36;
    --on-status: #17181b;
    --overlay: oklch(0 0 0 / 0.7);
    --shadow: 0 0 0 1px rgb(255 255 255 / .06), 0 12px 32px rgb(0 0 0 / .45);
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
a, button, input, select, textarea, label { touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
svg { width: 14px; height: 14px; flex: none; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; border-radius: 6px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }

kbd {
  display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 4px;
  border: 1px solid var(--border-2); border-bottom-width: 2px; border-radius: 4px;
  background: var(--bg); color: var(--text-3); font: 500 10.5px/1 var(--mono);
}
kbd + kbd { margin-left: 3px; }

.launcher {
  position: fixed; right: 0; top: 50%; transform: translateY(-50%); z-index: 2147483000;
  display: grid; justify-items: center; gap: 7px; padding: 10px 8px 9px 9px;
  border: 1px solid var(--control-edge); border-right: 0; border-radius: 12px 0 0 12px;
  background: var(--bg); color: var(--text-2); box-shadow: var(--shadow);
  height: auto; min-height: 0; font: inherit; cursor: pointer; transition: padding .18s ease, box-shadow .18s ease;
}
.launcher[data-open] { display: none; }
.launcher:hover { padding-right: 14px; border-color: var(--control-strong); box-shadow: 0 8px 28px rgba(0,0,0,.14), 0 0 0 1px var(--control-strong); }
.ring {
  position: relative; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%;
  transition: background .3s ease;
}
.ring-core {
  display: grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--bg);
  color: var(--text-2); font: 600 10.5px/1 var(--mono);
}
.ring-core svg { width: 12px; height: 12px; }
.launcher.done .ring-core svg { width: 20px; height: 20px; }
.launcher.done.pass .ring-core { color: var(--pass); }
.launcher.done.fail .ring-core { color: var(--fail); }
.launcher-count { font: 600 11px/1 var(--mono); color: var(--text); letter-spacing: -.02em; }
.launcher-count span { color: var(--text-3); font-weight: 500; }
.launcher.fail .launcher-count { color: var(--fail); }
.launcher-label {
  position: absolute; right: calc(100% + 8px); top: 50%; transform: translate(4px, -50%); opacity: 0; pointer-events: none;
  display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; padding: 6px 8px;
  border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); box-shadow: var(--shadow);
  font-size: 12px; font-weight: 600; transition: opacity .15s ease, transform .15s ease;
}
.launcher:focus-visible .launcher-label { opacity: 1; transform: translate(0, -50%); }
@media (hover: hover) { .launcher:hover .launcher-label { opacity: 1; transform: translate(0, -50%); } }
@media (hover: none) { .launcher:hover { padding-right: 8px; } }

.backdrop {
  position: fixed; inset: 0; z-index: 2147483000;
  background: var(--overlay);
}
.viewport {
  position: fixed; inset: 0; z-index: 2147483001;
  display: flex; flex-direction: column; justify-content: flex-end;
  pointer-events: none;
}
.viewport > * { pointer-events: auto; }
.drawer-content.side {
  position: fixed; inset: auto 16px 16px auto; width: min(380px, calc(100vw - 32px)); height: auto; max-height: min(560px, calc(100vh - 32px), 72vh);
  border: 1px solid var(--border); border-radius: 12px; background: var(--bg); box-shadow: var(--shadow);
  padding: 0; overflow: hidden; display: flex; flex-direction: column; outline: none;
}
.drawer-content.sheet {
  position: relative; width: 100%; max-width: 32rem; margin-inline: auto;
  height: var(--sheet-height, 55dvh); max-height: 94dvh;
  background: var(--bg); border-top: 1px solid var(--border); border-radius: 14px 14px 0 0; box-shadow: var(--shadow);
  padding: 0; overflow: hidden; display: flex; flex-direction: column; outline: none;
  transition: height .2s cubic-bezier(.32, .72, 0, 1);
}
.drawer-content.sheet[data-dragging] { transition: none; }
.drawer-handle { display: flex; justify-content: center; padding: 6px 0 0; flex: none; touch-action: none; }
.drawer-handle button { width: 56px; min-width: var(--target-min); min-height: var(--target-min); padding: 0; border: 0; background: transparent; position: relative; cursor: grab; touch-action: none; }
.drawer-handle button:active { cursor: grabbing; }
.drawer-handle button::after { content: ""; position: absolute; left: 12px; right: 12px; top: 50%; height: 4px; transform: translateY(-50%); border-radius: 999px; background: var(--control-edge); }

.panel { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.panel-body { display: flex; flex-direction: column; min-height: 0; flex: 1; }

.top { display: flex; align-items: center; gap: 10px; padding: 12px 12px 10px 16px; }
.brand { color: var(--text); }
.brand svg { width: 18px; height: 18px; display: block; }
.heading { flex: 1; min-width: 0; display: grid; }
.heading .title, .heading .sub { margin: 0; padding: 0; }
.title { display: block; line-height: 18px; font-size: 13px; font-weight: 600; letter-spacing: -.005em; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sub { line-height: 16px; display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-3); }
.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-3); }
.dot.pass { background: var(--pass); } .dot.fail { background: var(--fail); }
.icon {
  display: grid; place-items: center; width: 28px; height: 28px; padding: 0;
  border: 0; border-radius: 6px; background: transparent; color: var(--text-3); cursor: pointer;
}
.icon:hover, .icon[aria-pressed="true"] { background: var(--hover); color: var(--text); }
.icon kbd, .icon .icon-glyph { border: 0; background: transparent; font: 500 12px/1 var(--mono); color: inherit; }

.segments { display: flex; gap: 3px; padding: 0 16px 10px; }
.seg { flex: 1; height: 3px; border-radius: 2px; background: var(--bg-3); }
.seg.pass { background: var(--pass); } .seg.fail, .seg.skip.blocked { background: var(--fail); } .seg.skip { background: var(--skip); }

.list { list-style: none; margin: 0; padding: 4px 8px 8px; overflow-y: auto; min-height: 0; }
.list-foot { border-top: 1px solid var(--border); padding: 8px 12px 10px 16px; }
.list-toast { margin: 0 12px 12px; }
.detail:focus:not(:focus-visible) { outline: none; }
.detail:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.help:focus:not(:focus-visible) { outline: none; }
.help:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.back {
  display: inline-flex; align-items: center; gap: 4px; min-width: var(--target-min); min-height: var(--target-min); padding: 0 8px 0 4px; margin-right: 2px;
  border: 1px solid var(--control-edge); border-radius: 6px; background: var(--bg); color: var(--text-2);
  font: 500 12px/1 inherit; font-family: inherit; cursor: pointer;
}
.back:hover { border-color: var(--control-strong); background: var(--hover); color: var(--text); }
.row {
  width: 100%; display: flex; align-items: center; gap: 10px; min-height: 32px; padding: 6px 8px;
  border: 0; border-radius: 6px; background: transparent; color: var(--text-2); text-align: left;
  font: inherit; cursor: pointer;
}
.row:hover { background: var(--hover); }
.row.selected { background: var(--bg-3); color: var(--text); }
.row-text { flex: 1; min-width: 0; display: grid; gap: 1px; }
.row-title { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; transition: color .2s ease; }
.row.pass .row-title, .row.skip:not(.blocked) .row-title { color: var(--text-3); font-weight: 450; }
.row.pass.selected .row-title, .row.skip:not(.blocked).selected .row-title { color: var(--text-2); }
.row-note { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11.5px; color: var(--fail); }
.row-when { color: var(--text-3); font-size: 11.5px; white-space: nowrap; }
.row.pop .status { animation: pop .32s cubic-bezier(.3,1.6,.5,1); }
@keyframes pop { 0% { transform: scale(.4); } 100% { transform: scale(1); } }
.verdict, .finished {
  display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--tone) 30%, var(--border));
  background: color-mix(in srgb, var(--tone) 8%, var(--bg)); color: var(--text-2); font-size: 12.5px;
}
.verdict { --tone: var(--pass); }
.verdict.fail, .verdict.skip.blocked, .finished.fail { --tone: var(--fail); }
.verdict.skip { --tone: var(--skip); }
.finished { --tone: var(--pass); align-items: center; margin: 2px 12px 6px; padding: 10px 10px 10px 12px; }
.finished.compact { margin: 0; padding: 7px 8px 7px 10px; }
.verdict .status, .finished .status { padding-top: 1px; }
.verdict strong, .finished strong { color: var(--text); font-weight: 600; }
.verdict-text { display: grid; gap: 2px; }
.verdict-warn { color: var(--fail); }
.verdict-note { color: var(--text); }
.finished-text { flex: 1; display: grid; gap: 1px; }
.finished-text span { color: var(--text-3); font-size: 11.5px; }
@media (prefers-reduced-motion: reduce) { .row.pop .status { animation: none; } .launcher, .launcher-label, .ring, .switch, .switch-thumb, .drawer-content.sheet { transition: none; } }
.row-meta { color: var(--text-3); font: 11.5px var(--mono); }
.status { display: grid; place-items: center; color: var(--text-3); }
.status.pass { color: var(--pass); } .status.fail, .status.skip.blocked { color: var(--fail); } .status.skip { color: var(--skip); }

.detail { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 16px 16px; display: grid; align-content: start; grid-auto-rows: max-content; gap: 10px; }
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.id { justify-self: start; font: 11.5px var(--mono); color: var(--text-3); background: none; padding: 0; }
.tag {
  padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border);
  font-size: 11px; font-weight: 500; color: var(--text-2);
}
.tag.money::before, .tag.auth::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; background: #e2a33b; vertical-align: 1px; }
.pr { margin-left: auto; display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-width: var(--target-min); min-height: var(--target-min); padding: 0 6px; border-radius: 6px; color: var(--text-2); font-size: 12px; text-decoration: none; }
.pr:hover { background: var(--hover); color: var(--text); text-decoration: none; }
.pr svg { width: 12px; height: 12px; }
.item-title { margin: 0; font-size: 16px; font-weight: 600; line-height: 1.35; letter-spacing: -.01em; }

.start {
  display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 12px;
  border: 1px solid var(--border); border-radius: 8px; background: var(--bg-2);
}
.start.ready { border-color: color-mix(in srgb, var(--pass) 35%, var(--border)); }
.start-text { flex: 1; min-width: 0; display: grid; }
.start-title { font-weight: 500; font-size: 12.5px; }
.start-sub { color: var(--text-3); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.label { margin: 6px 0 0; font-size: 11.5px; font-weight: 500; color: var(--text-3); }
.label-row { display: flex; align-items: baseline; justify-content: space-between; }
.steps { margin: 0; padding: 0; list-style: none; counter-reset: step; display: grid; gap: 6px; color: var(--text); }
.steps li { counter-increment: step; display: grid; grid-template-columns: 18px 1fr; gap: 6px; }
.steps li::before { content: counter(step); color: var(--text-3); font: 11.5px/1.7 var(--mono); text-align: right; }
.expect { padding: 2px 0 2px 12px; border-left: 2px solid var(--control-strong); color: var(--text); }
a { color: var(--text); text-decoration: underline; text-decoration-color: var(--text-3); text-decoration-thickness: 1px; text-underline-offset: 2px; overflow-wrap: anywhere; }
a:hover { text-decoration-color: currentColor; }
a:hover { text-decoration: underline; }
code { font: 12px var(--mono); padding: 0 3px; border-radius: 4px; background: var(--bg-3); overflow-wrap: anywhere; }
mark { background: color-mix(in srgb, #e2a33b 22%, transparent); color: inherit; border-radius: 3px; padding: 0 2px; font: 12px var(--mono); }

.evidence { display: grid; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.source + .source { border-top: 1px solid var(--border); }
.source-head { display: flex; justify-content: space-between; align-items: center; padding: 7px 10px; background: var(--bg-2); font-size: 12px; color: var(--text-2); font-weight: 500; }
.count { min-width: 20px; padding: 0 6px; border-radius: 999px; background: var(--bg-3); color: var(--text-3); font: 600 11px/18px var(--mono); text-align: center; }
.count.has { background: var(--soft); color: var(--text); }
.source ul { list-style: none; margin: 0; padding: 6px 10px 8px; display: grid; gap: 3px; font: 11.5px/1.5 var(--mono); color: var(--text-2); }
.source li { overflow-wrap: anywhere; }
.waiting { display: flex; align-items: center; gap: 8px; color: var(--text-3); font-family: inherit; }
.pulse { width: 6px; height: 6px; border-radius: 50%; background: var(--text-3); animation: pulse 1.6s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .25; } }

.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 28px; padding: 0 10px;
  border: 1px solid var(--control-edge); border-radius: 6px; background: var(--control); color: var(--text); box-shadow: var(--control-shadow);
  transition: background-color .12s ease-out, border-color .12s ease-out;
  font: 500 12.5px var(--font-inter, "Inter"), system-ui, sans-serif; white-space: nowrap; cursor: pointer; text-decoration: none;
}
.btn:hover { border-color: var(--control-strong); text-decoration: none; }
.btn:active, .vote:active, .back:active { background: var(--control-press); box-shadow: none; }
.btn.primary { border-color: var(--control-strong); font-weight: 600; }
.btn.primary:hover { border-color: var(--text); }
.btn:disabled { opacity: .55; cursor: default; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; }
.link { border: 0; background: none; min-width: var(--target-min); min-height: var(--target-min); padding: 0 6px; border-radius: 6px; color: var(--text-3); font: inherit; font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px; }
.link:hover { background: var(--hover); color: var(--text); }
.spinner { width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid currentColor; border-right-color: transparent; animation: spin .7s linear infinite; }
@keyframes spin { to { transform: rotate(1turn); } }
.toast { margin: 0; padding: 7px 10px; border-radius: 6px; background: var(--bg-2); color: var(--text-2); font: 11.5px var(--mono); overflow-wrap: anywhere; }

.dock { flex-shrink: 0; border-top: 1px solid var(--border); padding: 10px 12px 12px; display: grid; gap: 8px; background: var(--bg); padding-bottom: max(12px, env(safe-area-inset-bottom)); }
.error { margin: 0; color: var(--fail); font-size: 12px; }
.note textarea {
  width: 100%; min-height: 32px; max-height: 96px; resize: none; field-sizing: content; padding: 6px 10px;
  border: 1px solid var(--control-edge); border-radius: 6px; background: var(--bg-2); color: var(--text);
  font: 13px/1.45 var(--font-inter, "Inter"), system-ui, sans-serif;
}
.note textarea::placeholder { color: var(--text-3); }
.note textarea:focus { border-color: var(--control-strong); background: var(--bg); }
.votes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.vote {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px;
  border: 1px solid var(--control-edge); border-radius: 6px; background: var(--control); color: var(--text); box-shadow: var(--control-shadow);
  transition: background-color .12s ease-out, border-color .12s ease-out;
  font: 500 12.5px var(--font-inter, "Inter"), system-ui, sans-serif; cursor: pointer;
}
.vote:hover { border-color: var(--control-strong); }
.vote.pass svg { color: var(--pass); } .vote.fail svg { color: var(--fail); } .vote.skip svg { color: var(--skip); }
.vote.chosen.pass { border-color: var(--pass); background: color-mix(in srgb, var(--pass) 12%, var(--control)); }
.vote.chosen.fail { border-color: var(--fail); background: color-mix(in srgb, var(--fail) 12%, var(--control)); }
.vote.chosen.skip { border-color: var(--skip); background: color-mix(in srgb, var(--skip) 12%, var(--control)); }
.vote kbd { margin-left: 2px; }
.foot { display: flex; justify-content: space-between; align-items: center; color: var(--text-3); font-size: 11.5px; }
.foot > span { display: inline-flex; align-items: center; gap: 4px; }
.foot-warn { color: var(--text-2); }
.foot-actions { margin-left: auto; gap: 12px !important; }

.help { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 16px 16px; }
.help-setting {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 12px; margin-bottom: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-2);
}
.help ul + .help-setting { margin-top: 12px; }
.help-setting-text { display: grid; gap: 2px; min-width: 0; }
.help-setting-title { font-weight: 500; font-size: 12.5px; color: var(--text); }
.help-setting-desc { font-size: 11.5px; color: var(--text-3); line-height: 1.35; }
.switch {
  position: relative; flex: none; width: 34px; height: 20px; padding: 2px;
  border: 1px solid var(--control-edge); border-radius: 999px; background: var(--bg-3);
  cursor: pointer; transition: background-color .15s ease, border-color .15s ease;
}
.switch[aria-checked="true"] { background: var(--pass); border-color: var(--pass); }
.switch-thumb {
  display: block; width: 14px; height: 14px; border-radius: 50%; background: var(--control-strong);
  box-shadow: 0 1px 2px rgb(0 0 0 / .2); transition: transform .15s ease;
}
.switch[aria-checked="true"] .switch-thumb { transform: translateX(14px); background: var(--on-status); }
.help:focus-visible { outline-offset: -2px; }
.help h3 { margin: 0 0 8px; font-size: 11.5px; font-weight: 500; color: var(--text-3); }
.help ul { list-style: none; margin: 0; padding: 0; display: grid; }
.help li { display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid var(--border); }
.help .keys { display: inline-flex; align-items: center; white-space: nowrap; }
.help .hint { color: var(--text-3); font-size: 12px; line-height: 1.7; }

@media (pointer: coarse) {
  :host { --target-min: 44px; }
  kbd { display: none; }
  .row { min-height: var(--target-min); }
  .btn, .vote, .icon { min-height: var(--target-min); }
  .btn, .vote { min-width: var(--target-min); }
  .icon { width: var(--target-min); min-width: var(--target-min); }
  .switch::before { content: ""; position: absolute; top: 50%; left: 50%; width: var(--target-min); height: var(--target-min); transform: translate(-50%, -50%); }
  .back { padding: 0 12px 0 8px; }
  .link { padding: 0 10px; }
  .note textarea { min-height: var(--target-min); font-size: 16px; }
  .foot { flex-wrap: wrap; gap: 4px 12px; }
  .foot-hint { visibility: hidden; }
}

.launcher-count, .sub, .row-when, .count, .back { font-variant-numeric: tabular-nums; }
@media (prefers-contrast: more) {
  :host { --border: var(--text-2); --border-2: var(--text-2); --control-edge: var(--text-2); --control-strong: var(--text); --focus: var(--text); --text-3: var(--text-2); }
  :focus-visible, .detail:focus-visible, .help:focus-visible { outline-width: 3px; outline-color: var(--text); }
  .detail:focus-visible, .help:focus-visible { outline-offset: -3px; }
}
`;
