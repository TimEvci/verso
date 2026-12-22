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

type FocusTarget =
  | { kind: "note"; start: number | null; end: number | null; direction: "forward" | "backward" | "none" | null }
  | { kind: "row"; index: string }
  | { kind: "detail" }
  | { kind: "help" }
  | { kind: "do"; value: string; occurrence: number }
  | { kind: "fallback" };

type ViewMode = "help" | "detail" | "list";

const SHEET_SNAP_MID = 0.55;
const SHEET_SNAP_FULL = 0.94;
const SHEET_DISMISS_THRESHOLD = 0.3;
const SHEET_SNAP_SPLIT = (SHEET_SNAP_MID + SHEET_SNAP_FULL) / 2;

type SheetSnap = typeof SHEET_SNAP_MID | typeof SHEET_SNAP_FULL;

interface SheetDrag {
  pointerId: number;
  startY: number;
  startHeight: number;
  currentHeight: number;
  moved: boolean;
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
  private poll?: ReturnType<typeof setInterval>;
  private wideQuery?: MediaQueryList;
  private coarseQuery?: MediaQueryList;
  private shellWide?: boolean;
  private open = false;
  private sheetSnap: SheetSnap = SHEET_SNAP_MID;
  private sheetDrag: SheetDrag | null = null;
  private suppressHandleClick = false;
  private connectGen = 0;
  private focusFrame = 0;
  private lastView?: { itemId: string; mode: ViewMode };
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
    sheet.replaceSync(overlayCss);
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
    this.sheetDrag = null;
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

  private get drawerContent() {
    return this.root.querySelector<HTMLElement>("[data-drawer-content]");
  }

  private get isOpen() {
    return this.open;
  }

  private schedulePanelFocus() {
    if (this.focusFrame) cancelAnimationFrame(this.focusFrame);
    this.focusFrame = requestAnimationFrame(() => {
      this.focusFrame = 0;
      if (this.isOpen) this.focusCurrentRow();
    });
  }

  private syncShellState() {
    const launcher = this.root.querySelector<HTMLElement>("[data-launcher]");
    const content = this.drawerContent;
    const backdrop = this.root.querySelector<HTMLElement>("[data-backdrop]");
    launcher?.toggleAttribute("data-open", this.open);
    launcher?.setAttribute("aria-expanded", String(this.open));
    content?.toggleAttribute("hidden", !this.open);
    if (!content) return;
    if (this.shellWide) {
      content.setAttribute("aria-modal", "false");
      backdrop?.setAttribute("hidden", "");
      return;
    }
    content.style.setProperty("--sheet-height", `${Math.round(this.sheetSnap * 100)}dvh`);
    content.dataset.snap = String(this.sheetSnap);
    const modal = this.open && this.sheetSnap > SHEET_SNAP_MID;
    content.setAttribute("aria-modal", String(modal));
    backdrop?.toggleAttribute("hidden", !modal);
  }

  private setSheetSnap(snap: SheetSnap) {
    this.sheetSnap = snap;
    this.syncShellState();
  }

  private toggleSheetSnap() {
    this.setSheetSnap(this.sheetSnap === SHEET_SNAP_MID ? SHEET_SNAP_FULL : SHEET_SNAP_MID);
  }

  private setOpen(open: boolean) {
    const content = this.drawerContent;
    if (!content) return;
    this.open = open;
    if (open && !this.shellWide) this.sheetSnap = SHEET_SNAP_MID;
    this.sheetDrag = null;
    content.removeAttribute("data-dragging");
    this.syncShellState();
    this.saved.folded = !open;
    this.persist();
    if (open) this.schedulePanelFocus();
  }

  private focusCurrentRow() {
    const target = this.help
      ? "[data-help]"
      : this.saved.detail
        ? "[data-detail]"
        : `[data-row="${this.saved.current}"]`;
    this.root.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
  }

  private captureFocus(panel: HTMLElement): FocusTarget | undefined {
    const active = this.root.activeElement;
    if (!active || !panel.contains(active)) return undefined;
    if (active instanceof HTMLTextAreaElement && active.matches("[data-note]")) {
      return {
        kind: "note",
        start: active.selectionStart,
        end: active.selectionEnd,
        direction: active.selectionDirection,
      };
    }
    const row = active.getAttribute("data-row");
    if (row !== null) return { kind: "row", index: row };
    if (active.hasAttribute("data-detail")) return { kind: "detail" };
    if (active.hasAttribute("data-help")) return { kind: "help" };
    const action = active.getAttribute("data-do");
    if (action !== null) {
      const matches = Array.from(panel.querySelectorAll(`[data-do="${escapeAttr(action)}"]`));
      return { kind: "do", value: action, occurrence: Math.max(0, matches.indexOf(active)) };
    }
    return { kind: "fallback" };
  }

  private restoreFocus(panel: HTMLElement, target: FocusTarget | undefined) {
    if (!target) return;
    if (target.kind === "note") {
      const note = panel.querySelector<HTMLTextAreaElement>("textarea[data-note]");
      if (note && !note.disabled) {
        note.focus({ preventScroll: true });
        if (target.start !== null && target.end !== null) {
          try {
            note.setSelectionRange(target.start, target.end, target.direction ?? undefined);
          } catch {}
        }
        return;
      }
      this.focusCurrentRow();
      return;
    }
    let match: HTMLElement | null = null;
    if (target.kind === "row") match = panel.querySelector<HTMLElement>(`[data-row="${escapeAttr(target.index)}"]`);
    else if (target.kind === "detail") match = panel.querySelector<HTMLElement>("[data-detail]");
    else if (target.kind === "help") match = panel.querySelector<HTMLElement>("[data-help]");
    else if (target.kind === "do") {
      const matches = panel.querySelectorAll<HTMLElement>(`[data-do="${escapeAttr(target.value)}"]`);
      match = matches[target.occurrence] ?? matches[0] ?? null;
    }
    const disabled = Boolean(match && "disabled" in match && (match as HTMLButtonElement).disabled);
    if (match && !disabled) {
      match.focus({ preventScroll: true });
      if (this.root.activeElement === match) return;
    }
    this.focusCurrentRow();
  }

  private showDetail(detail: boolean) {
    this.saved.detail = detail;
    this.help = false;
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
        if (this.help) {
          this.help = false;
          this.render();
          return this.focusCurrentRow();
        }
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
        this.help = !this.help;
        this.render();
        return this.focusCurrentRow();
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
    const target = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-do], [data-launcher], [data-handle-btn], a[data-nav]",
    );
    if (!target) return;
    if (target.matches("[data-launcher]")) {
      this.setOpen(true);
      return;
    }
    if (target.matches("[data-handle-btn]")) {
      if (this.suppressHandleClick) {
        this.suppressHandleClick = false;
        return;
      }
      this.toggleSheetSnap();
      return;
    }
    if (target.matches("a[data-nav]")) {
      event.preventDefault();
      this.navigate(target.getAttribute("href") ?? "/");
      return;
    }
    const [action, value = ""] = (target.dataset.do ?? "").split(":");
    if (action === "close") this.setOpen(false);
    if (action === "go") this.go(Number(value), true, true);
    if (action === "back") this.showDetail(false);
    if (action === "vote") this.vote(value as Vote);
    if (action === "setup") void this.runCommand(value, "setup");
    if (action === "action") void this.runCommand(value, "action");
    if (action === "mark") void this.markEvidence().then(() => this.renderEvidence());
    if (action === "copy") void this.results("copy");
    if (action === "save") void this.results("save");
    if (action === "help") this.perform({ type: "help" });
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
    if (this.drawerContent && this.shellWide === wide) return;
    const noteEl = this.root.querySelector<HTMLTextAreaElement>("textarea[data-note]");
    const noteFocused = noteEl !== null && this.root.activeElement === noteEl;
    const selectionStart = noteFocused ? noteEl.selectionStart : null;
    const selectionEnd = noteFocused ? noteEl.selectionEnd : null;
    if (noteEl) this.setDraft(this.item.id, noteEl.value);
    if (this.drawerContent) this.saved.folded = !this.isOpen;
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

  private bindMobileHandle() {
    const handle = this.root.querySelector<HTMLElement>("[data-handle]");
    const handleBtn = this.root.querySelector<HTMLButtonElement>("[data-handle-btn]");
    if (!handle || !handleBtn) return;

    const finishDrag = (event: PointerEvent) => {
      const drag = this.sheetDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      this.sheetDrag = null;
      try {
        handle.releasePointerCapture?.(event.pointerId);
      } catch {}
      this.drawerContent?.removeAttribute("data-dragging");
      if (!drag.moved) return;
      this.suppressHandleClick = true;
      queueMicrotask(() => {
        this.suppressHandleClick = false;
      });
      if (event.type === "pointercancel") {
        this.syncShellState();
        return;
      }
      const vh = window.innerHeight || 800;
      const ratio = drag.currentHeight / vh;
      if (ratio < SHEET_DISMISS_THRESHOLD) this.setOpen(false);
      else if (ratio >= SHEET_SNAP_SPLIT) this.setSheetSnap(SHEET_SNAP_FULL);
      else this.setSheetSnap(SHEET_SNAP_MID);
    };

    handle.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const content = this.drawerContent;
      if (!content || !this.open) return;
      const vh = window.innerHeight || 800;
      const measured = content.getBoundingClientRect().height;
      const startHeight = measured > 0 ? measured : vh * this.sheetSnap;
      this.sheetDrag = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeight,
        currentHeight: startHeight,
        moved: false,
      };
      try {
        handle.setPointerCapture?.(event.pointerId);
      } catch {}
    });

    handle.addEventListener("pointermove", (event) => {
      const drag = this.sheetDrag;
      const content = this.drawerContent;
      if (!drag || !content || event.pointerId !== drag.pointerId) return;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(dy) < 4) return;
      drag.moved = true;
      content.setAttribute("data-dragging", "");
      const vh = window.innerHeight || 800;
      const nextHeight = Math.max(0, Math.min(vh * SHEET_SNAP_FULL, drag.startHeight - dy));
      drag.currentHeight = nextHeight;
      content.style.setProperty("--sheet-height", `${nextHeight}px`);
      const modal = nextHeight / vh > SHEET_SNAP_MID;
      content.setAttribute("aria-modal", String(modal));
      this.root.querySelector<HTMLElement>("[data-backdrop]")?.toggleAttribute("hidden", !modal);
    });

    handle.addEventListener("pointerup", finishDrag);
    handle.addEventListener("pointercancel", finishDrag);

    handleBtn.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        this.toggleSheetSnap();
      }
    });
  }

  private shell() {
    const wide = this.wide;
    this.shellWide = wide;
    this.sheetDrag = null;
    this.open = !this.saved.folded;
    this.sheetSnap = SHEET_SNAP_MID;
    this.root.innerHTML = "";
    const template = document.createElement("template");
    template.innerHTML = `
      <button type="button" class="launcher" data-launcher aria-keyshortcuts="Alt+V"></button>
      ${wide ? "" : '<div class="backdrop" data-backdrop hidden></div>'}
      <div class="viewport" data-viewport data-side="${wide ? "right" : "bottom"}">
        <div
          class="drawer-content ${wide ? "side" : "sheet"}"
          data-drawer-content
          role="dialog"
          aria-modal="false"
          aria-labelledby="verso-title"
          aria-describedby="verso-description"
        >
          ${wide ? "" : '<div class="drawer-handle" data-handle><button type="button" data-handle-btn aria-label="Resize the checklist"></button></div>'}
          <div class="panel" data-panel>
            <header class="top">
              <span class="brand">${ICONS.mark}</span>
              <div class="heading">
                <h1 id="verso-title" class="title"></h1>
                <p id="verso-description" class="sub"></p>
              </div>
              <button type="button" class="icon" data-do="help" aria-label="Keyboard shortcuts" aria-pressed="false"><span class="icon-glyph" aria-hidden="true">?</span></button>
              <button type="button" class="icon" data-do="close" aria-label="Close (Escape)">${ICONS.close}</button>
            </header>
            <div class="segments" aria-hidden="true"></div>
            <div class="panel-body" data-panel-body></div>
          </div>
        </div>
      </div>`;
    this.root.append(template.content);
    this.syncShellState();
    if (!wide) this.bindMobileHandle();
  }

  private render() {
    const manifest = this.manifest;
    if (!manifest) return;
    if (!this.drawerContent) this.shell();
    const item = this.item;
    const summary = summarize(manifest, this.saved.records);
    const record = currentVote(this.saved.records, item);
    const vars = this.saved.vars[item.id] ?? {};
    const done = summary.passed + summary.failed + summary.skipped;
    const prUrl =
      manifest.repo && REPO_RE.test(manifest.repo) && Number.isInteger(item.pr)
        ? `https://github.com/${manifest.repo}/pull/${item.pr}`
        : "";
    const start = vars.start || item.start;
    const safeStart = start ? safeNavUrl(start) : null;
    const templateVars = start ? { ...vars, start } : vars;
    const note = this.saved.drafts?.[item.id] ?? record?.note ?? "";
    const panel = this.root.querySelector("[data-panel]") as HTMLElement;
    const body = panel.querySelector("[data-panel-body]") as HTMLElement;
    const mode: ViewMode = this.help ? "help" : this.saved.detail ? "detail" : "list";
    const sameView = this.lastView?.itemId === item.id && this.lastView?.mode === mode;
    const detailScroll =
      sameView && mode === "detail" ? (body.querySelector<HTMLElement>(".detail")?.scrollTop ?? 0) : 0;
    const listScroll = sameView && mode === "list" ? (body.querySelector<HTMLElement>(".list")?.scrollTop ?? 0) : 0;
    const focusTarget = this.captureFocus(body);
    const singleKeys = this.prefs.singleKeyShortcuts;
    const singleKbd = (keys: string) => (singleKeys ? ` ${kbd(keys, { hidden: true })}` : "");

    const env = this.shortcutEnv;
    const toggleShortcut = formatShortcut("toggle", env);
    const enterShortcut = formatShortcut("enter", env);

    const launcher = this.root.querySelector("[data-launcher]") as HTMLElement;
    const allDone = done === summary.total;
    const blocked = summary.status === "fail";
    launcher.className = `launcher ${summary.status}${allDone ? " done" : ""}`;
    launcher.title = env.coarse ? "Verso checklist" : `Verso checklist (${toggleShortcut.text})`;
    launcher.innerHTML = `<span class="ring" style="background: ${ringGradient(summary)}"><span class="ring-core">${
      allDone ? (blocked ? ICONS.fail : ICONS.pass) : ICONS.mark
    }</span></span><span class="launcher-count">${done}<span>/${summary.total}</span><span class="sr"> checked</span></span><span class="launcher-label">Verso<span class="sr"> checklist</span>${
      env.coarse ? "" : ` ${toggleShortcut.keys.map((key) => kbd(key, { hidden: true })).join("")}`
    }</span>`;

    const segments = manifest.items
      .map((entry) => {
        const vote = currentVote(this.saved.records, entry)?.vote ?? "open";
        const blockedSkip = vote === "skip" && skipBlocks(entry);
        return `<span class="seg ${vote}${blockedSkip ? " blocked" : ""}"></span>`;
      })
      .join("");

    const now = new Date();
    const rows = manifest.items
      .map((entry, index) => {
        const entryRecord = currentVote(this.saved.records, entry);
        const vote = entryRecord?.vote ?? "open";
        const blockedSkip = vote === "skip" && skipBlocks(entry);
        const selected = index === this.saved.current;
        const rowNoteText =
          vote === "fail" && entryRecord?.note
            ? entryRecord.note
            : blockedSkip
              ? entryRecord?.note
                ? `Skip blocks the release · ${entryRecord.note}`
                : "Skip blocks the release"
              : "";
        const rowNote = rowNoteText ? `<span class="row-note">${escapeHtml(rowNoteText)}</span>` : "";
        const voteLabel = blockedSkip ? "Skipped — blocks release" : VOTE_LABEL[vote];
        return `<li>
          <button class="row ${vote}${blockedSkip ? " blocked" : ""}${selected ? " selected" : ""}${this.popped === entry.id ? " pop" : ""}" data-do="go:${index}" data-row="${index}" tabindex="${selected ? 0 : -1}" aria-current="${selected ? "true" : "false"}">
            <span class="status ${vote}${blockedSkip ? " blocked" : ""}">${ICONS[vote]}</span>
            <span class="row-text"><span class="row-title">${escapeHtml(entry.title)}</span>${rowNote}</span>
            ${entryRecord ? `<span class="row-when">${ago(entryRecord.at, now)}</span>` : entry.pr ? `<span class="row-meta">#${entry.pr}</span>` : ""}
            ${singleKeys && index < 9 ? kbd(String(index + 1), { hidden: true }) : ""}
            <span class="sr">${voteLabel}</span>
          </button>
        </li>`;
      })
      .join("");
    this.popped = "";

    const itemBlockedSkip = record?.vote === "skip" && skipBlocks(item);
    const verdict = record
      ? `<div class="verdict ${record.vote}${itemBlockedSkip ? " blocked" : ""}"><span class="status ${record.vote}${itemBlockedSkip ? " blocked" : ""}">${ICONS[record.vote]}</span><span class="verdict-text"><span><strong>${VOTE_LABEL[record.vote]}</strong> · ${ago(record.at, now)}</span>${
          itemBlockedSkip ? `<span class="verdict-warn">This skip blocks the release.</span>` : ""
        }${record.note ? `<span class="verdict-note">${escapeHtml(record.note)}</span>` : ""}</span></div>`
      : "";

    const blockedSkipText = summary.blockedSkips
      ? `${summary.blockedSkips} blocking ${summary.blockedSkips === 1 ? "skip" : "skips"}`
      : "";
    const blockReasons = [
      ...(summary.failed ? [`${summary.failed} failed`] : []),
      ...(blockedSkipText ? [blockedSkipText] : []),
    ];
    const finished = allDone
      ? `<div class="finished ${blocked ? "fail" : "pass"}">
          <span class="status ${blocked ? "fail" : "pass"}">${blocked ? ICONS.fail : ICONS.pass}</span>
          <span class="finished-text"><strong>${blocked ? `Release blocked: ${blockReasons.join(", ")}` : "Ready to release"}</strong><span>${summary.passed} passed${summary.skipped ? ` · ${summary.skipped} skipped` : ""}${summary.failed ? ` · ${summary.failed} failed` : ""}</span></span>
          <button class="btn primary" data-do="save">Save results${singleKbd("E")}</button>
        </div>`
      : "";

    const finishedCompact = allDone
      ? `<div class="finished compact ${blocked ? "fail" : "pass"}">
          <span class="status ${blocked ? "fail" : "pass"}">${blocked ? ICONS.fail : ICONS.pass}</span>
          <span class="finished-text"><strong>${blocked ? `Release blocked: ${blockReasons.join(", ")}` : "Ready to release"}</strong></span>
          <button class="btn primary" data-do="save">Save results${singleKbd("E")}</button>
        </div>`
      : "";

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

    const setupBlock = item.setup
      ? `<div class="start ${setupReady ? "ready" : ""}">
          <div class="start-text">
            <span class="start-title">${setupReady ? "Start state ready" : "Needs a start state"}</span>
            <span class="start-sub">${escapeHtml(setupSub)}</span>
          </div>
          ${safeStart ? `<a class="btn ghost" href="${escapeHtml(safeStart)}" data-nav>Open${singleKbd("O")}</a>` : ""}
          <button class="btn ${setupReady ? "ghost" : "primary"}" data-do="setup:${escapeHtml(item.setup.id)}" ${this.busy ? "disabled" : ""}>
            ${this.busy === item.setup.id ? '<span class="spinner"></span>Creating' : setupReady ? `Recreate${singleKbd("R")}` : `Create${singleKbd("R")}`}
          </button>
        </div>`
      : safeStart
        ? `<div class="start ready"><div class="start-text"><span class="start-title">Start page</span><span class="start-sub">${escapeHtml(safeStart)}</span></div><a class="btn ghost" href="${escapeHtml(safeStart)}" data-nav>Open${singleKbd("O")}</a></div>`
        : "";

    const actions = item.actions
      .map(
        (action, index) =>
          `<button class="btn ghost" data-do="action:${escapeHtml(action.id)}" ${this.busy ? "disabled" : ""}>${this.busy === action.id ? '<span class="spinner"></span>Running' : escapeHtml(action.label)}${index === 0 ? singleKbd("A") : ""}</button>`,
      )
      .join("");

    const allShortcuts = shortcutsFor(env);
    const visibleShortcuts = singleKeys ? allShortcuts : allShortcuts.filter(([, , singleKey]) => !singleKey);
    const submitShortcut = formatShortcut("submitNote", env);
    const helpRows = visibleShortcuts
      .map(
        ([keys, label]) =>
          `<li><span>${escapeHtml(label)}</span><span class="keys">${keys.map((key) => kbd(key)).join("")}</span></li>`,
      )
      .join("");

    const helpHint = singleKeys
      ? `Shortcuts work while focus is in the panel. <span class="keys">${toggleShortcut.keys.map((key) => kbd(key)).join("")}</span> works everywhere.`
      : `Single-key shortcuts are off. Arrow keys, ${kbd(enterShortcut.text)}, ${kbd("Esc")}, <span class="keys">${submitShortcut.keys.map((key) => kbd(key)).join("")}</span>, and <span class="keys">${toggleShortcut.keys.map((key) => kbd(key)).join("")}</span> still work.`;

    const singleKeySetting = `<div class="help-setting">
        <div class="help-setting-text">
          <span id="verso-single-keys-label" class="help-setting-title">Single-key shortcuts</span>
          <span id="verso-single-keys-desc" class="help-setting-desc">Use single letters and numbers while focus is in the panel</span>
        </div>
        <button type="button" role="switch" class="switch" data-do="toggle-single-keys" aria-checked="${singleKeys}" aria-labelledby="verso-single-keys-label" aria-describedby="verso-single-keys-desc"><span class="switch-thumb" aria-hidden="true"></span></button>
      </div>`;

    const helpView = env.coarse
      ? `<section class="help" data-help tabindex="0" aria-label="Touch guide">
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
        </section>`
      : `<section class="help" data-help tabindex="0" aria-label="Keyboard shortcuts">
      ${singleKeySetting}
      <h3>Keyboard</h3>
      <ul>${helpRows}</ul>
      <p class="hint">${helpHint}</p>
    </section>`;

    const listView = `${finished}<ul class="list" aria-label="Checks">${rows}</ul>
      <footer class="foot list-foot">
        <span class="foot-hint">${singleKeys ? `${kbd(enterShortcut.text)} or ${kbd("1")}–${kbd(String(Math.min(9, manifest.items.length)))} to open a check` : `${kbd(enterShortcut.text)} to open a check`}</span>
        <span class="foot-actions"><button class="link" data-do="copy">Copy${singleKbd("C")}</button><button class="link" data-do="save">Save${singleKbd("E")}</button></span>
      </footer>
      ${this.output ? `<p class="toast list-toast" role="status">${escapeHtml(this.output)}</p>` : ""}`;

    const detailView = `<section class="detail" data-detail tabindex="-1" aria-label="${escapeHtml(item.title)}">
        ${finishedCompact}
        <div class="meta">
          <button class="back" data-do="back" aria-keyshortcuts="Escape">${ICONS.back}${this.saved.current + 1} of ${manifest.items.length}<span class="sr"> Back to all checks</span></button>
          ${item.tags.map((tag) => `<span class="tag ${escapeHtml(tag)}">${escapeHtml(tag)}</span>`).join("")}
          ${prUrl ? `<a class="pr" href="${escapeHtml(prUrl)}" target="_blank" rel="noreferrer">PR #${item.pr} ${ICONS.external}</a>` : ""}
        </div>
        <h2 class="item-title">${escapeHtml(item.title)}</h2>
        ${verdict}
        <code class="id">${escapeHtml(item.id)}</code>
        ${setupBlock}
        <h3 class="label">Steps</h3>
        <ol class="steps">${item.steps.map((step) => `<li><span>${fill(step, templateVars)}</span></li>`).join("")}</ol>
        <h3 class="label">Expected</h3>
        <div class="expect">${fill(item.expect, templateVars)}</div>
        ${
          item.evidence.length
            ? `<div class="label-row"><h3 class="label">What happened</h3><button class="link" data-do="mark">Clear</button></div><div class="evidence" data-evidence>${this.evidenceHtml()}</div>`
            : ""
        }
        ${actions ? `<div class="actions">${actions}</div>` : ""}
      </section>
      <footer class="dock">
        ${this.error ? `<p class="error" role="alert">${escapeHtml(this.error)}</p>` : ""}
        ${this.noteError ? `<p id="verso-note-error" class="error" role="alert">${escapeHtml(this.noteError)}</p>` : ""}
        <label class="note"><span class="sr">Note</span><textarea data-note rows="1" placeholder="${record?.vote === "fail" ? "" : "Note, needed to fail"}"${this.noteError ? ' aria-invalid="true" aria-describedby="verso-note-error"' : ""}>${escapeHtml(note)}</textarea></label>
        <div class="votes" role="group" aria-label="Verdict">
          <button class="vote pass${record?.vote === "pass" ? " chosen" : ""}" data-do="vote:pass" aria-pressed="${record?.vote === "pass"}">${ICONS.pass}Pass${singleKbd("P")}</button>
          <button class="vote fail${record?.vote === "fail" ? " chosen" : ""}" data-do="vote:fail" aria-pressed="${record?.vote === "fail"}">${ICONS.fail}Fail${singleKbd("F")}</button>
          <button class="vote skip${record?.vote === "skip" ? " chosen" : ""}" data-do="vote:skip" aria-pressed="${record?.vote === "skip"}" ${skipBlocks(item) ? 'title="A skip here blocks the release"' : ""}>${ICONS.skip}Skip${singleKbd("S")}</button>
        </div>
        <div class="foot">
          ${
            skipBlocks(item)
              ? `<span class="foot-warn">A skip here blocks the release</span>`
              : `<span class="foot-hint">${singleKeys ? `${kbd("J")}${kbd("K")} next check · ` : ""}${kbd("Esc")} list</span>`
          }
          <span class="foot-actions"><button class="link" data-do="copy">Copy${singleKbd("C")}</button><button class="link" data-do="save">Save${singleKbd("E")}</button></span>
        </div>
        ${this.output ? `<p class="toast" role="status">${escapeHtml(this.output)}</p>` : ""}
      </footer>`;

    const titleEl = panel.querySelector<HTMLElement>("#verso-title");
    if (titleEl && titleEl.textContent !== manifest.title) titleEl.textContent = manifest.title;
    const descEl = panel.querySelector<HTMLElement>("#verso-description");
    if (descEl) {
      descEl.innerHTML = `<span class="dot ${summary.status}"></span>${done} of ${summary.total} checked${summary.failed ? ` · ${summary.failed} failed` : ""}${blockedSkipText ? ` · ${blockedSkipText}` : ""}`;
    }
    const helpBtn = panel.querySelector<HTMLButtonElement>('header.top [data-do="help"]');
    if (helpBtn) {
      helpBtn.setAttribute("aria-label", env.coarse ? "Help" : "Keyboard shortcuts");
      helpBtn.setAttribute("aria-pressed", String(this.help));
    }
    const segmentsEl = panel.querySelector<HTMLElement>(".segments");
    if (segmentsEl) segmentsEl.innerHTML = segments;
    body.innerHTML = this.help ? helpView : this.saved.detail ? detailView : listView;
    if (sameView) {
      const detailEl = body.querySelector<HTMLElement>(".detail");
      if (detailEl) detailEl.scrollTop = detailScroll;
      const listEl = body.querySelector<HTMLElement>(".list");
      if (listEl) listEl.scrollTop = listScroll;
    }
    this.lastView = { itemId: item.id, mode };
    this.restoreFocus(body, focusTarget);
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
