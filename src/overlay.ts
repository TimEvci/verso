import "@ui-sdk/web/drawer";
import uiCss from "./drawer.css";
import {
  failNoteError,
  formatShortcut,
  isApplePlatform,
  type KeyAction,
  keyAction,
  type ShortcutEnv,
  shortcutsFor,
} from "./keys";
import { type Item, type Manifest, REPO_RE, type Vote } from "./manifest";
import {
  castVote,
  currentVote,
  NoteRequired,
  type Records,
  type Summary,
  skipBlocks,
  summarize,
  toMarkdown,
} from "./results";
import { overlayCss } from "./styles";

export const ALLOWED_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

export function hostAllowed(hostname: string): boolean {
  return ALLOWED_HOSTS.includes(hostname) || hostname.endsWith(".local");
}

export function ringGradient(summary: Pick<Summary, "passed" | "failed" | "skipped" | "total">): string {
  const total = Math.max(1, summary.total);
  const stops: string[] = [];
  let at = 0;
  for (const [count, color] of [
    [summary.passed, "var(--pass)"],
    [summary.failed, "var(--fail)"],
    [summary.skipped, "var(--skip)"],
  ] as const) {
    if (!count) continue;
    const end = at + (count / total) * 360;
    stops.push(`${color} ${at.toFixed(1)}deg ${end.toFixed(1)}deg`);
    at = end;
  }
  stops.push(`var(--ring-track) ${at.toFixed(1)}deg 360deg`);
  return `conic-gradient(${stops.join(", ")})`;
}

export function ago(iso: string, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

type Vars = { [key: string]: string };

interface Saved {
  records: Records;
  vars: { [itemId: string]: Vars };
  offsets: { [key: string]: number };
  drafts: { [itemId: string]: string };
  setupDone: { [itemId: string]: boolean };
  current: number;
  folded?: boolean;
  detail?: boolean;
}

interface EvidenceEntry {
  text: string;
  groups: { [key: string]: string };
}

const escapeAttr = (value: string) => value.replace(/["\\]/g, "\\$&");

function entriesEqual(a: EvidenceEntry[], b: EvidenceEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].text !== b[i].text) return false;
    const aKeys = Object.keys(a[i].groups);
    const bKeys = Object.keys(b[i].groups);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (a[i].groups[key] !== b[i].groups[key]) return false;
    }
  }
  return true;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function safeNavUrl(
  raw: string,
  baseOrigin: string = typeof location !== "undefined" ? location.origin : "http://localhost",
): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
  const base = /^https?:\/\//i.test(baseOrigin) ? baseOrigin : "http://localhost";
  let parsed: URL;
  try {
    parsed = new URL(trimmed, base);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (trimmed.startsWith("/")) {
    if (parsed.origin !== new URL(base).origin) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  }
  return parsed.href;
}

export function fill(template: string, vars: Vars): string {
  return escapeHtml(template).replace(/\{\{(\w+)\}\}/g, (whole, key: string) => {
    const value = vars[key];
    if (value === undefined) return `<mark>${whole}</mark>`;
    const safe = escapeHtml(value);
    const navUrl = value.startsWith("/") ? safeNavUrl(value) : null;
    return navUrl
      ? `<a href="${escapeHtml(navUrl)}" data-nav>${safe}</a>`
      : `<code>${safe.replace(/\n/g, "<br>")}</code>`;
  });
}

const ICONS = {
  open: '<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.2 1.6"/></svg>',
  pass: '<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="6.5" fill="currentColor"/><path d="M4.2 7.2l1.9 1.9 3.7-3.9" fill="none" stroke="var(--on-status)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  fail: '<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="6.5" fill="currentColor"/><path d="M4.8 4.8l4.4 4.4M9.2 4.8l-4.4 4.4" stroke="var(--on-status)" stroke-width="1.6" stroke-linecap="round"/></svg>',
  skip: '<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4.5 7h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  back: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M8.5 3.5L5 7l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close:
    '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  external:
    '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M5.5 3H3v8h8V8.5M8 3h3v3M11 3L6.5 7.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  mark: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.75" y="1.75" width="12.5" height="12.5" rx="3.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5 8.2l2 2 4-4.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const VOTE_LABEL: { [vote in Vote | "open"]: string } = {
  pass: "Passed",
  fail: "Failed",
  skip: "Skipped",
  open: "Open",
};

const kbd = (keys: string, { hidden = false } = {}) =>
  `<kbd${hidden ? ' aria-hidden="true"' : ""}>${escapeHtml(keys)}</kbd>`;

export const PREFS_KEY = "verso:prefs";

export interface Prefs {
  singleKeyShortcuts: boolean;
}

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Prefs>;
      if (typeof parsed.singleKeyShortcuts === "boolean") {
        return { singleKeyShortcuts: parsed.singleKeyShortcuts };
      }
    }
  } catch {}
  return { singleKeyShortcuts: true };
}

export function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

function storageKey(manifest: Manifest) {
  return `verso:${manifest.id}`;
}

function load(manifest: Manifest): Saved {
  const defaults: Saved = { records: {}, vars: {}, offsets: {}, drafts: {}, setupDone: {}, current: 0 };
  try {
    const raw = localStorage.getItem(storageKey(manifest));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Saved>;
      return {
        ...defaults,
        ...parsed,
        records: parsed.records ?? {},
        vars: parsed.vars ?? {},
        offsets: parsed.offsets ?? {},
        drafts: parsed.drafts ?? {},
        setupDone: parsed.setupDone ?? {},
      };
    }
  } catch {}
  return defaults;
}

export class VersoOverlay extends HTMLElement {
  private manifest?: Manifest;
  private saved!: Saved;
  private prefs: Prefs = loadPrefs();
  private evidence: { [key: string]: EvidenceEntry[] } = {};
  private cursors: { [key: string]: number } = {};
  private evidenceGen = 0;
  private refreshingGen = -1;
  private busy = "";
  private output = "";
  private error = "";
  private noteError = "";
  private help = false;
  private popped = "";
  private renderedView = "";
  private renderedVarsKey = "";
  private opener: HTMLElement | null = null;
  private openingImperatively = false;
  private preHelpFocus: { element: HTMLElement; selector: string | null } | null = null;
  private poll?: ReturnType<typeof setInterval>;
  private wideQuery?: MediaQueryList;
  private coarseQuery?: MediaQueryList;
  private shellWide?: boolean;
  private connectGen = 0;
  private focusFrame = 0;
  private root = this.attachShadow({ mode: "open" });
  private readonly onKey = (event: KeyboardEvent) => this.handleKey(event);
  private readonly onWideChange = () => this.onViewportChange();
  private readonly onPointerChange = () => this.render();

  get server(): string {
    return this.getAttribute("server") ?? "";
  }

  async connectedCallback() {
    if (!hostAllowed(location.hostname)) {
      console.warn(`verso: refused to start on ${location.hostname}`);
      return;
    }
    const gen = ++this.connectGen;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`${uiCss}\n${overlayCss}`);
    this.root.adoptedStyleSheets = [sheet];
    const response = await fetch(`${this.server}/manifest.json`);
    if (gen !== this.connectGen) return;
    const manifest = (await response.json()) as Manifest;
    if (gen !== this.connectGen) return;
    if (new URL(manifest.app).origin !== location.origin) {
      console.warn(`verso: this checklist is for ${manifest.app}, not ${location.origin}`);
      return;
    }
    this.manifest = manifest;
    this.prefs = loadPrefs();
    this.saved = load(manifest);
    this.saved.current = Math.min(this.saved.current, manifest.items.length - 1);
    this.wideQuery = matchMedia("(min-width: 768px)");
    this.wideQuery.addEventListener?.("change", this.onWideChange);
    this.coarseQuery = matchMedia("(pointer: coarse)");
    this.coarseQuery.addEventListener?.("change", this.onPointerChange);
    this.render();
    this.root.addEventListener("click", (event) => this.onClick(event));
    this.root.addEventListener("input", (event) => {
      const target = event.target as HTMLElement;
      if (target.matches("textarea[data-note]")) {
        const textarea = target as HTMLTextAreaElement;
        this.setDraft(this.item.id, textarea.value);
        if (this.noteError && textarea.value.trim()) {
          this.clearNoteError(textarea);
        }
      }
    });
    document.addEventListener("keydown", this.onKey, true);
    this.poll = setInterval(() => this.refreshEvidence(), 2000);
    await this.refreshEvidence();
  }

  disconnectedCallback() {
    this.connectGen++;
    clearInterval(this.poll);
    if (this.focusFrame) {
      cancelAnimationFrame(this.focusFrame);
      this.focusFrame = 0;
    }
    document.removeEventListener("keydown", this.onKey, true);
    this.wideQuery?.removeEventListener?.("change", this.onWideChange);
    this.coarseQuery?.removeEventListener?.("change", this.onPointerChange);
  }

  private persist() {
    if (!this.manifest) return;
    try {
      localStorage.setItem(storageKey(this.manifest), JSON.stringify(this.saved));
    } catch {}
  }

  private setDraft(itemId: string, value: string) {
    if (value) this.saved.drafts[itemId] = value;
    else delete this.saved.drafts[itemId];
    this.persist();
  }

  private clearNoteError(textarea?: HTMLTextAreaElement | null) {
    this.noteError = "";
    this.root.querySelector("#verso-note-error")?.remove();
    const noteEl = textarea ?? this.root.querySelector<HTMLTextAreaElement>("textarea[data-note]");
    if (noteEl) {
      noteEl.removeAttribute("aria-invalid");
      noteEl.removeAttribute("aria-describedby");
    }
  }

  private get item(): Item {
    return (this.manifest as Manifest).items[this.saved.current] as Item;
  }

  private get drawer() {
    return this.root.querySelector("ui-drawer") as (HTMLElement & { open: boolean }) | null;
  }

  private get isOpen() {
    return Boolean(this.drawer?.open);
  }

  private get launcher() {
    return this.root.querySelector<HTMLElement>("[data-launcher]");
  }

  private schedulePanelFocus() {
    if (this.focusFrame) cancelAnimationFrame(this.focusFrame);
    this.focusFrame = requestAnimationFrame(() => {
      this.focusFrame = 0;
      if (this.isOpen) this.focusCurrentRow();
    });
  }

  private setOpen(open: boolean) {
    const drawer = this.drawer;
    if (!drawer) return;
    if (open) {
      const active = document.activeElement;
      this.opener =
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== document.documentElement &&
        active !== this
          ? active
          : null;
      this.openingImperatively = true;
      try {
        drawer.open = true;
      } finally {
        this.openingImperatively = false;
      }
      this.schedulePanelFocus();
    } else {
      this.launcher?.removeAttribute("data-open");
      drawer.open = false;
      queueMicrotask(() => this.restoreCloseFocus());
    }
    this.saved.folded = !open;
    this.persist();
  }

  private restoreCloseFocus() {
    if (!this.isConnected || this.isOpen) return;
    const target = this.opener;
    this.opener = null;
    if (target) {
      if (target.isConnected) target.focus({ preventScroll: true });
      if (document.activeElement === target) return;
      this.launcher?.focus({ preventScroll: true });
      return;
    }
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) {
      this.launcher?.focus({ preventScroll: true });
    }
  }

  private focusSelector(element: HTMLElement): string | null {
    const row = element.getAttribute("data-row");
    if (row !== null) return `[data-row="${escapeAttr(row)}"]`;
    const action = element.getAttribute("data-do");
    if (action !== null) return `[data-do="${escapeAttr(action)}"]`;
    if (element.hasAttribute("data-note")) return "textarea[data-note]";
    if (element.hasAttribute("data-detail")) return "[data-detail]";
    if (element.hasAttribute("data-setup-open")) return "[data-setup-open]";
    return null;
  }

  private setHelp(open: boolean, moveFocus: boolean) {
    if (open === this.help) return;
    if (open) {
      const active = this.root.activeElement;
      this.preHelpFocus =
        active instanceof HTMLElement && !active.matches('[data-do="help"]')
          ? { element: active, selector: this.focusSelector(active) }
          : null;
      this.help = true;
      this.render();
      if (moveFocus) {
        this.root.querySelector<HTMLElement>("[data-help]")?.focus({ preventScroll: true });
      }
      return;
    }
    const prior = this.preHelpFocus;
    this.preHelpFocus = null;
    this.help = false;
    this.render();
    if (!moveFocus) return;
    if (prior?.element.isConnected) {
      prior.element.focus({ preventScroll: true });
      if (this.root.activeElement === prior.element) return;
    }
    if (prior?.selector) {
      const match = this.root.querySelector<HTMLElement>(prior.selector);
      if (match) {
        match.focus({ preventScroll: true });
        if (this.root.activeElement === match) return;
      }
    }
    this.focusCurrentRow();
  }

  private focusCurrentRow() {
    const target = this.help
      ? "[data-help]"
      : this.saved.detail
        ? "[data-detail]"
        : `[data-row="${this.saved.current}"]`;
    this.root.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
  }

  private showDetail(detail: boolean) {
    this.saved.detail = detail;
    this.help = false;
    this.preHelpFocus = null;
    if (!detail) this.noteError = "";
    this.persist();
    this.render();
    this.focusCurrentRow();
  }

  private handleKey(event: KeyboardEvent) {
    const path = event.composedPath();
    const inOverlay = path.includes(this);
    const inNote = path.some((node) => node instanceof HTMLTextAreaElement && node.matches("[data-note]"));
    const onControl = path.some(
      (node) => node instanceof HTMLElement && node.matches("button:not([data-row]), a[href]"),
    );
    const inList = !this.saved.detail && !this.help;
    const action = keyAction(event, {
      open: this.isOpen,
      inOverlay,
      inNote,
      inList,
      onControl,
      inHelp: this.help,
      singleKeyShortcuts: this.prefs.singleKeyShortcuts,
    });
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    this.perform(action);
  }

  private perform(action: KeyAction) {
    const manifest = this.manifest as Manifest;
    const last = manifest.items.length - 1;
    switch (action.type) {
      case "toggle":
        return this.setOpen(!this.isOpen);
      case "close":
        if (this.help) return this.setHelp(false, true);
        if (this.saved.detail) return this.showDetail(false);
        return this.setOpen(false);
      case "next":
        return this.go(Math.min(last, this.saved.current + 1), true);
      case "prev":
        return this.go(Math.max(0, this.saved.current - 1), true);
      case "jump":
        if (action.index > last) return;
        return this.go(action.index, true, true);
      case "details":
        return this.showDetail(true);
      case "vote":
        return this.vote(action.vote);
      case "submitNote":
        return this.vote("fail");
      case "leaveNote":
        return this.focusCurrentRow();
      case "setup":
        return this.item.setup ? void this.runCommand(this.item.setup.id, "setup") : undefined;
      case "action": {
        const first = this.item.actions[0];
        return first ? void this.runCommand(first.id, "action") : undefined;
      }
      case "open": {
        const start = this.saved.vars[this.item.id]?.start || this.item.start;
        return start ? this.navigate(start) : undefined;
      }
      case "copy":
        return void this.results("copy");
      case "save":
        return void this.results("save");
      case "help":
        return this.setHelp(!this.help, true);
    }
  }

  private offsetKey(source: string) {
    return `${this.item.id}:${source}`;
  }

  private async markEvidence() {
    const gen = ++this.evidenceGen;
    this.cursors = {};
    const itemId = this.item.id;
    const sources = [...this.item.evidence];
    const results = await Promise.all(
      sources.map(async (source) => {
        const response = await fetch(`${this.server}/evidence/${source}`);
        if (gen !== this.evidenceGen) return null;
        const { offset } = (await response.json()) as { offset: number };
        return { source, offset };
      }),
    );
    if (gen !== this.evidenceGen) return;
    for (const result of results) {
      if (!result) continue;
      this.saved.offsets[`${itemId}:${result.source}`] = result.offset;
      this.cursors[result.source] = result.offset;
      this.evidence[result.source] = [];
    }
    this.persist();
  }

  private async refreshEvidence() {
    if (!this.manifest || this.item.evidence.length === 0) return;
    const gen = this.evidenceGen;
    if (this.refreshingGen === gen) return;
    this.refreshingGen = gen;
    let changed = false;
    try {
      const sources = [...this.item.evidence];
      if (sources.some((source) => this.saved.offsets[this.offsetKey(source)] === undefined)) {
        await this.markEvidence();
        return;
      }
      const requests = sources.map((source) => ({
        source,
        cursor: this.cursors[source] ?? this.saved.offsets[this.offsetKey(source)],
      }));
      const results = await Promise.all(
        requests.map(async ({ source, cursor }) => {
          const response = await fetch(`${this.server}/evidence/${source}?offset=${cursor}`);
          if (gen !== this.evidenceGen) return null;
          const {
            offset: nextOffset,
            entries,
            reset = false,
          } = (await response.json()) as {
            offset: number;
            entries: EvidenceEntry[];
            reset?: boolean;
          };
          return { source, cursor, nextOffset, entries, reset };
        }),
      );
      if (gen !== this.evidenceGen) return;
      for (const result of results) {
        if (!result) continue;
        const { source, cursor, nextOffset, entries, reset } = result;
        this.cursors[source] = nextOffset;
        const previous = this.evidence[source] ?? [];
        if (reset || nextOffset < cursor) {
          if (!entriesEqual(previous, entries)) {
            this.evidence[source] = entries;
            changed = true;
          }
        } else if (entries.length > 0) {
          this.evidence[source] = [...previous, ...entries];
          changed = true;
        }
      }
      if (changed && gen === this.evidenceGen) this.renderEvidence();
    } finally {
      if (this.refreshingGen === gen) this.refreshingGen = -1;
    }
  }

  private async runCommand(commandId: string, kind: "setup" | "action") {
    if (this.busy) return;
    this.busy = commandId;
    this.error = "";
    this.output = "";
    this.render();
    try {
      const response = await fetch(`${this.server}/run/${this.item.id}/${commandId}`, { method: "POST" });
      const result = (await response.json()) as {
        code: number;
        stdout: string;
        stderr: string;
        json?: { vars?: Vars; start?: string };
      };
      if (result.code !== 0) {
        this.error = `${commandId} failed:\n${(result.stderr || result.stdout).trim().split("\n").slice(-6).join("\n")}`;
      } else if (kind === "setup") {
        this.saved.setupDone[this.item.id] = true;
        this.saved.vars[this.item.id] = {
          ...(result.json?.vars ?? {}),
          ...(result.json?.start ? { start: result.json.start } : {}),
        };
        await this.markEvidence();
      } else {
        this.output = result.stdout.trim().split("\n").slice(-3).join("\n");
      }
    } catch (error) {
      this.error = (error as Error).message;
    }
    this.busy = "";
    this.persist();
    this.render();
  }

  private vote(vote: Vote) {
    const manifest = this.manifest as Manifest;
    const item = this.item;
    const textarea = this.root.querySelector<HTMLTextAreaElement>("textarea[data-note]");
    const note = textarea
      ? textarea.value
      : (this.saved.drafts[item.id] ?? currentVote(this.saved.records, item)?.note);
    try {
      this.saved.records = castVote(this.saved.records, item, vote, note, new Date());
      this.popped = item.id;
      delete this.saved.drafts[item.id];
      this.error = "";
      this.noteError = "";
      this.persist();
      if (this.saved.current < manifest.items.length - 1) this.go(this.saved.current + 1, true);
      else this.render();
    } catch (error) {
      if (!(error instanceof NoteRequired)) throw error;
      this.noteError = failNoteError(this.shortcutEnv);
      this.saved.detail = true;
      this.render();
      this.root.querySelector<HTMLTextAreaElement>("textarea[data-note]")?.focus({ preventScroll: true });
    }
  }

  private go(index: number, focus = false, detail?: boolean) {
    this.evidenceGen++;
    this.saved.current = index;
    if (detail !== undefined) {
      this.saved.detail = detail;
      this.help = false;
      this.preHelpFocus = null;
    }
    this.output = "";
    this.error = "";
    this.noteError = "";
    this.evidence = {};
    this.cursors = {};
    this.persist();
    this.render();
    if (focus) this.focusCurrentRow();
    void this.refreshEvidence();
  }

  private navigate(href: string) {
    const safe = safeNavUrl(href);
    if (!safe) return;
    const textarea = this.root.querySelector<HTMLTextAreaElement>("textarea[data-note]");
    if (textarea) {
      if (!this.saved.drafts) this.saved.drafts = {};
      if (textarea.value) this.saved.drafts[this.item.id] = textarea.value;
      else delete this.saved.drafts[this.item.id];
    }
    this.saved.folded = true;
    this.persist();
    location.assign(safe);
  }

  private async results(mode: "copy" | "save") {
    const markdown = toMarkdown(this.manifest as Manifest, this.saved.records);
    if (mode === "copy") {
      await navigator.clipboard.writeText(markdown);
      this.output = "Results copied as Markdown.";
    } else {
      const response = await fetch(`${this.server}/results`, { method: "POST", body: markdown });
      const { file } = (await response.json()) as { file: string };
      this.output = `Results saved to ${file}`;
    }
    this.render();
  }

  private onClick(event: Event) {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-do], a[data-nav]");
    if (!target) return;
    if (target.matches("a[data-nav]")) {
      event.preventDefault();
      this.navigate(target.getAttribute("href") ?? "/");
      return;
    }
    const [action, value = ""] = (target.dataset.do ?? "").split(":");
    if (action === "go") this.go(Number(value), true, true);
    if (action === "back") this.showDetail(false);
    if (action === "vote") this.vote(value as Vote);
    if (action === "setup") void this.runCommand(value, "setup");
    if (action === "action") void this.runCommand(value, "action");
    if (action === "mark") void this.markEvidence().then(() => this.renderEvidence());
    if (action === "copy") void this.results("copy");
    if (action === "save") void this.results("save");
    if (action === "help") this.setHelp(!this.help, true);
    if (action === "toggle-single-keys") {
      this.prefs = { ...this.prefs, singleKeyShortcuts: !this.prefs.singleKeyShortcuts };
      savePrefs(this.prefs);
      this.render();
      this.root.querySelector<HTMLElement>('[data-do="toggle-single-keys"]')?.focus({ preventScroll: true });
    }
  }

  private renderEvidence() {
    const panel = this.root.querySelector("[data-evidence]");
    if (panel) panel.innerHTML = this.evidenceHtml();
  }

  private evidenceHtml(): string {
    const manifest = this.manifest as Manifest;
    return this.item.evidence
      .map((source) => {
        const entries = this.evidence[source] ?? [];
        const label = manifest.evidence[source]?.label ?? source;
        const rows = entries.length
          ? entries
              .map((entry) => {
                const values = Object.values(entry.groups);
                return `<li>${escapeHtml(values.length ? values.join("  ") : entry.text)}</li>`;
              })
              .join("")
          : `<li class="waiting"><span class="pulse"></span>Waiting for the app</li>`;
        return `<div class="source"><div class="source-head"><span>${escapeHtml(label)}</span><span class="count${entries.length ? " has" : ""}">${entries.length}</span></div><ul>${rows}</ul></div>`;
      })
      .join("");
  }

  private get wide() {
    return (this.wideQuery ?? matchMedia("(min-width: 768px)")).matches;
  }

  private get coarse() {
    return (this.coarseQuery ?? matchMedia("(pointer: coarse)")).matches;
  }

  private get shortcutEnv(): ShortcutEnv {
    return { apple: isApplePlatform(), coarse: this.coarse };
  }

  private onViewportChange() {
    if (!this.manifest) return;
    const wide = this.wide;
    if (this.drawer && this.shellWide === wide) return;
    const noteEl = this.root.querySelector<HTMLTextAreaElement>("textarea[data-note]");
    const noteFocused = noteEl !== null && this.root.activeElement === noteEl;
    const selectionStart = noteFocused ? noteEl.selectionStart : null;
    const selectionEnd = noteFocused ? noteEl.selectionEnd : null;
    if (noteEl) this.setDraft(this.item.id, noteEl.value);
    if (this.drawer) this.saved.folded = !this.isOpen;
    this.shell();
    this.render();
    if (noteFocused) {
      const nextNote = this.root.querySelector<HTMLTextAreaElement>("textarea[data-note]");
      if (nextNote) {
        nextNote.focus({ preventScroll: true });
        if (selectionStart !== null && selectionEnd !== null) nextNote.setSelectionRange(selectionStart, selectionEnd);
      }
    }
  }

  private shell() {
    const wide = this.wide;
    this.shellWide = wide;
    this.renderedView = "";
    this.renderedVarsKey = "";
    const placement = wide
      ? 'side="right" modal="false" close-on-outside-press="false" driver="pointer"'
      : 'side="bottom" snap-points="0.55,0.94" modal-above="0.55"';
    this.drawer?.remove();
    this.root.innerHTML = "<div data-portal></div>";
    const template = document.createElement("template");
    template.innerHTML = `
      <ui-drawer ${placement} container="[data-portal]" ${this.saved.folded ? "" : "default-open"} dismissible="false">
        <ui-drawer-trigger><button class="launcher" data-launcher aria-keyshortcuts="Alt+V"></button></ui-drawer-trigger>
        <ui-drawer-content class="${wide ? "side" : "sheet"}" ${this.saved.folded ? "hidden" : ""} initial-focus="none">
          ${wide ? "" : '<ui-drawer-handle><button aria-label="Resize the checklist"></button></ui-drawer-handle>'}
          <div class="panel" data-panel>
            <header class="top">
              <span class="brand">${ICONS.mark}</span>
              <div class="heading">
                <ui-drawer-title class="title" data-title></ui-drawer-title>
                <ui-drawer-description class="sub" data-sub></ui-drawer-description>
              </div>
              <button class="icon" data-do="help" aria-label="Keyboard shortcuts" aria-pressed="false"><span class="icon-glyph" aria-hidden="true">?</span></button>
              <ui-drawer-close><button class="icon" aria-label="Close (Escape)">${ICONS.close}</button></ui-drawer-close>
            </header>
            <div class="segments" data-segments aria-hidden="true"></div>
            <div class="panel-body" data-panel-body></div>
          </div>
        </ui-drawer-content>
      </ui-drawer>`;
    this.root.append(template.content);
    const drawer = this.drawer as HTMLElement;
    drawer.addEventListener("openchange", (event) => {
      const open = (event as CustomEvent<{ value: boolean }>).detail.value;
      this.saved.folded = !open;
      this.persist();
      if (open) {
        if (!this.openingImperatively) {
          this.opener = null;
          this.schedulePanelFocus();
        }
      } else {
        this.launcher?.removeAttribute("data-open");
        queueMicrotask(() => this.restoreCloseFocus());
      }
    });
  }

  private singleKbd(keys: string): string {
    return this.prefs.singleKeyShortcuts ? ` ${kbd(keys, { hidden: true })}` : "";
  }

  private renderChrome(manifest: Manifest, summary: Summary, done: number, env: ShortcutEnv) {
    const launcher = this.launcher as HTMLElement;
    const toggleShortcut = formatShortcut("toggle", env);
    const allDone = done === summary.total;
    const blocked = summary.status === "fail";
    const blockedSkipText = summary.blockedSkips
      ? `${summary.blockedSkips} blocking ${summary.blockedSkips === 1 ? "skip" : "skips"}`
      : "";
    launcher.className = `launcher ${summary.status}${allDone ? " done" : ""}`;
    launcher.title = env.coarse ? "Verso checklist" : `Verso checklist (${toggleShortcut.text})`;
    launcher.innerHTML = `<span class="ring" style="background: ${ringGradient(summary)}"><span class="ring-core">${
      allDone ? (blocked ? ICONS.fail : ICONS.pass) : ICONS.mark
    }</span></span><span class="launcher-count">${done}<span>/${summary.total}</span><span class="sr"> checked</span></span><span class="launcher-label">Verso<span class="sr"> checklist</span>${
      env.coarse ? "" : ` ${toggleShortcut.keys.map((key) => kbd(key, { hidden: true })).join("")}`
    }</span>`;

    const title = this.root.querySelector<HTMLElement>("[data-title]");
    if (title && title.textContent !== manifest.title) title.textContent = manifest.title;

    const sub = this.root.querySelector<HTMLElement>("[data-sub]");
    if (sub) {
      sub.innerHTML = `<span class="dot ${summary.status}"></span>${done} of ${summary.total} checked${summary.failed ? ` · ${summary.failed} failed` : ""}${blockedSkipText ? ` · ${blockedSkipText}` : ""}`;
    }

    const helpButton = this.root.querySelector<HTMLElement>('button[data-do="help"]');
    if (helpButton) {
      helpButton.setAttribute("aria-label", env.coarse ? "Help" : "Keyboard shortcuts");
      helpButton.setAttribute("aria-pressed", String(this.help));
    }

    const segments = this.root.querySelector<HTMLElement>("[data-segments]");
    if (segments) {
      if (segments.children.length !== manifest.items.length) {
        segments.innerHTML = manifest.items.map(() => '<span class="seg"></span>').join("");
      }
      manifest.items.forEach((entry, index) => {
        const seg = segments.children[index];
        if (seg) {
          const vote = currentVote(this.saved.records, entry)?.vote ?? "open";
          const blockedSkip = vote === "skip" && skipBlocks(entry);
          seg.className = `seg ${vote}${blockedSkip ? " blocked" : ""}`;
        }
      });
    }
  }

  private renderHelpHtml(env: ShortcutEnv): string {
    const singleKeySetting = `<div class="help-setting">
        <div class="help-setting-text">
          <span id="verso-single-keys-label" class="help-setting-title">Single-key shortcuts</span>
          <span id="verso-single-keys-desc" class="help-setting-desc">Use single letters and numbers while focus is in the panel</span>
        </div>
        <button type="button" role="switch" class="switch" data-do="toggle-single-keys" aria-checked="${this.prefs.singleKeyShortcuts}" aria-labelledby="verso-single-keys-label" aria-describedby="verso-single-keys-desc"><span class="switch-thumb" aria-hidden="true"></span></button>
      </div>`;
    if (env.coarse) {
      return `<section class="help" data-help tabindex="0" aria-label="Touch guide">
          <h3>Reviewing on touch</h3>
          <ul>
            <li><span>Open a check</span><span class="hint">Tap any item</span></li>
            <li><span>Resize or close</span><span class="hint">Drag the handle or tap ×</span></li>
            <li><span>Fail a check</span><span class="hint">Write a note, then tap Fail</span></li>
            <li><span>Skip a check</span><span class="hint">Skipping money or auth blocks release</span></li>
            <li><span>Export results</span><span class="hint">Tap Copy or Save at the bottom</span></li>
          </ul>
          ${singleKeySetting}
          <p class="hint">Tap a check to inspect steps and evidence, then choose Pass, Fail, or Skip.</p>
        </section>`;
    }
    return `<section class="help" data-help tabindex="0" aria-label="Keyboard shortcuts">
      ${singleKeySetting}
      <h3>Keyboard</h3>
      <ul data-help-list></ul>
      <p class="hint" data-help-hint></p>
    </section>`;
  }

  private updateHelpView(env: ShortcutEnv) {
    const singleKeys = this.prefs.singleKeyShortcuts;
    const toggle = this.root.querySelector<HTMLButtonElement>('[data-do="toggle-single-keys"]');
    if (toggle) toggle.setAttribute("aria-checked", String(singleKeys));
    if (env.coarse) return;

    const toggleShortcut = formatShortcut("toggle", env);
    const enterShortcut = formatShortcut("enter", env);
    const submitShortcut = formatShortcut("submitNote", env);
    const allShortcuts = shortcutsFor(env);

    const list = this.root.querySelector<HTMLElement>("[data-help-list]");
    if (list) {
      const visibleShortcuts = singleKeys ? allShortcuts : allShortcuts.filter(([, , singleKey]) => !singleKey);
      const nextHtml = visibleShortcuts
        .map(
          ([keys, label]) =>
            `<li><span>${escapeHtml(label)}</span><span class="keys">${keys.map((key) => kbd(key)).join("")}</span></li>`,
        )
        .join("");
      if (list.innerHTML !== nextHtml) list.innerHTML = nextHtml;
    }

    const hint = this.root.querySelector<HTMLElement>("[data-help-hint]");
    if (hint) {
      const nextHint = singleKeys
        ? `Shortcuts work while focus is in the panel. <span class="keys">${toggleShortcut.keys.map((key) => kbd(key)).join("")}</span> works everywhere.`
        : `Single-key shortcuts are off. Arrow keys, ${kbd(enterShortcut.text)}, ${kbd("Esc")}, <span class="keys">${submitShortcut.keys.map((key) => kbd(key)).join("")}</span>, and <span class="keys">${toggleShortcut.keys.map((key) => kbd(key)).join("")}</span> still work.`;
      if (hint.innerHTML !== nextHint) hint.innerHTML = nextHint;
    }
  }

  private renderListHtml(manifest: Manifest, env: ShortcutEnv): string {
    const singleKeys = this.prefs.singleKeyShortcuts;
    const enterShortcut = formatShortcut("enter", env);
    const rows = manifest.items
      .map(
        (entry, index) => `<li>
          <button class="row open" data-do="go:${index}" data-row="${index}" tabindex="-1" aria-current="false">
            <span class="status open" data-row-status></span>
            <span class="row-text"><span class="row-title">${escapeHtml(entry.title)}</span><span class="row-note" data-row-note hidden></span></span>
            <span class="row-when" data-row-when hidden></span>
            ${entry.pr ? `<span class="row-meta" data-row-meta>#${entry.pr}</span>` : '<span class="row-meta" data-row-meta hidden></span>'}
            ${singleKeys && index < 9 ? kbd(String(index + 1), { hidden: true }) : ""}
            <span class="sr" data-row-vote>Open</span>
          </button>
        </li>`,
      )
      .join("");
    return `<div class="finished pass" data-finished hidden>
        <span class="status pass" data-finished-status></span>
        <span class="finished-text"><strong data-finished-title></strong><span data-finished-sub></span></span>
        <button class="btn primary" data-do="save">Save results${this.singleKbd("E")}</button>
      </div>
      <ul class="list" aria-label="Checks">${rows}</ul>
      <footer class="foot list-foot">
        <span class="foot-hint">${singleKeys ? `${kbd(enterShortcut.text)} or ${kbd("1")}–${kbd(String(Math.min(9, manifest.items.length)))} to open a check` : `${kbd(enterShortcut.text)} to open a check`}</span>
        <span class="foot-actions"><button class="link" data-do="copy">Copy${this.singleKbd("C")}</button><button class="link" data-do="save">Save${this.singleKbd("E")}</button></span>
      </footer>
      <p class="toast list-toast" data-toast role="status" hidden></p>`;
  }

  private updateListView(manifest: Manifest, summary: Summary, done: number) {
    const finished = this.root.querySelector<HTMLElement>("[data-finished]");
    if (finished) {
      const allDone = done === summary.total;
      const blocked = summary.status === "fail";
      finished.hidden = !allDone;
      if (allDone) {
        const tone = blocked ? "fail" : "pass";
        const blockedSkipText = summary.blockedSkips
          ? `${summary.blockedSkips} blocking ${summary.blockedSkips === 1 ? "skip" : "skips"}`
          : "";
        const blockReasons = [
          ...(summary.failed ? [`${summary.failed} failed`] : []),
          ...(blockedSkipText ? [blockedSkipText] : []),
        ];
        finished.className = `finished ${tone}`;
        const status = finished.querySelector<HTMLElement>("[data-finished-status]");
        if (status) {
          status.className = `status ${tone}`;
          status.innerHTML = blocked ? ICONS.fail : ICONS.pass;
        }
        const heading = finished.querySelector<HTMLElement>("[data-finished-title]");
        if (heading) heading.textContent = blocked ? `Release blocked: ${blockReasons.join(", ")}` : "Ready to release";
        const detail = finished.querySelector<HTMLElement>("[data-finished-sub]");
        if (detail) {
          detail.textContent = `${summary.passed} passed${summary.skipped ? ` · ${summary.skipped} skipped` : ""}${summary.failed ? ` · ${summary.failed} failed` : ""}`;
        }
      }
    }

    const now = new Date();
    manifest.items.forEach((entry, index) => {
      const button = this.root.querySelector<HTMLButtonElement>(`[data-row="${index}"]`);
      if (!button) return;
      const entryRecord = currentVote(this.saved.records, entry);
      const vote = entryRecord?.vote ?? "open";
      const blockedSkip = vote === "skip" && skipBlocks(entry);
      const selected = index === this.saved.current;
      button.className = `row ${vote}${blockedSkip ? " blocked" : ""}${selected ? " selected" : ""}${this.popped === entry.id ? " pop" : ""}`;
      button.tabIndex = selected ? 0 : -1;
      button.setAttribute("aria-current", selected ? "true" : "false");

      const status = button.querySelector<HTMLElement>("[data-row-status]");
      if (status) {
        const nextClass = `status ${vote}${blockedSkip ? " blocked" : ""}`;
        if (status.className !== nextClass || !status.innerHTML) {
          status.className = nextClass;
          status.innerHTML = ICONS[vote];
        }
      }

      const rowNote = button.querySelector<HTMLElement>("[data-row-note]");
      if (rowNote) {
        const text =
          vote === "fail" && entryRecord?.note
            ? entryRecord.note
            : blockedSkip
              ? entryRecord?.note
                ? `Skip blocks the release · ${entryRecord.note}`
                : "Skip blocks the release"
              : "";
        rowNote.textContent = text;
        rowNote.hidden = !text;
      }

      const when = button.querySelector<HTMLElement>("[data-row-when]");
      const meta = button.querySelector<HTMLElement>("[data-row-meta]");
      if (when && meta) {
        if (entryRecord) {
          when.textContent = ago(entryRecord.at, now);
          when.hidden = false;
          meta.textContent = "";
          meta.hidden = true;
        } else {
          when.textContent = "";
          when.hidden = true;
          meta.textContent = entry.pr ? `#${entry.pr}` : "";
          meta.hidden = !entry.pr;
        }
      }

      const voteEl = button.querySelector<HTMLElement>("[data-row-vote]");
      if (voteEl) voteEl.textContent = blockedSkip ? "Skipped — blocks release" : VOTE_LABEL[vote];
    });
    this.popped = "";

    const toast = this.root.querySelector<HTMLElement>("[data-toast]");
    if (toast) {
      toast.textContent = this.output;
      toast.hidden = !this.output;
    }
  }

  private renderDetailHtml(manifest: Manifest, item: Item, vars: Vars): string {
    const singleKeys = this.prefs.singleKeyShortcuts;
    const prUrl =
      manifest.repo && REPO_RE.test(manifest.repo) && Number.isInteger(item.pr)
        ? `https://github.com/${manifest.repo}/pull/${item.pr}`
        : "";
    const start = vars.start || item.start;
    const safeStart = start ? safeNavUrl(start) : null;
    const setupBlock = item.setup
      ? `<div class="start" data-setup>
          <div class="start-text">
            <span class="start-title" data-setup-title></span>
            <span class="start-sub" data-setup-sub></span>
          </div>
          <button class="btn primary" data-do="setup:${escapeHtml(item.setup.id)}" data-setup-btn></button>
        </div>`
      : safeStart
        ? `<div class="start ready"><div class="start-text"><span class="start-title">Start page</span><span class="start-sub">${escapeHtml(safeStart)}</span></div><a class="btn ghost" href="${escapeHtml(safeStart)}" data-nav>Open${this.singleKbd("O")}</a></div>`
        : "";

    const actions = item.actions
      .map(
        (action, index) =>
          `<button class="btn ghost" data-do="action:${escapeHtml(action.id)}" data-action-index="${index}"></button>`,
      )
      .join("");

    return `<section class="detail" data-detail tabindex="-1" aria-label="${escapeHtml(item.title)}">
        <div class="finished compact pass" data-finished-compact hidden>
          <span class="status pass" data-finished-status></span>
          <span class="finished-text"><strong data-finished-title></strong></span>
          <button class="btn primary" data-do="save">Save results${this.singleKbd("E")}</button>
        </div>
        <div class="meta">
          <button class="back" data-do="back" aria-keyshortcuts="Escape">${ICONS.back}${this.saved.current + 1} of ${manifest.items.length}<span class="sr"> Back to all checks</span></button>
          ${item.tags.map((tag) => `<span class="tag ${escapeHtml(tag)}">${escapeHtml(tag)}</span>`).join("")}
          ${prUrl ? `<a class="pr" href="${escapeHtml(prUrl)}" target="_blank" rel="noreferrer">PR #${item.pr} ${ICONS.external}</a>` : ""}
        </div>
        <h2 class="item-title">${escapeHtml(item.title)}</h2>
        <div data-verdict hidden></div>
        <code class="id">${escapeHtml(item.id)}</code>
        ${setupBlock}
        <h3 class="label">Steps</h3>
        <ol class="steps" data-steps></ol>
        <h3 class="label">Expected</h3>
        <div class="expect" data-expect></div>
        ${
          item.evidence.length
            ? `<div class="label-row"><h3 class="label">What happened</h3><button class="link" data-do="mark">Clear</button></div><div class="evidence" data-evidence>${this.evidenceHtml()}</div>`
            : ""
        }
        ${actions ? `<div class="actions">${actions}</div>` : ""}
      </section>
      <footer class="dock">
        <label class="note"><span class="sr">Note</span><textarea data-note rows="1"></textarea></label>
        <div class="votes" role="group" aria-label="Verdict">
          <button class="vote pass" data-do="vote:pass" aria-pressed="false">${ICONS.pass}Pass${this.singleKbd("P")}</button>
          <button class="vote fail" data-do="vote:fail" aria-pressed="false">${ICONS.fail}Fail${this.singleKbd("F")}</button>
          <button class="vote skip" data-do="vote:skip" aria-pressed="false" ${skipBlocks(item) ? 'title="A skip here blocks the release"' : ""}>${ICONS.skip}Skip${this.singleKbd("S")}</button>
        </div>
        <div class="foot">
          ${
            skipBlocks(item)
              ? `<span class="foot-warn">A skip here blocks the release</span>`
              : `<span class="foot-hint">${singleKeys ? `${kbd("J")}${kbd("K")} next check · ` : ""}${kbd("Esc")} list</span>`
          }
          <span class="foot-actions"><button class="link" data-do="copy">Copy${this.singleKbd("C")}</button><button class="link" data-do="save">Save${this.singleKbd("E")}</button></span>
        </div>
        <p class="toast" data-toast role="status" hidden></p>
      </footer>`;
  }

  private updateDetailView(item: Item, vars: Vars, summary: Summary, done: number) {
    const record = currentVote(this.saved.records, item);
    const note = this.saved.drafts?.[item.id] ?? record?.note ?? "";
    const start = vars.start || item.start;
    const safeStart = start ? safeNavUrl(start) : null;
    const templateVars = start ? { ...vars, start } : vars;
    const now = new Date();

    const finishedCompact = this.root.querySelector<HTMLElement>("[data-finished-compact]");
    if (finishedCompact) {
      const allDone = done === summary.total;
      const blocked = summary.status === "fail";
      finishedCompact.hidden = !allDone;
      if (allDone) {
        const tone = blocked ? "fail" : "pass";
        const blockedSkipText = summary.blockedSkips
          ? `${summary.blockedSkips} blocking ${summary.blockedSkips === 1 ? "skip" : "skips"}`
          : "";
        const blockReasons = [
          ...(summary.failed ? [`${summary.failed} failed`] : []),
          ...(blockedSkipText ? [blockedSkipText] : []),
        ];
        finishedCompact.className = `finished compact ${tone}`;
        const status = finishedCompact.querySelector<HTMLElement>("[data-finished-status]");
        if (status) {
          status.className = `status ${tone}`;
          status.innerHTML = blocked ? ICONS.fail : ICONS.pass;
        }
        const heading = finishedCompact.querySelector<HTMLElement>("[data-finished-title]");
        if (heading) heading.textContent = blocked ? `Release blocked: ${blockReasons.join(", ")}` : "Ready to release";
      }
    }

    const verdict = this.root.querySelector<HTMLElement>("[data-verdict]");
    if (verdict) {
      if (record) {
        const itemBlockedSkip = record.vote === "skip" && skipBlocks(item);
        verdict.hidden = false;
        verdict.innerHTML = `<div class="verdict ${record.vote}${itemBlockedSkip ? " blocked" : ""}"><span class="status ${record.vote}${itemBlockedSkip ? " blocked" : ""}">${ICONS[record.vote]}</span><span class="verdict-text"><span><strong>${VOTE_LABEL[record.vote]}</strong> · ${ago(record.at, now)}</span>${
          itemBlockedSkip ? `<span class="verdict-warn">This skip blocks the release.</span>` : ""
        }${record.note ? `<span class="verdict-note">${escapeHtml(record.note)}</span>` : ""}</span></div>`;
      } else {
        verdict.hidden = true;
        verdict.innerHTML = "";
      }
    }

    if (item.setup) {
      const setup = this.root.querySelector<HTMLElement>("[data-setup]");
      if (setup) {
        const setupReady = Boolean(this.saved.setupDone?.[item.id] || vars.start);
        const setupSub = (() => {
          if (!setupReady) return item.setup?.label ?? "";
          if (vars.start) return vars.start;
          const summaryVars = Object.entries(vars)
            .filter(([key, value]) => key !== "start" && value !== "")
            .map(([key, value]) => `${key}: ${value}`)
            .join(" · ");
          return summaryVars || "Ready";
        })();
        setup.className = `start ${setupReady ? "ready" : ""}`;
        const title = setup.querySelector<HTMLElement>("[data-setup-title]");
        if (title) title.textContent = setupReady ? "Start state ready" : "Needs a start state";
        const sub = setup.querySelector<HTMLElement>("[data-setup-sub]");
        if (sub) sub.textContent = setupSub;
        const setupBtn = setup.querySelector<HTMLButtonElement>("[data-setup-btn]");
        let openLink = setup.querySelector<HTMLAnchorElement>("[data-setup-open]");
        if (safeStart) {
          if (!openLink) {
            openLink = document.createElement("a");
            openLink.className = "btn ghost";
            openLink.setAttribute("data-nav", "");
            openLink.setAttribute("data-setup-open", "");
            openLink.innerHTML = `Open${this.singleKbd("O")}`;
            setup.insertBefore(openLink, setupBtn);
          }
          if (openLink.getAttribute("href") !== safeStart) openLink.setAttribute("href", safeStart);
        } else if (openLink) {
          openLink.remove();
        }
        if (setupBtn) {
          setupBtn.className = `btn ${setupReady ? "ghost" : "primary"}`;
          if (this.busy) setupBtn.setAttribute("aria-disabled", "true");
          else setupBtn.removeAttribute("aria-disabled");
          const nextHtml =
            this.busy === item.setup.id
              ? '<span class="spinner"></span>Creating'
              : setupReady
                ? `Recreate${this.singleKbd("R")}`
                : `Create${this.singleKbd("R")}`;
          if (setupBtn.innerHTML !== nextHtml) setupBtn.innerHTML = nextHtml;
        }
      }
    }

    const varsKey = JSON.stringify(templateVars);
    if (varsKey !== this.renderedVarsKey) {
      this.renderedVarsKey = varsKey;
      const steps = this.root.querySelector<HTMLElement>("[data-steps]");
      if (steps)
        steps.innerHTML = item.steps.map((step) => `<li><span>${fill(step, templateVars)}</span></li>`).join("");
      const expectEl = this.root.querySelector<HTMLElement>("[data-expect]");
      if (expectEl) expectEl.innerHTML = fill(item.expect, templateVars);
    }

    item.actions.forEach((action, index) => {
      const btn = this.root.querySelector<HTMLButtonElement>(`[data-action-index="${index}"]`);
      if (!btn) return;
      if (this.busy) btn.setAttribute("aria-disabled", "true");
      else btn.removeAttribute("aria-disabled");
      const nextHtml = `${this.busy === action.id ? '<span class="spinner"></span>Running' : escapeHtml(action.label)}${index === 0 ? this.singleKbd("A") : ""}`;
      if (btn.innerHTML !== nextHtml) btn.innerHTML = nextHtml;
    });

    const dock = this.root.querySelector<HTMLElement>("footer.dock");
    if (dock) {
      const noteLabel = dock.querySelector<HTMLElement>("label.note");
      let noteErrorEl = dock.querySelector<HTMLParagraphElement>("#verso-note-error");
      if (this.noteError) {
        if (!noteErrorEl) {
          noteErrorEl = document.createElement("p");
          noteErrorEl.id = "verso-note-error";
          noteErrorEl.className = "error";
          noteErrorEl.setAttribute("role", "alert");
          dock.insertBefore(noteErrorEl, noteLabel);
        }
        noteErrorEl.textContent = this.noteError;
      } else if (noteErrorEl) {
        noteErrorEl.remove();
        noteErrorEl = null;
      }

      let errorEl = dock.querySelector<HTMLParagraphElement>("[data-error]");
      if (this.error) {
        if (!errorEl) {
          errorEl = document.createElement("p");
          errorEl.className = "error";
          errorEl.setAttribute("data-error", "");
          errorEl.setAttribute("role", "alert");
          dock.insertBefore(errorEl, noteErrorEl ?? noteLabel);
        }
        errorEl.textContent = this.error;
      } else if (errorEl) {
        errorEl.remove();
      }
    }

    const toast = this.root.querySelector<HTMLElement>("[data-toast]");
    if (toast) {
      toast.textContent = this.output;
      toast.hidden = !this.output;
    }

    const textarea = this.root.querySelector<HTMLTextAreaElement>("textarea[data-note]");
    if (textarea) {
      textarea.placeholder = record?.vote === "fail" ? "" : "Note, needed to fail";
      if (this.noteError) {
        textarea.setAttribute("aria-invalid", "true");
        textarea.setAttribute("aria-describedby", "verso-note-error");
      } else {
        textarea.removeAttribute("aria-invalid");
        textarea.removeAttribute("aria-describedby");
      }
      if (this.root.activeElement !== textarea && textarea.value !== note) {
        textarea.value = note;
      }
    }

    for (const v of ["pass", "fail", "skip"] as const) {
      const btn = this.root.querySelector<HTMLButtonElement>(`[data-do="vote:${v}"]`);
      if (!btn) continue;
      const chosen = record?.vote === v;
      btn.className = `vote ${v}${chosen ? " chosen" : ""}`;
      btn.setAttribute("aria-pressed", String(chosen));
    }
  }

  private render() {
    const manifest = this.manifest;
    if (!manifest) return;
    if (!this.drawer) this.shell();
    const item = this.item;
    const summary = summarize(manifest, this.saved.records);
    const vars = this.saved.vars[item.id] ?? {};
    const done = summary.passed + summary.failed + summary.skipped;
    const env = this.shortcutEnv;

    this.renderChrome(manifest, summary, done, env);

    const viewKey = this.help
      ? `help:${env.coarse ? "coarse" : "fine"}`
      : this.saved.detail
        ? `detail:${item.id}`
        : "list";
    const body = this.root.querySelector<HTMLElement>("[data-panel-body]");
    if (!body) return;

    if (viewKey !== this.renderedView) {
      const prevView = this.renderedView;
      const activeInHelp =
        this.help && prevView.startsWith("help:") && this.root.activeElement instanceof HTMLElement
          ? this.root.activeElement.matches('[data-do="toggle-single-keys"]')
            ? '[data-do="toggle-single-keys"]'
            : this.root.activeElement.matches("[data-help]")
              ? "[data-help]"
              : null
          : null;
      this.renderedView = viewKey;
      this.renderedVarsKey = "";
      if (this.help) body.innerHTML = this.renderHelpHtml(env);
      else if (this.saved.detail) body.innerHTML = this.renderDetailHtml(manifest, item, vars);
      else body.innerHTML = this.renderListHtml(manifest, env);
      if (activeInHelp) body.querySelector<HTMLElement>(activeInHelp)?.focus({ preventScroll: true });
    }

    if (this.help) this.updateHelpView(env);
    else if (this.saved.detail) this.updateDetailView(item, vars, summary, done);
    else this.updateListView(manifest, summary, done);
  }
}

export function mount(server: string) {
  if (!hostAllowed(location.hostname)) return;
  if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);
  if (document.querySelector("verso-overlay")) return;
  const element = document.createElement("verso-overlay");
  element.setAttribute("server", server);
  document.body.append(element);
}
