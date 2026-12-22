// @vitest-environment happy-dom
// @vitest-environment-options { "url": "http://127.0.0.1:3000/" }
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Manifest, parseManifest } from "../src/manifest";
import {
  ago,
  fill,
  hostAllowed,
  loadPrefs,
  mount,
  PREFS_KEY,
  ringGradient,
  safeNavUrl,
  savePrefs,
  VersoOverlay,
} from "../src/overlay";
import { castVote, type Records } from "../src/results";
import { hash, raw } from "./fixtures";

if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);

interface MockMediaQuery {
  matches: boolean;
  media: string;
  listeners: Set<(event: MediaQueryListEvent) => void>;
  setMatches(next: boolean): void;
  addEventListener: (type: string, listener: (event: MediaQueryListEvent) => void) => void;
  removeEventListener: (type: string, listener: (event: MediaQueryListEvent) => void) => void;
}

function createMediaController(initial: { wide: boolean; coarse: boolean }) {
  const queries = new Map<string, MockMediaQuery>();
  const makeQuery = (media: string, matches: boolean): MockMediaQuery => {
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const mq: MockMediaQuery = {
      matches,
      media,
      listeners,
      setMatches(next: boolean) {
        if (mq.matches === next) return;
        mq.matches = next;
        for (const listener of [...listeners]) {
          listener({ matches: next, media } as MediaQueryListEvent);
        }
      },
      addEventListener(type, listener) {
        if (type === "change") listeners.add(listener);
      },
      removeEventListener(type, listener) {
        if (type === "change") listeners.delete(listener);
      },
    };
    return mq;
  };
  queries.set("(min-width: 768px)", makeQuery("(min-width: 768px)", initial.wide));
  queries.set("(pointer: coarse)", makeQuery("(pointer: coarse)", initial.coarse));

  const stub = vi.fn((query: string) => {
    if (!queries.has(query)) queries.set(query, makeQuery(query, false));
    return queries.get(query) as unknown as MediaQueryList;
  });
  vi.stubGlobal("matchMedia", stub);
  return {
    wide: queries.get("(min-width: 768px)") as MockMediaQuery,
    coarse: queries.get("(pointer: coarse)") as MockMediaQuery,
  };
}

async function mountResponsiveOverlay(options: { wide?: boolean; coarse?: boolean; platform?: string } = {}) {
  localStorage.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("http://127.0.0.1:3000/");
  const media = createMediaController({ wide: options.wide ?? true, coarse: options.coarse ?? false });
  if (options.platform !== undefined) {
    Object.defineProperty(navigator, "platform", { value: options.platform, configurable: true });
    Object.defineProperty(navigator, "userAgent", { value: options.platform, configurable: true });
  }
  const responsiveManifest = parseManifest(raw, hash);
  const fetchSpy = vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.endsWith("/manifest.json")) {
      return { json: async () => responsiveManifest } as Response;
    }
    return { json: async () => ({ offset: 0, entries: [] }) } as Response;
  });
  vi.stubGlobal("fetch", fetchSpy);
  const el = document.createElement("verso-overlay") as VersoOverlay;
  el.setAttribute("server", "http://127.0.0.1:4123");
  document.body.append(el);
  await vi.waitFor(() => {
    expect(el.shadowRoot?.querySelector("[data-panel]")?.innerHTML).toContain(responsiveManifest.title);
  });
  return { el, root: el.shadowRoot as ShadowRoot, media };
}

const MANIFEST: Manifest = {
  version: 1,
  id: "test-checklist",
  title: "Test Checklist",
  app: "http://localhost:3000",
  evidence: {},
  items: [
    {
      id: "first-check",
      title: "First check",
      steps: ["Open the page", "Check the result"],
      expect: "Everything works",
      tags: ["ui"],
      evidence: [],
      hash: "hash-1",
      setup: { id: "seed", label: "Create fixture", run: "" },
      actions: [{ id: "ping", label: "Run ping", run: "" }],
    },
    {
      id: "second-check",
      title: "Second check",
      steps: ["Inspect the second check"],
      expect: "Second check passes",
      tags: [],
      evidence: [],
      hash: "hash-2",
      actions: [],
    },
  ],
};

const A11Y_MANIFEST: Manifest = {
  version: 1,
  id: "test-a11y",
  title: "Release checks",
  app: "http://localhost:3000",
  repo: "TimEvci/verso",
  evidence: {},
  items: [
    {
      id: "checkout",
      title: "Checkout completes with a saved card",
      pr: 1,
      tags: ["money"],
      steps: ["Open cart"],
      expect: "Receipt shown",
      evidence: [],
      actions: [],
      hash: "h1",
    },
    {
      id: "login",
      title: "Magic link signs the user in",
      pr: 2,
      tags: ["auth"],
      steps: ["Request link"],
      expect: "Dashboard loads",
      evidence: [],
      actions: [],
      hash: "h2",
    },
    {
      id: "export",
      title: "Invoice history exports to CSV",
      tags: [],
      steps: ["Click export"],
      expect: "CSV downloads",
      evidence: [],
      actions: [],
      hash: "h3",
    },
  ],
};

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function collectText(node: Node, { includeSr }: { includeSr: boolean }): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as Element;
  if (el.getAttribute("aria-hidden") === "true") return "";
  if (!includeSr && el.classList.contains("sr")) return "";
  const parts: string[] = [];
  for (const child of el.childNodes) {
    const text = collectText(child, { includeSr });
    if (text) parts.push(text);
  }
  return parts.join(el.matches(".launcher, .row, .row-text") ? " " : "");
}

function accessibleName(el: Element): string {
  const ariaLabel = el.getAttribute("aria-label");
  if (ariaLabel) return normalize(ariaLabel);
  return normalize(collectText(el, { includeSr: true }));
}

function visibleText(el: Element): string {
  return normalize(collectText(el, { includeSr: false }));
}

async function mountA11yOverlay(saved?: object): Promise<{ root: ShadowRoot; panel: HTMLElement }> {
  localStorage.clear();
  if (saved) localStorage.setItem(`verso:${A11Y_MANIFEST.id}`, JSON.stringify(saved));
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(A11Y_MANIFEST.app);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify(A11Y_MANIFEST), { status: 200, headers: { "Content-Type": "application/json" } }),
    ),
  );
  mount("http://127.0.0.1:4173");
  const host = document.querySelector("verso-overlay") as VersoOverlay;
  await vi.waitFor(() => {
    expect(host.shadowRoot?.querySelector("[data-launcher]")).not.toBeNull();
    const panel =
      host.shadowRoot?.querySelector<HTMLElement>("[data-panel]") ??
      document.querySelector<HTMLElement>("[data-panel]");
    expect(panel?.querySelector("header.top")).not.toBeNull();
  });
  const root = host.shadowRoot as ShadowRoot;
  const panel = (root.querySelector<HTMLElement>("[data-panel]") ??
    document.querySelector<HTMLElement>("[data-panel]"))!;
  return { root, panel };
}
const manifestFixture = {
  version: 1,
  id: "app-v1",
  title: "App v1",
  repo: "Owner/app",
  app: "http://127.0.0.1:3000",
  evidence: { emails: { file: "app.log", match: 'Sending Email to: (?<to>[^"\\s]+)', label: "Emails" } },
  items: [
    {
      id: "invoices.recipients.send",
      title: "Extra recipients get the invoice",
      tags: ["money"],
      steps: ["Send invoice"],
      expect: "Two emails",
      evidence: ["emails"],
      actions: [],
    },
    {
      id: "campaigns.unarchive.reconcile",
      title: "Unarchive releases payouts",
      tags: [],
      steps: ["Unarchive"],
      expect: "Released",
      evidence: [],
      actions: [],
    },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function jsonResponse(payload: unknown): Response {
  return { ok: true, status: 200, json: async () => payload } as Response;
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function nextFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

function pressKey(target: EventTarget, key: string, extra: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    code: extra.code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key),
    bubbles: true,
    composed: true,
    cancelable: true,
    ...extra,
  });
  target.dispatchEvent(event);
  return event;
}

const now = new Date("2026-12-16T12:00:00Z");
const manifest = parseManifest({ ...raw, app: location.origin }, hash);
const [money, plain] = manifest.items as [(typeof manifest.items)[0], (typeof manifest.items)[0]];

const mounted: VersoOverlay[] = [];

async function mountOverlay(options: { records: Records; current?: number; detail?: boolean }) {
  localStorage.setItem(
    `verso:${manifest.id}`,
    JSON.stringify({
      records: options.records,
      vars: {},
      offsets: {},
      current: options.current ?? 0,
      detail: options.detail ?? false,
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      const target = String(url);
      if (target.endsWith("/manifest.json")) return { json: async () => manifest };
      return { json: async () => ({ offset: 0, entries: [] }) };
    }),
  );
  if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);
  const el = document.createElement("verso-overlay") as VersoOverlay;
  el.setAttribute("server", "http://127.0.0.1:4173");
  mounted.push(el);
  await el.connectedCallback();
  return el;
}

afterEach(() => {
  while (mounted.length) mounted.pop()?.disconnectedCallback();
  for (const el of document.querySelectorAll("verso-overlay")) el.remove();
  for (const el of document.querySelectorAll("[data-ui-portal]")) el.remove();
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the overlay", () => {
  afterEach(() => {
    document.querySelector("verso-overlay")?.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function mountHelpOverlay() {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("http://127.0.0.1:3000/");
    const proto = HTMLElement.prototype as HTMLElement & { showPopover?: () => void; hidePopover?: () => void };
    proto.showPopover ??= () => {};
    proto.hidePopover ??= () => {};
    const manifest = parseManifest({ ...raw, items: raw.items.map((item) => ({ ...item, evidence: [] })) }, hash);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(manifest), { headers: { "content-type": "application/json" } })),
    );
    mount("http://127.0.0.1:4870");
    const overlay = document.querySelector("verso-overlay") as VersoOverlay;
    await vi.waitFor(() => {
      expect(overlay.shadowRoot?.querySelector('button[data-do="help"]')).toBeTruthy();
    });
    const drawer = overlay.shadowRoot?.querySelector("ui-drawer") as (HTMLElement & { open: boolean }) | null;
    if (drawer) drawer.open = true;
    return overlay;
  }

  it.each(["127.0.0.1", "localhost", "macbook.local"])("starts on the local host %s", (host) => {
    expect(hostAllowed(host)).toBe(true);
  });

  it.each(["app.example.com", "staging.example.com", "pr-1---preview.a.run.app"])("refuses to start on %s", (host) => {
    expect(hostAllowed(host)).toBe(false);
  });

  it("fills step variables, links app paths, and escapes HTML", () => {
    expect(fill("Open {{url}} for {{name}} {{missing}}", { url: "/admin/x", name: "<b>" })).toBe(
      'Open <a href="/admin/x" data-nav>/admin/x</a> for <code>&#60;b&#62;</code> <mark>{{missing}}</mark>',
    );
  });

  it("does not turn protocol-relative or backslash paths into nav links in fill()", () => {
    expect(fill("Go to {{url}}", { url: "//evil.example/x" })).toBe("Go to <code>//evil.example/x</code>");
    expect(fill("Go to {{url}}", { url: "/\\evil.example/x" })).toBe("Go to <code>/\\evil.example/x</code>");
  });

  it("allows safe relative and http/https URLs in safeNavUrl", () => {
    expect(safeNavUrl("/orders/42?a=1#top", "http://127.0.0.1:3000")).toBe("/orders/42?a=1#top");
    expect(safeNavUrl("http://127.0.0.1:3000/orders/42", "http://127.0.0.1:3000")).toBe(
      "http://127.0.0.1:3000/orders/42",
    );
    expect(safeNavUrl("https://example.com/path", "http://127.0.0.1:3000")).toBe("https://example.com/path");
  });

  it.each([
    "javascript:alert(1)",
    "   JaVaScRiPt:alert(1) ",
    "java\tscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "//evil.example/phish",
    "   //evil.example/phish",
    "/\\evil.example/phish",
    "/\t/evil.example/phish",
    "",
    "   ",
  ])("rejects unsafe navigation URL %j", (url) => {
    expect(safeNavUrl(url, "http://127.0.0.1:3000")).toBeNull();
  });

  it("escapes attribute quotes and blocks unsafe URLs when rendering and navigating", () => {
    if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);
    const el = document.createElement("verso-overlay") as unknown as {
      manifest: Manifest;
      saved: Record<string, unknown> & { current: number };
      shadowRoot: ShadowRoot;
      render(): void;
      navigate(url: string): void;
    };
    const manifest: Manifest = {
      version: 1,
      id: "xss-test",
      title: "XSS test",
      repo: 'owner/app" onclick="alert(1)',
      app: "http://127.0.0.1:3000",
      evidence: {},
      items: [
        {
          id: "screen.case",
          title: "Check XSS",
          pr: 7,
          tags: [],
          start: "javascript:alert(1)",
          setup: { id: 'setup" onclick="alert(1)', label: "Setup", run: "" },
          steps: ["Step 1"],
          expect: "Safe",
          evidence: [],
          actions: [{ id: 'act" onmouseover="alert(1)', label: "Run", run: "" }],
          hash: "h1",
        },
        {
          id: "screen.start",
          title: "Unsafe item.start",
          tags: [],
          start: "   JaVaScRiPt:alert(2)",
          steps: ["Step 1"],
          expect: "Safe",
          evidence: [],
          actions: [],
          hash: "h2",
        },
      ],
    };
    el.manifest = manifest;
    el.saved = {
      records: {},
      vars: { "screen.case": { start: "   JaVaScRiPt:alert(1)" } },
      offsets: {},
      current: 0,
      detail: true,
    };
    el.render();

    const panel = el.shadowRoot.querySelector("[data-panel]") as HTMLElement;
    expect(panel.querySelector("a.pr")).toBeNull();
    expect(panel.querySelector("a[data-nav]")).toBeNull();
    const setupBtn = panel.querySelector('button[data-do^="setup:"]') as HTMLElement;
    expect(setupBtn.getAttribute("onclick")).toBeNull();
    expect(setupBtn.getAttribute("data-do")).toBe('setup:setup" onclick="alert(1)');
    const actionBtn = panel.querySelector('button[data-do^="action:"]') as HTMLElement;
    expect(actionBtn.getAttribute("onmouseover")).toBeNull();
    expect(actionBtn.getAttribute("data-do")).toBe('action:act" onmouseover="alert(1)');

    // Second item with no setup and unsafe item.start
    el.saved.current = 1;
    el.render();
    expect(panel.querySelector("a[data-nav]")).toBeNull();

    // navigate() refuses unsafe URLs and allows safe ones
    const assign = vi.spyOn(location, "assign").mockImplementation(() => {});
    el.navigate("javascript:alert(1)");
    el.navigate("   JaVaScRiPt:alert(1)");
    el.navigate("//evil.example/x");
    expect(assign).not.toHaveBeenCalled();

    el.navigate("/orders/42");
    expect(assign).toHaveBeenCalledWith("/orders/42");
    assign.mockRestore();
  });

  it("draws the launcher ring in vote order, with the open share as track", () => {
    expect(ringGradient({ passed: 3, failed: 1, skipped: 1, total: 6 })).toBe(
      "conic-gradient(var(--pass) 0.0deg 180.0deg, var(--fail) 180.0deg 240.0deg, var(--skip) 240.0deg 300.0deg, var(--ring-track) 300.0deg 360deg)",
    );
    expect(ringGradient({ passed: 0, failed: 0, skipped: 0, total: 0 })).toBe(
      "conic-gradient(var(--ring-track) 0.0deg 360deg)",
    );
  });

  it.each([
    [10, "just now"],
    [5 * 60, "5 min ago"],
    [3 * 3600, "3 h ago"],
  ])("says a vote %i seconds old is %s", (seconds, text) => {
    expect(ago(new Date(now.getTime() - seconds * 1000).toISOString(), now)).toBe(text);
  });

  it("renders the Help glyph without kbd and separates skip warnings from keyboard hints", async () => {
    const { root } = await mountResponsiveOverlay({ wide: false, coarse: true, platform: "iPhone" });
    const helpBtn = root.querySelector<HTMLButtonElement>('[data-do="help"]');
    expect(helpBtn).not.toBeNull();
    expect(helpBtn?.querySelector("kbd")).toBeNull();
    expect(helpBtn?.textContent?.trim()).toBe("?");

    // Open first check (tagged "money", so skip blocks release)
    root.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    const warning = root.querySelector(".foot .foot-warn");
    expect(warning?.textContent).toBe("A skip here blocks the release");
    expect(root.querySelector(".foot .foot-hint")).toBeNull();

    // Open second check (no blocking tag)
    root.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-do="go:1"]')?.click();
    expect(root.querySelector(".foot .foot-warn")).toBeNull();
    expect(root.querySelector(".foot .foot-hint")).not.toBeNull();
  });

  it("adapts launcher, Help view, and fail validation copy for macOS, Windows/Linux, and touch", async () => {
    // Windows/Linux
    const win = await mountResponsiveOverlay({ wide: true, coarse: false, platform: "Win32" });
    expect(win.root.querySelector<HTMLElement>("[data-launcher]")?.hasAttribute("aria-label")).toBe(false);
    expect(win.root.querySelector<HTMLElement>("[data-launcher]")?.title).toBe("Verso checklist (Alt+V)");
    expect(win.root.querySelector(".launcher-label")?.textContent).toBe("Verso checklist AltV");
    win.root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    expect(win.root.querySelector(".help")?.textContent).toContain("AltV");
    expect(win.root.querySelector(".help")?.textContent).toContain("CtrlEnter");
    // Toggling single-key shortcuts off filters platform-formatted shortcuts and updates hint copy
    win.root.querySelector<HTMLButtonElement>('[data-do="toggle-single-keys"]')?.click();
    const filteredHelp = win.root.querySelector(".help")?.textContent ?? "";
    expect(filteredHelp).toContain("AltV");
    expect(filteredHelp).toContain("CtrlEnter");
    expect(filteredHelp).toContain("Enter");
    expect(filteredHelp).not.toContain("Next check");
    win.root.querySelector<HTMLButtonElement>('[data-do="toggle-single-keys"]')?.click();
    win.root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    win.root.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    win.root.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')?.click();
    expect(win.root.querySelector(".error")?.textContent).toBe("Say what is wrong, then press Ctrl+Enter or Fail.");
    win.el.remove();

    // macOS
    const mac = await mountResponsiveOverlay({ wide: true, coarse: false, platform: "MacIntel" });
    expect(mac.root.querySelector<HTMLElement>("[data-launcher]")?.title).toBe("Verso checklist (⌥V)");
    mac.root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    expect(mac.root.querySelector(".help")?.textContent).toContain("⌥V");
    expect(mac.root.querySelector(".help")?.textContent).toContain("⌘↵");
    mac.root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    mac.root.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    mac.root.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')?.click();
    expect(mac.root.querySelector(".error")?.textContent).toBe("Say what is wrong, then press ⌘↵ or Fail.");
    mac.el.remove();

    // Touch (coarse pointer)
    const touch = await mountResponsiveOverlay({ wide: false, coarse: true, platform: "iPhone" });
    expect(touch.root.querySelector<HTMLElement>("[data-launcher]")?.hasAttribute("aria-label")).toBe(false);
    expect(touch.root.querySelector<HTMLElement>("[data-launcher]")?.title).toBe("Verso checklist");
    expect(touch.root.querySelector(".launcher-label")?.textContent).toBe("Verso checklist");
    touch.root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    const touchHelpEl = touch.root.querySelector<HTMLElement>("section.help[data-help]");
    expect(touchHelpEl).not.toBeNull();
    expect(touchHelpEl?.getAttribute("tabindex")).toBe("0");
    expect(touchHelpEl?.getAttribute("aria-label")).toBe("Touch guide");
    expect(touch.root.activeElement).toBe(touchHelpEl);
    const touchHelp = touchHelpEl?.textContent ?? "";
    expect(touchHelp).toContain("Reviewing on touch");
    expect(touchHelp).toContain("Single-key shortcuts");
    expect(touchHelp).not.toMatch(/[⌥⌘↵]/);

    // Single-key shortcuts switch is exposed in touch Help, persists, retains focus, and disables single-key shortcuts
    const touchSwitch = touch.root.querySelector<HTMLButtonElement>('[data-do="toggle-single-keys"]');
    expect(touchSwitch).not.toBeNull();
    expect(touchSwitch?.getAttribute("role")).toBe("switch");
    expect(touchSwitch?.getAttribute("aria-checked")).toBe("true");
    expect(touchSwitch?.getAttribute("aria-labelledby")).toBe("verso-single-keys-label");
    expect(touchSwitch?.getAttribute("aria-describedby")).toBe("verso-single-keys-desc");

    touchSwitch?.click();
    const toggledTouchSwitch = touch.root.querySelector<HTMLButtonElement>('[data-do="toggle-single-keys"]');
    expect(toggledTouchSwitch?.getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem(PREFS_KEY)).toBe(JSON.stringify({ singleKeyShortcuts: false }));
    expect(touch.root.activeElement).toBe(toggledTouchSwitch);

    // Dynamic pointer change preserves focus on the shared switch control
    touch.media.coarse.setMatches(false);
    expect(touch.root.activeElement).toBe(touch.root.querySelector('[data-do="toggle-single-keys"]'));
    touch.media.coarse.setMatches(true);
    expect(touch.root.activeElement).toBe(touch.root.querySelector('[data-do="toggle-single-keys"]'));

    // With single-key shortcuts off, ? is ignored while Escape still closes Help
    const ignoredQuestion = new KeyboardEvent("keydown", {
      key: "?",
      code: "Slash",
      shiftKey: true,
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    touch.root.querySelector("section.help[data-help]")?.dispatchEvent(ignoredQuestion);
    expect(ignoredQuestion.defaultPrevented).toBe(false);
    expect(touch.root.querySelector("section.help[data-help]")).not.toBeNull();

    const closeTouchHelp = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    touch.root.querySelector("section.help[data-help]")?.dispatchEvent(closeTouchHelp);
    expect(closeTouchHelp.defaultPrevented).toBe(true);
    expect(touch.root.querySelector("section.help[data-help]")).toBeNull();

    // In list view, single-key "1" is ignored while Enter still opens the selected check
    const ignoredDigit = new KeyboardEvent("keydown", {
      key: "1",
      code: "Digit1",
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    touch.root.querySelector('[data-row="0"]')?.dispatchEvent(ignoredDigit);
    expect(ignoredDigit.defaultPrevented).toBe(false);
    expect(touch.root.querySelector("[data-detail]")).toBeNull();

    const openDetailEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    touch.root.querySelector('[data-row="0"]')?.dispatchEvent(openDetailEnter);
    expect(openDetailEnter.defaultPrevented).toBe(true);
    expect(touch.root.querySelector("[data-detail]")).not.toBeNull();

    // In detail view, single-key "p" is ignored
    const ignoredPass = new KeyboardEvent("keydown", {
      key: "p",
      code: "KeyP",
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    touch.root.querySelector("[data-detail]")?.dispatchEvent(ignoredPass);
    expect(ignoredPass.defaultPrevented).toBe(false);
    expect(touch.root.querySelector(".verdict")).toBeNull();

    touch.root.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')?.click();
    expect(touch.root.querySelector(".error")?.textContent).toBe("Say what is wrong, then tap Fail.");
  });

  it("rebuilds the drawer shell across the 768px breakpoint while preserving state and cleans up listeners", async () => {
    const { el, root, media } = await mountResponsiveOverlay({ wide: true, coarse: false, platform: "Linux x86_64" });
    expect(root.querySelector("ui-drawer-content")?.classList.contains("side")).toBe(true);
    expect(root.querySelector("ui-drawer-handle")).toBeNull();

    // Select check 1, open detail, type unsaved note draft
    root.querySelector<HTMLButtonElement>('[data-do="go:1"]')?.click();
    const textarea = root.querySelector<HTMLTextAreaElement>("textarea[data-note]") as HTMLTextAreaElement;
    textarea.value = "Draft note before resize";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    // Resize below 768px -> switches to bottom sheet without losing detail, selection, or draft
    media.wide.setMatches(false);
    expect(root.querySelector("ui-drawer-content")?.classList.contains("sheet")).toBe(true);
    expect(root.querySelector("ui-drawer-handle")).not.toBeNull();
    expect(root.querySelector("ui-drawer")?.hasAttribute("default-open")).toBe(true);
    expect(root.querySelector(".item-title")?.textContent).toBe("Unarchive releases payouts");
    expect(root.querySelector<HTMLTextAreaElement>("textarea[data-note]")?.value).toBe("Draft note before resize");
    expect(JSON.parse(localStorage.getItem("verso:app-v1") ?? "{}").drafts["campaigns.unarchive.reconcile"]).toBe(
      "Draft note before resize",
    );

    // Open Help and resize back above 768px -> preserves Help view and draft
    root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    expect(root.querySelector(".help")).not.toBeNull();
    media.wide.setMatches(true);
    expect(root.querySelector("ui-drawer-content")?.classList.contains("side")).toBe(true);
    expect(root.querySelector(".help")).not.toBeNull();

    // Leave Help -> draft note is still preserved
    root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    const restoredTextarea = root.querySelector<HTMLTextAreaElement>("textarea[data-note]") as HTMLTextAreaElement;
    expect(restoredTextarea.value).toBe("Draft note before resize");

    // Unflushed edits persist to localStorage on resize, and emptying removes the draft key
    restoredTextarea.value = "Draft edited before resize";
    media.wide.setMatches(false);
    expect(root.querySelector<HTMLTextAreaElement>("textarea[data-note]")?.value).toBe("Draft edited before resize");
    expect(JSON.parse(localStorage.getItem("verso:app-v1") ?? "{}").drafts["campaigns.unarchive.reconcile"]).toBe(
      "Draft edited before resize",
    );

    const sheetTextarea = root.querySelector<HTMLTextAreaElement>("textarea[data-note]") as HTMLTextAreaElement;
    sheetTextarea.value = "";
    media.wide.setMatches(true);
    expect(root.querySelector<HTMLTextAreaElement>("textarea[data-note]")?.value).toBe("");
    const savedAfterClear = JSON.parse(localStorage.getItem("verso:app-v1") ?? "{}");
    expect(savedAfterClear.drafts["campaigns.unarchive.reconcile"]).toBeUndefined();
    expect("campaigns.unarchive.reconcile" in savedAfterClear.drafts).toBe(false);

    // Disconnecting unsubscribes both media-query listeners
    expect(media.wide.listeners.size).toBe(1);
    expect(media.coarse.listeners.size).toBe(1);
    el.remove();
    expect(media.wide.listeners.size).toBe(0);
    expect(media.coarse.listeners.size).toBe(0);
  });
  it("derives .launcher accessible name from visible text with .sr context and hidden keycaps", async () => {
    const { root } = await mountA11yOverlay();
    const launcher = root.querySelector<HTMLButtonElement>("[data-launcher]")!;

    expect(launcher.hasAttribute("aria-label")).toBe(false);
    expect(launcher.getAttribute("aria-keyshortcuts")).toBe("Alt+V");

    const kbds = [...launcher.querySelectorAll("kbd")];
    expect(kbds.length).toBe(2);
    for (const keycap of kbds) expect(keycap.getAttribute("aria-hidden")).toBe("true");

    const name = accessibleName(launcher);
    const visible = visibleText(launcher);
    expect(visible).toContain("Verso");
    expect(visible).toContain("0/3");
    for (const token of visible.split(" ")) expect(name).toContain(token);
    expect(name).toContain("checklist");
    expect(name).toContain("checked");
  });

  it("derives .row accessible names from visible text and includes vote status via .sr", async () => {
    const now = new Date().toISOString();
    const { panel } = await mountA11yOverlay({
      records: {
        checkout: { vote: "fail", note: "Card declined", at: now, hash: "h1" },
        login: { vote: "pass", at: now, hash: "h2" },
      },
      vars: {},
      offsets: {},
      current: 0,
    });

    const rows = [...panel.querySelectorAll<HTMLButtonElement>("button.row")];
    expect(rows).toHaveLength(3);

    for (const [index, row] of rows.entries()) {
      expect(row.hasAttribute("aria-label")).toBe(false);
      const keycap = row.querySelector("kbd");
      expect(keycap?.getAttribute("aria-hidden")).toBe("true");

      const name = accessibleName(row);
      const visible = visibleText(row);
      expect(name).toContain(visible);
      expect(name).toContain(A11Y_MANIFEST.items[index]!.title);
    }

    expect(accessibleName(rows[0]!)).toContain("Card declined");
    expect(accessibleName(rows[0]!)).toContain("Failed");
    expect(accessibleName(rows[1]!)).toContain("Passed");
    expect(accessibleName(rows[2]!)).toContain("Open");
  });

  it("derives .back accessible name from visible progress text with .sr label and Escape shortcut", async () => {
    const { panel } = await mountA11yOverlay({ records: {}, vars: {}, offsets: {}, current: 0, detail: true });
    const back = panel.querySelector<HTMLButtonElement>("button.back")!;

    expect(back.hasAttribute("aria-label")).toBe(false);
    expect(back.getAttribute("aria-keyshortcuts")).toBe("Escape");

    const name = accessibleName(back);
    const visible = visibleText(back);
    expect(visible).toBe("1 of 3");
    expect(name).toContain(visible);
    expect(name).toContain("Back to all checks");

    for (const keycap of panel.querySelectorAll(".vote kbd, .foot-actions kbd, .icon kbd")) {
      expect(keycap.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("keeps non-button shortcut <kbd> elements readable to assistive technology", async () => {
    const { panel } = await mountA11yOverlay();
    const footerHintKbds = [...panel.querySelectorAll(".list-foot > span:first-child kbd")];
    expect(footerHintKbds.length).toBeGreaterThan(0);
    for (const keycap of footerHintKbds) {
      expect(keycap.hasAttribute("aria-hidden")).toBe(false);
    }
  });

  it("persists single-key shortcut preference globally and degrades safely when storage fails", () => {
    expect(loadPrefs()).toEqual({ singleKeyShortcuts: true });

    savePrefs({ singleKeyShortcuts: false });
    expect(localStorage.getItem(PREFS_KEY)).toBe(JSON.stringify({ singleKeyShortcuts: false }));
    expect(loadPrefs()).toEqual({ singleKeyShortcuts: false });

    localStorage.setItem(PREFS_KEY, "{not-valid-json");
    expect(loadPrefs()).toEqual({ singleKeyShortcuts: true });

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    expect(loadPrefs()).toEqual({ singleKeyShortcuts: true });
    expect(() => savePrefs({ singleKeyShortcuts: false })).not.toThrow();
  });

  it("renders help as a focusable region, manages focus transitions, and does not block arrow keys", async () => {
    const overlay = await mountHelpOverlay();
    const root = overlay.shadowRoot as ShadowRoot;

    const helpButton = root.querySelector<HTMLButtonElement>('button[data-do="help"]')!;
    helpButton.click();

    const help = root.querySelector<HTMLElement>("section.help[data-help]");
    expect(help).toBeTruthy();
    expect(help?.getAttribute("tabindex")).toBe("0");
    expect(help?.getAttribute("aria-label")).toBe("Keyboard shortcuts");
    expect(root.activeElement).toBe(help);

    const arrowDown = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      code: "ArrowDown",
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    help!.dispatchEvent(arrowDown);
    expect(arrowDown.defaultPrevented).toBe(false);

    // Background re-render keeps focus on the help region.
    (overlay as unknown as { render(): void }).render();
    expect(root.activeElement).toBe(root.querySelector("section.help[data-help]"));

    // Escape closes help and restores focus to the current row.
    const escapeEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    root.querySelector("section.help[data-help]")!.dispatchEvent(escapeEvent);
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(root.querySelector("section.help")).toBeNull();
    expect(root.activeElement).toBe(root.querySelector('[data-row="0"]'));

    // ? toggles help open and closed, restoring focus on close.
    const openHelp = new KeyboardEvent("keydown", {
      key: "?",
      code: "Slash",
      shiftKey: true,
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    root.querySelector('[data-row="0"]')!.dispatchEvent(openHelp);
    expect(openHelp.defaultPrevented).toBe(true);
    expect(root.activeElement).toBe(root.querySelector("section.help[data-help]"));

    const closeHelp = new KeyboardEvent("keydown", {
      key: "?",
      code: "Slash",
      shiftKey: true,
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    root.querySelector("section.help[data-help]")!.dispatchEvent(closeHelp);
    expect(closeHelp.defaultPrevented).toBe(true);
    expect(root.querySelector("section.help")).toBeNull();
    expect(root.activeElement).toBe(root.querySelector('[data-row="0"]'));

    // Opening help from detail view and closing via Escape restores focus to [data-detail].
    root.querySelector<HTMLButtonElement>('[data-row="0"]')!.click();
    expect(root.activeElement).toBe(root.querySelector("[data-detail]"));
    root.querySelector("[data-detail]")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "?",
        code: "Slash",
        shiftKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
    expect(root.activeElement).toBe(root.querySelector("section.help[data-help]"));
    root.querySelector("section.help[data-help]")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
    expect(root.activeElement).toBe(root.querySelector("[data-detail]"));
  });

  it("renders blocked fail status across banner, launcher, header, segments, and rows when a money item is skipped", async () => {
    let records = castVote({}, money, "skip", undefined, now);
    records = castVote(records, plain, "pass", undefined, now);
    const el = await mountOverlay({ records });
    const root = el.shadowRoot as ShadowRoot;

    const finished = root.querySelector(".finished");
    expect(finished?.className).toBe("finished fail");
    expect(finished?.querySelector(".status.fail path")?.getAttribute("d")).toBe("M4.8 4.8l4.4 4.4M9.2 4.8l-4.4 4.4");
    expect(finished?.querySelector("strong")?.textContent).toBe("Release blocked: 1 blocking skip");

    const launcher = root.querySelector("[data-launcher]");
    expect(launcher?.className).toBe("launcher fail done");
    expect(launcher?.querySelector(".ring-core path")?.getAttribute("d")).toBe("M4.8 4.8l4.4 4.4M9.2 4.8l-4.4 4.4");

    const sub = root.querySelector(".sub");
    expect(sub?.querySelector(".dot.fail")).not.toBeNull();
    expect(sub?.textContent).toContain("2 of 2 checked · 1 blocking skip");

    const segments = root.querySelectorAll(".seg");
    expect(segments[0]?.className).toBe("seg skip blocked");
    expect(segments[1]?.className).toBe("seg pass");

    const blockedRow = root.querySelector('[data-row="0"]');
    expect(blockedRow?.classList.contains("skip")).toBe(true);
    expect(blockedRow?.classList.contains("blocked")).toBe(true);
    expect(blockedRow?.querySelector(".status.skip.blocked")).not.toBeNull();
    expect(blockedRow?.querySelector(".row-note")?.textContent).toBe("Skip blocks the release");
  });

  it("renders blocking skip verdict banner and dedicated warning span in detail view", async () => {
    const records = castVote({}, money, "skip", undefined, now);
    const el = await mountOverlay({ records, current: 0, detail: true });
    const root = el.shadowRoot as ShadowRoot;

    const verdict = root.querySelector(".verdict");
    expect(verdict?.className).toBe("verdict skip blocked");
    expect(verdict?.querySelector(".status.skip.blocked")).not.toBeNull();
    expect(verdict?.textContent).toContain("This skip blocks the release.");

    const warn = root.querySelector(".dock .foot .foot-warn");
    expect(warn?.textContent).toBe("A skip here blocks the release");
    expect(root.querySelector(".dock .foot .foot-hint")).toBeNull();
  });

  it("renders keyboard hint span in detail footer for non-blocking items", async () => {
    const records = castVote({}, plain, "skip", undefined, now);
    const el = await mountOverlay({ records, current: 1, detail: true });
    const root = el.shadowRoot as ShadowRoot;

    expect(root.querySelector(".verdict")?.className).toBe("verdict skip");
    expect(root.querySelector(".dock .foot .foot-warn")).toBeNull();
    expect(root.querySelector(".dock .foot .foot-hint")).not.toBeNull();
  });

  it("shows both failed and blocking skip counts in banner and header when both occur", async () => {
    let records = castVote({}, money, "skip", undefined, now);
    records = castVote(records, plain, "fail", "payout missing", now);
    const el = await mountOverlay({ records });
    const root = el.shadowRoot as ShadowRoot;

    expect(root.querySelector(".finished strong")?.textContent).toBe("Release blocked: 1 failed, 1 blocking skip");
    expect(root.querySelector(".sub")?.textContent).toContain("2 of 2 checked · 1 failed · 1 blocking skip");
  });

  it("renders green Ready to release banner and pass icon when all checks pass or only plain items are skipped", async () => {
    let records = castVote({}, money, "pass", undefined, now);
    records = castVote(records, plain, "skip", undefined, now);
    const el = await mountOverlay({ records });
    const root = el.shadowRoot as ShadowRoot;

    const finished = root.querySelector(".finished");
    expect(finished?.className).toBe("finished pass");
    expect(finished?.querySelector("strong")?.textContent).toBe("Ready to release");

    const launcher = root.querySelector("[data-launcher]");
    expect(launcher?.className).toBe("launcher pass done");
    expect(launcher?.querySelector(".ring-core path")?.getAttribute("d")).toBe("M4.2 7.2l1.9 1.9 3.7-3.9");
  });
});

describe("VersoOverlay focus, scroll, and shortcuts", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;
  let clipboardWrite: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    HTMLElement.prototype.showPopover = () => {};
    HTMLElement.prototype.hidePopover = () => {};
    Element.prototype.getAnimations = () => [];
    Element.prototype.scrollIntoView = () => {};
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL("http://localhost:3000/");
    localStorage.clear();
    document.body.innerHTML = "";
    clipboardWrite = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: clipboardWrite },
      configurable: true,
    });
    fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) return jsonResponse(MANIFEST);
      if (url.includes("/run/first-check/seed")) {
        return jsonResponse({
          code: 0,
          stdout: "seeded",
          stderr: "",
          json: { vars: { brand: "Acme" }, start: "/acme" },
        });
      }
      if (url.includes("/run/first-check/ping")) {
        return jsonResponse({ code: 0, stdout: "pong", stderr: "" });
      }
      if (url.endsWith("/results")) {
        return jsonResponse({ file: "verso-results.md" });
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;
  });

  afterEach(() => {
    document.body.innerHTML = "";
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function mountOverlay(saved?: Record<string, unknown>): Promise<{ overlay: VersoOverlay; root: ShadowRoot }> {
    if (saved) {
      localStorage.setItem(`verso:${MANIFEST.id}`, JSON.stringify(saved));
    }
    mount("http://127.0.0.1:4321");
    await flushMicrotasks();
    const overlay = document.querySelector("verso-overlay") as VersoOverlay;
    expect(overlay).toBeTruthy();
    const root = overlay.shadowRoot as ShadowRoot;
    expect(root.querySelector("[data-panel]")).toBeTruthy();
    return { overlay, root };
  }

  it("focuses the panel when opened via launcher click so shortcuts work immediately", async () => {
    const { root } = await mountOverlay({ folded: true, current: 0 });
    const drawer = root.querySelector("ui-drawer") as HTMLElement & { open: boolean };
    const launcher = root.querySelector<HTMLButtonElement>("[data-launcher]")!;

    launcher.focus();
    launcher.click();
    expect(drawer.open).toBe(true);
    await nextFrame();

    expect(root.activeElement?.getAttribute("data-row")).toBe("0");

    pressKey(root.activeElement!, "j");
    expect(root.activeElement?.getAttribute("data-row")).toBe("1");

    pressKey(root.activeElement!, "Enter", { code: "Enter" });
    expect(root.querySelector("[data-detail]")).toBeTruthy();
    expect(root.activeElement?.hasAttribute("data-detail")).toBe(true);
  });

  it("opens and focuses the panel via Alt+V without stealing host page typing while unfocused", async () => {
    const { root } = await mountOverlay({ folded: true, current: 0 });
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();

    // Open via Alt+V from host input
    pressKey(input, "√", { code: "KeyV", altKey: true });
    await nextFrame();
    expect(root.activeElement?.getAttribute("data-row")).toBe("0");

    // Moving focus back to host input preserves host typing
    input.focus();
    const hostKey = pressKey(input, "p");
    expect(hostKey.defaultPrevented).toBe(false);
  });

  it("keeps focus inside the panel after clicking Help, Copy, Save, setup, action, and last-item vote", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: true });
    const panel = root.querySelector<HTMLElement>("[data-panel]")!;

    // Help toggle on keeps focus inside panel
    const helpBtn = panel.querySelector<HTMLButtonElement>('[data-do="help"]')!;
    helpBtn.focus();
    helpBtn.click();
    expect(panel.querySelector("[data-help]")).toBeTruthy();
    expect(panel.contains(root.activeElement)).toBe(true);

    // Help toggle off via ? button restores focus to detail section
    panel.querySelector<HTMLButtonElement>('[data-do="help"]')!.click();
    expect(root.activeElement?.hasAttribute("data-detail")).toBe(true);

    // Setup (Create -> Recreate) keeps focus inside panel even while busy/disabled
    let resolveRun!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveRun = resolve;
        }),
    );
    const setupBtn = panel.querySelector<HTMLButtonElement>('[data-do="setup:seed"]')!;
    setupBtn.focus();
    setupBtn.click();
    expect(panel.contains(root.activeElement)).toBe(true);
    resolveRun(jsonResponse({ code: 0, stdout: "ok", stderr: "", json: { vars: { brand: "Acme" }, start: "/acme" } }));
    await flushMicrotasks();
    expect(panel.contains(root.activeElement)).toBe(true);

    // Action button keeps focus inside panel
    const actionBtn = panel.querySelector<HTMLButtonElement>('[data-do="action:ping"]')!;
    actionBtn.focus();
    actionBtn.click();
    await flushMicrotasks();
    expect(panel.contains(root.activeElement)).toBe(true);

    // Copy button keeps focus on Copy
    const copyBtn = panel.querySelector<HTMLButtonElement>('[data-do="copy"]')!;
    copyBtn.focus();
    copyBtn.click();
    await flushMicrotasks();
    expect(root.activeElement?.getAttribute("data-do")).toBe("copy");

    // Save button keeps focus on Save
    const saveBtn = panel.querySelector<HTMLButtonElement>('[data-do="save"]')!;
    saveBtn.focus();
    saveBtn.click();
    await flushMicrotasks();
    expect(root.activeElement?.getAttribute("data-do")).toBe("save");

    // Move to last item and vote Pass: focus stays inside panel
    pressKey(root.activeElement!, "j");
    const passBtn = panel.querySelector<HTMLButtonElement>('[data-do="vote:pass"]')!;
    passBtn.focus();
    passBtn.click();
    expect(panel.contains(root.activeElement)).toBe(true);
    expect(root.activeElement?.getAttribute("data-do")).toBe("vote:pass");
  });

  it("restores focus to the active row or detail section when closing Help with Escape", async () => {
    const { root } = await mountOverlay({ folded: false, current: 1, detail: false });
    const row = root.querySelector<HTMLButtonElement>('[data-row="1"]')!;
    row.focus();

    pressKey(row, "?", { shiftKey: true });
    expect(root.querySelector("[data-help]")).toBeTruthy();
    expect(root.activeElement?.hasAttribute("data-help")).toBe(true);

    pressKey(root.activeElement!, "Escape", { code: "Escape" });
    expect(root.querySelector("[data-help]")).toBeNull();
    expect(root.activeElement?.getAttribute("data-row")).toBe("1");
  });

  it("preserves textarea note focus and selection offsets across render", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: true });
    const note = root.querySelector<HTMLTextAreaElement>("textarea[data-note]")!;
    note.value = "Broken button";
    note.dispatchEvent(new Event("input", { bubbles: true }));
    note.focus();
    note.setSelectionRange(2, 6);

    // Trigger a re-render via Copy shortcut? No, inNote ignores c; trigger render via results() indirectly by clicking Copy?
    // Clicking Copy moves focus to Copy; instead invoke a vote error or simulate render while textarea stays focused.
    (root.host as unknown as { render: () => void }).render();

    const restored = root.querySelector<HTMLTextAreaElement>("textarea[data-note]")!;
    expect(root.activeElement).toBe(restored);
    expect(restored.selectionStart).toBe(2);
    expect(restored.selectionEnd).toBe(6);
  });

  it("preserves detail scrollTop on actions, toasts, and last-item votes, and resets on check change", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: true });
    const detail = root.querySelector<HTMLElement>(".detail")!;
    detail.scrollTop = 180;

    // Action run preserves scrollTop
    const actionBtn = root.querySelector<HTMLButtonElement>('[data-do="action:ping"]')!;
    actionBtn.focus();
    actionBtn.click();
    await flushMicrotasks();
    expect(root.querySelector<HTMLElement>(".detail")!.scrollTop).toBe(180);

    // Toast via Copy preserves scrollTop
    const copyBtn = root.querySelector<HTMLButtonElement>('[data-do="copy"]')!;
    copyBtn.focus();
    copyBtn.click();
    await flushMicrotasks();
    expect(root.querySelector<HTMLElement>(".detail")!.scrollTop).toBe(180);

    // Switching to next check resets scrollTop to 0
    pressKey(root.activeElement!, "j");
    expect(root.querySelector<HTMLElement>(".detail")!.scrollTop).toBe(0);

    // Voting on the last item preserves scrollTop
    root.querySelector<HTMLElement>(".detail")!.scrollTop = 140;
    const passBtn = root.querySelector<HTMLButtonElement>('[data-do="vote:pass"]')!;
    passBtn.focus();
    passBtn.click();
    expect(root.querySelector<HTMLElement>(".detail")!.scrollTop).toBe(140);
  });

  it("mounts Copy, Save, and action toasts inside .dock rather than .detail while preserving scrollTop", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: true });
    root.querySelector<HTMLElement>(".detail")!.scrollTop = 180;

    // Action command toast mounts in .dock after .foot
    root.querySelector<HTMLButtonElement>('[data-do="action:ping"]')!.click();
    await flushMicrotasks();
    let dock = root.querySelector<HTMLElement>(".dock")!;
    let toast = dock.querySelector<HTMLElement>('p.toast[role="status"]');
    expect(toast?.textContent).toBe("pong");
    expect(dock.lastElementChild).toBe(toast);
    expect(root.querySelector(".detail .toast")).toBeNull();
    expect(root.querySelector<HTMLElement>(".detail")!.scrollTop).toBe(180);

    // Copy toast mounts in .dock after .foot
    root.querySelector<HTMLButtonElement>('[data-do="copy"]')!.click();
    await flushMicrotasks();
    dock = root.querySelector<HTMLElement>(".dock")!;
    toast = dock.querySelector<HTMLElement>('p.toast[role="status"]');
    expect(toast?.textContent).toBe("Results copied as Markdown.");
    expect(dock.lastElementChild).toBe(toast);
    expect(root.querySelector(".detail .toast")).toBeNull();
    expect(root.querySelector<HTMLElement>(".detail")!.scrollTop).toBe(180);

    // Save toast mounts in .dock after .foot
    root.querySelector<HTMLButtonElement>('[data-do="save"]')!.click();
    await flushMicrotasks();
    dock = root.querySelector<HTMLElement>(".dock")!;
    toast = dock.querySelector<HTMLElement>('p.toast[role="status"]');
    expect(toast?.textContent).toBe("Results saved to verso-results.md");
    expect(dock.lastElementChild).toBe(toast);
    expect(root.querySelector(".detail .toast")).toBeNull();
    expect(root.querySelector<HTMLElement>(".detail")!.scrollTop).toBe(180);
  });

  it("keeps .error at the top of .dock and .toast below .foot when both are present", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: true });

    root.querySelector<HTMLButtonElement>('[data-do="copy"]')!.click();
    await flushMicrotasks();
    root.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')!.click();

    const dock = root.querySelector<HTMLElement>(".dock")!;
    const error = dock.querySelector<HTMLElement>('p.error[role="alert"]');
    const foot = dock.querySelector<HTMLElement>(".foot");
    const toast = dock.querySelector<HTMLElement>('p.toast[role="status"]');
    expect(error).toBeTruthy();
    expect(foot).toBeTruthy();
    expect(toast?.textContent).toBe("Results copied as Markdown.");
    expect(dock.firstElementChild).toBe(error);
    expect(dock.lastElementChild).toBe(toast);
    expect(foot!.nextElementSibling).toBe(toast);
    expect(root.querySelector(".detail .toast")).toBeNull();
  });

  it("preserves list scrollTop on toast in list view", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: false });
    root.querySelector<HTMLElement>(".list")!.scrollTop = 95;

    const copyBtn = root.querySelector<HTMLButtonElement>('[data-do="copy"]')!;
    copyBtn.focus();
    copyBtn.click();
    await flushMicrotasks();
    expect(root.querySelector<HTMLElement>(".list")!.scrollTop).toBe(95);
  });

  it("handles Enter in list view without hijacking Copy or Save buttons", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: false });

    // Enter on Copy button is NOT intercepted
    const copyBtn = root.querySelector<HTMLButtonElement>('[data-do="copy"]')!;
    copyBtn.focus();
    const copyEnter = pressKey(copyBtn, "Enter", { code: "Enter" });
    expect(copyEnter.defaultPrevented).toBe(false);
    expect(root.querySelector("[data-detail]")).toBeNull();

    // Enter on the panel / selected row opens the selected check
    const row = root.querySelector<HTMLButtonElement>('[data-row="0"]')!;
    row.focus();
    const rowEnter = pressKey(row, "Enter", { code: "Enter" });
    expect(rowEnter.defaultPrevented).toBe(true);
    expect(root.querySelector("[data-detail]")).toBeTruthy();
  });

  it("executes a single localStorage write and a single panel-body innerHTML update without rewriting panel when clicking a list row", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: false });
    const panel = root.querySelector<HTMLElement>("[data-panel]")!;
    const body = root.querySelector<HTMLElement>("[data-panel-body]")!;
    const setItemSpy = vi.spyOn(localStorage, "setItem");

    let panelWrites = 0;
    let bodyWrites = 0;
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!;
    Object.defineProperty(panel, "innerHTML", {
      configurable: true,
      get() {
        return descriptor.get!.call(this);
      },
      set(value: string) {
        panelWrites += 1;
        descriptor.set!.call(this, value);
      },
    });
    Object.defineProperty(body, "innerHTML", {
      configurable: true,
      get() {
        return descriptor.get!.call(this);
      },
      set(value: string) {
        bodyWrites += 1;
        descriptor.set!.call(this, value);
      },
    });

    const row = root.querySelector<HTMLButtonElement>('[data-row="1"]')!;
    row.click();

    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(panelWrites).toBe(0);
    expect(bodyWrites).toBe(1);
    expect(root.querySelector("[data-detail]")).toBeTruthy();
    expect(root.activeElement?.hasAttribute("data-detail")).toBe(true);
  });

  it("keeps persistent drawer header elements and valid dialog ARIA references across view transitions", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: false });
    const dialog = root.querySelector<HTMLElement>('ui-drawer-content[role="dialog"]')!;
    const title = root.querySelector<HTMLElement>("ui-drawer-title")!;
    const description = root.querySelector<HTMLElement>("ui-drawer-description")!;
    const helpBtn = root.querySelector<HTMLButtonElement>('header.top [data-do="help"]')!;
    const closeEl = root.querySelector<HTMLElement>("header.top ui-drawer-close")!;

    const expectValidDialogAria = (expectedSummary: string) => {
      expect(dialog.getAttribute("aria-labelledby")).toBe(title.id);
      expect(dialog.getAttribute("aria-describedby")).toBe(description.id);
      expect(dialog.hasAttribute("aria-label")).toBe(false);
      expect(title.id).toBeTruthy();
      expect(description.id).toBeTruthy();
      expect(root.querySelector("ui-drawer-title")).toBe(title);
      expect(root.querySelector("ui-drawer-description")).toBe(description);
      expect(root.querySelector('header.top [data-do="help"]')).toBe(helpBtn);
      expect(root.querySelector("header.top ui-drawer-close")).toBe(closeEl);
      expect(title.textContent).toBe(MANIFEST.title);
      expect(description.textContent).toContain(expectedSummary);
    };

    // Initial mount (list view)
    expectValidDialogAria("0 of 2 checked");

    // Navigate to detail view
    root.querySelector<HTMLButtonElement>('[data-row="0"]')!.click();
    expectValidDialogAria("0 of 2 checked");

    // Open help view
    helpBtn.click();
    expect(helpBtn.getAttribute("aria-pressed")).toBe("true");
    expectValidDialogAria("0 of 2 checked");

    // Toggle single-key shortcuts inside help view
    root.querySelector<HTMLButtonElement>('[data-do="toggle-single-keys"]')!.click();
    expectValidDialogAria("0 of 2 checked");
    root.querySelector<HTMLButtonElement>('[data-do="toggle-single-keys"]')!.click();
    expectValidDialogAria("0 of 2 checked");

    // Close help -> detail view, vote Pass -> advances to check 2 with updated summary
    helpBtn.click();
    expect(helpBtn.getAttribute("aria-pressed")).toBe("false");
    root.querySelector<HTMLButtonElement>('[data-do="vote:pass"]')!.click();
    expectValidDialogAria("1 of 2 checked");

    // Return to list view
    root.querySelector<HTMLButtonElement>('[data-do="back"]')!.click();
    expectValidDialogAria("1 of 2 checked");
  });

  it("links Fail note validation error via aria-invalid and aria-describedby and clears it in place on non-whitespace input", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: true });

    // Trigger Fail with an empty note
    root.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')!.click();

    const errorEl = root.querySelector<HTMLParagraphElement>("p#verso-note-error.error");
    const textarea = root.querySelector<HTMLTextAreaElement>("textarea[data-note]")!;
    expect(errorEl).not.toBeNull();
    expect(errorEl?.getAttribute("role")).toBe("alert");
    expect(textarea.getAttribute("aria-invalid")).toBe("true");
    expect(textarea.getAttribute("aria-describedby")).toBe("verso-note-error");
    expect(root.activeElement).toBe(textarea);

    // Whitespace-only input keeps the validation error active
    textarea.value = "   ";
    textarea.setSelectionRange(3, 3);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector("#verso-note-error")).not.toBeNull();
    expect(textarea.getAttribute("aria-invalid")).toBe("true");
    expect(textarea.getAttribute("aria-describedby")).toBe("verso-note-error");

    // Non-whitespace input clears the error in place without replacing textarea or losing focus/caret
    textarea.value = "Button broke";
    textarea.setSelectionRange(6, 6);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector("textarea[data-note]")).toBe(textarea);
    expect(root.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(6);
    expect(textarea.selectionEnd).toBe(6);
    expect(root.querySelector("#verso-note-error")).toBeNull();
    expect(textarea.hasAttribute("aria-invalid")).toBe(false);
    expect(textarea.hasAttribute("aria-describedby")).toBe(false);
  });

  it("clears note validation error when navigating to another check or submitting a valid vote", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: true });

    // Trigger note error then navigate to next check
    root.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')!.click();
    expect(root.querySelector("#verso-note-error")).not.toBeNull();
    expect(root.querySelector("textarea[data-note]")?.getAttribute("aria-invalid")).toBe("true");

    root.querySelector<HTMLButtonElement>('[data-do="back"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-do="go:1"]')!.click();
    expect(root.querySelector("#verso-note-error")).toBeNull();
    expect(root.querySelector("textarea[data-note]")?.hasAttribute("aria-invalid")).toBe(false);
    expect(root.querySelector("textarea[data-note]")?.hasAttribute("aria-describedby")).toBe(false);

    // Trigger note error on last item then submit a valid Pass vote
    root.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')!.click();
    expect(root.querySelector("#verso-note-error")).not.toBeNull();
    root.querySelector<HTMLButtonElement>('[data-do="vote:pass"]')!.click();
    expect(root.querySelector("#verso-note-error")).toBeNull();
    expect(root.querySelector("textarea[data-note]")?.hasAttribute("aria-invalid")).toBe(false);
    expect(root.querySelector("textarea[data-note]")?.hasAttribute("aria-describedby")).toBe(false);
  });

  it("renders command failures as alerts without marking textarea[data-note] invalid", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: true });
    fetchMock.mockImplementationOnce(async () =>
      jsonResponse({ code: 1, stdout: "", stderr: "command exited with 1" }),
    );

    root.querySelector<HTMLButtonElement>('[data-do="action:ping"]')!.click();
    await flushMicrotasks();

    const errorEl = root.querySelector<HTMLParagraphElement>("p.error[role='alert']");
    const textarea = root.querySelector<HTMLTextAreaElement>("textarea[data-note]")!;
    expect(errorEl).not.toBeNull();
    expect(errorEl?.id).toBe("");
    expect(errorEl?.textContent).toContain("ping failed:");
    expect(textarea.hasAttribute("aria-invalid")).toBe(false);
    expect(textarea.hasAttribute("aria-describedby")).toBe(false);
  });
});

class MockEventSource extends EventTarget {
  static instances: MockEventSource[] = [];
  readonly url: string;
  closed = false;

  constructor(url: string) {
    super();
    this.url = url;
    MockEventSource.instances.push(this);
  }

  emit(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }

  close() {
    this.closed = true;
  }
}

const SSE_MANIFEST = {
  version: 1,
  id: "sse-test-v1",
  title: "SSE Test",
  app: "http://127.0.0.1:3000",
  evidence: {
    webhooks: { file: "app.log", match: "webhook (?<event>\\S+)", label: "Webhooks" },
    orders: { file: "app.log", match: "order (?<id>\\d+)", label: "Orders" },
  },
  items: [
    {
      id: "item.multi",
      title: "Multi-source check",
      tags: [],
      steps: ["Trigger action"],
      expect: "Both sources update",
      evidence: ["webhooks", "orders"],
      actions: [],
      hash: "h1",
    },
    {
      id: "item.single",
      title: "Single-source check",
      tags: [],
      steps: ["Trigger order"],
      expect: "Order updates",
      evidence: ["orders"],
      actions: [],
      hash: "h2",
    },
    {
      id: "item.none",
      title: "No-evidence check",
      tags: [],
      steps: ["Inspect page"],
      expect: "Looks good",
      evidence: [],
      actions: [],
      hash: "h3",
    },
  ],
};

describe("VersoOverlay SSE lifecycle", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    MockEventSource.instances = [];
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setupOverlay(
    initialOffsets?: Record<string, number>,
    markResponseOffsets: Record<string, number> = { webhooks: 10, orders: 20 },
    customMarkHandler?: (source: string) => Promise<Response>,
  ) {
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL("http://127.0.0.1:3000/");
    if (!("showPopover" in HTMLElement.prototype)) {
      Object.defineProperty(HTMLElement.prototype, "showPopover", { value: () => {}, configurable: true });
      Object.defineProperty(HTMLElement.prototype, "hidePopover", { value: () => {}, configurable: true });
    }
    if (initialOffsets) {
      localStorage.setItem(
        `verso:${SSE_MANIFEST.id}`,
        JSON.stringify({ records: {}, vars: {}, offsets: initialOffsets, current: 0, detail: true }),
      );
    }
    vi.stubGlobal("EventSource", MockEventSource);
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) {
        return jsonResponse(SSE_MANIFEST);
      }
      const match = url.match(/\/evidence\/([\w-]+)$/);
      if (match) {
        if (customMarkHandler) return customMarkHandler(match[1]);
        const offset = markResponseOffsets[match[1]] ?? 0;
        return jsonResponse({ offset, entries: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const intervalSpy = vi.spyOn(globalThis, "setInterval");

    const el = document.createElement("verso-overlay") as VersoOverlay;
    el.setAttribute("server", "http://127.0.0.1:4870");
    document.body.append(el);
    return { el, fetchMock, intervalSpy };
  }

  it("opens one multiplexed EventSource without polling and handles snapshot, append, and reset", async () => {
    const { el, intervalSpy } = setupOverlay({ "item.multi:webhooks": 100, "item.multi:orders": 200 });
    await flushMicrotasks();

    expect(intervalSpy).not.toHaveBeenCalled();
    expect(MockEventSource.instances).toHaveLength(1);
    const stream = MockEventSource.instances[0];
    expect(stream.url).toBe("http://127.0.0.1:4870/evidence/stream?source=webhooks%3A100&source=orders%3A200");

    stream.emit("snapshot", {
      source: "orders",
      offset: 250,
      entries: [{ line: 0, text: "order 1", groups: { id: "1" } }],
    });
    stream.emit("append", {
      source: "orders",
      offset: 310,
      entries: [{ line: 1, text: "order 2", groups: { id: "2" } }],
    });

    const panel = el.shadowRoot?.querySelector("[data-evidence]") as HTMLElement;
    expect(panel.textContent).toContain("1");
    expect(panel.textContent).toContain("2");

    // Mark offsets in localStorage must remain immutable across snapshot/append/reset
    const saved = JSON.parse(localStorage.getItem(`verso:${SSE_MANIFEST.id}`) ?? "{}");
    expect(saved.offsets).toEqual({ "item.multi:webhooks": 100, "item.multi:orders": 200 });

    // Reset replaces stale entries without duplicating
    stream.emit("reset", {
      source: "orders",
      offset: 40,
      entries: [{ line: 0, text: "order 99", groups: { id: "99" } }],
    });
    const orderItems = [...(el.shadowRoot?.querySelectorAll("[data-evidence] .source:nth-child(2) li") ?? [])].map(
      (li) => li.textContent,
    );
    expect(orderItems).toEqual(["99"]);

    // Reset to empty clears to waiting state and skips DOM rewrite when already empty
    stream.emit("reset", { source: "orders", offset: 0, entries: [] });
    const waitingLi = panel.querySelector(".source:nth-child(2) li");
    expect(waitingLi?.textContent).toBe("Waiting for the app");
    stream.emit("reset", { source: "orders", offset: 0, entries: [] });
    expect(panel.querySelector(".source:nth-child(2) li")).toBe(waitingLi);
  });

  it("closes previous EventSource when switching items via go and opens none for no-evidence items", async () => {
    const { el } = setupOverlay({
      "item.multi:webhooks": 10,
      "item.multi:orders": 20,
      "item.single:orders": 50,
    });
    await flushMicrotasks();
    expect(MockEventSource.instances).toHaveLength(1);
    const firstStream = MockEventSource.instances[0];

    // Switch to item 1 (single evidence source) via back + row click
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:1"]')?.click();
    await flushMicrotasks();

    expect(firstStream.closed).toBe(true);
    expect(MockEventSource.instances).toHaveLength(2);
    const secondStream = MockEventSource.instances[1];
    expect(secondStream.closed).toBe(false);
    expect(secondStream.url).toBe("http://127.0.0.1:4870/evidence/stream?source=orders%3A50");

    // Switch to item 2 (no evidence sources)
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:2"]')?.click();
    await flushMicrotasks();

    expect(secondStream.closed).toBe(true);
    expect(MockEventSource.instances).toHaveLength(2);
  });

  it("discards stale in-flight mark offset fetches when switching items mid-flight", async () => {
    const pendingMark = deferred<Response>();
    const { el } = setupOverlay(undefined, undefined, () => pendingMark.promise);
    await flushMicrotasks();
    expect(MockEventSource.instances).toHaveLength(0);

    // Switch to item 2 (no evidence) before item 0's mark fetch resolves
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:2"]')?.click();
    pendingMark.resolve(jsonResponse({ offset: 99, entries: [] }));
    await flushMicrotasks();

    expect(MockEventSource.instances).toHaveLength(0);
  });

  it("updates saved mark offsets, clears displayed entries, and reconnects on Clear (markEvidence)", async () => {
    const { el } = setupOverlay({ "item.multi:webhooks": 10, "item.multi:orders": 20 }, { webhooks: 500, orders: 600 });
    await flushMicrotasks();
    const firstStream = MockEventSource.instances[0];
    firstStream.emit("snapshot", {
      source: "orders",
      offset: 600,
      entries: [{ line: 0, text: "order 7", groups: { id: "7" } }],
    });
    expect(el.shadowRoot?.querySelector("[data-evidence]")?.textContent).toContain("7");

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="mark"]')?.click();
    await flushMicrotasks();

    expect(firstStream.closed).toBe(true);
    expect(MockEventSource.instances).toHaveLength(2);
    expect(MockEventSource.instances[1].url).toBe(
      "http://127.0.0.1:4870/evidence/stream?source=webhooks%3A500&source=orders%3A600",
    );
    const saved = JSON.parse(localStorage.getItem(`verso:${SSE_MANIFEST.id}`) ?? "{}");
    expect(saved.offsets).toEqual({ "item.multi:webhooks": 500, "item.multi:orders": 600 });
    expect(el.shadowRoot?.querySelector("[data-evidence]")?.textContent).toContain("Waiting for the app");
  });

  it("closes the active EventSource on disconnectedCallback", async () => {
    const { el } = setupOverlay({ "item.multi:webhooks": 10, "item.multi:orders": 20 });
    await flushMicrotasks();
    expect(MockEventSource.instances).toHaveLength(1);
    const stream = MockEventSource.instances[0];
    expect(stream.closed).toBe(false);

    el.remove();
    expect(stream.closed).toBe(true);
  });

  const multiSourceManifest = {
    version: 1,
    id: "multi-v1",
    title: "Multi-source v1",
    repo: "Owner/app",
    app: "http://127.0.0.1:3000",
    evidence: {
      webhooks: { file: "webhooks.log", match: "webhook (?<id>\\S+)", label: "Webhooks" },
      orders: { file: "orders.log", match: "order (?<id>\\S+)", label: "Orders" },
      emails: { file: "emails.log", match: "email (?<id>\\S+)", label: "Emails" },
    },
    items: [
      {
        id: "checkout.webhook.redelivery",
        title: "Webhook redelivery is idempotent",
        tags: ["money"],
        steps: ["Trigger redelivery"],
        expect: "Single order",
        evidence: ["webhooks", "orders", "emails"],
        actions: [],
      },
      {
        id: "orders.list.empty",
        title: "Empty order list",
        tags: [],
        steps: ["Open orders"],
        expect: "Empty state",
        evidence: [],
        actions: [],
      },
    ],
  };

  function setupMultiSourceOverlay(offsets: Record<string, number>) {
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL("http://127.0.0.1:3000/");
    if (!("showPopover" in HTMLElement.prototype)) {
      Object.defineProperty(HTMLElement.prototype, "showPopover", { value: () => {}, configurable: true });
      Object.defineProperty(HTMLElement.prototype, "hidePopover", { value: () => {}, configurable: true });
    }
    vi.stubGlobal("EventSource", MockEventSource);
    localStorage.setItem(
      "verso:multi-v1",
      JSON.stringify({
        records: {},
        vars: {},
        offsets,
        current: 0,
        detail: true,
      }),
    );
    const el = document.createElement("verso-overlay") as unknown as HTMLElement & {
      markEvidence: () => Promise<void>;
      go: (index: number, focus?: boolean) => void;
    };
    el.setAttribute("server", "http://127.0.0.1:4870");
    document.body.append(el);
    return el;
  }

  it("fetches all evidence sources concurrently on markEvidence and persists once", async () => {
    const requested: string[] = [];
    const pending = {
      webhooks: deferred<Response>(),
      orders: deferred<Response>(),
      emails: deferred<Response>(),
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        requested.push(url);
        if (url.endsWith("/manifest.json")) return jsonResponse(multiSourceManifest);
        if (url.endsWith("/evidence/webhooks")) return pending.webhooks.promise;
        if (url.endsWith("/evidence/orders")) return pending.orders.promise;
        if (url.endsWith("/evidence/emails")) return pending.emails.promise;
        return jsonResponse({ offset: 10, entries: [], reset: false });
      }),
    );

    const el = setupMultiSourceOverlay({
      "checkout.webhook.redelivery:webhooks": 10,
      "checkout.webhook.redelivery:orders": 20,
      "checkout.webhook.redelivery:emails": 30,
    });
    await flushMicrotasks();

    const setItemSpy = vi.spyOn(localStorage, "setItem");
    requested.length = 0;
    const markPromise = el.markEvidence();

    // All 3 mark requests are in-flight before any response resolves
    expect(requested).toEqual([
      "http://127.0.0.1:4870/evidence/webhooks",
      "http://127.0.0.1:4870/evidence/orders",
      "http://127.0.0.1:4870/evidence/emails",
    ]);

    pending.orders.resolve(jsonResponse({ offset: 200 }));
    pending.emails.resolve(jsonResponse({ offset: 300 }));
    pending.webhooks.resolve(jsonResponse({ offset: 100 }));
    await markPromise;

    expect(setItemSpy).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(localStorage.getItem("verso:multi-v1") ?? "{}");
    expect(saved.offsets).toEqual({
      "checkout.webhook.redelivery:webhooks": 100,
      "checkout.webhook.redelivery:orders": 200,
      "checkout.webhook.redelivery:emails": 300,
    });
    expect(MockEventSource.instances).toHaveLength(2);
    expect(MockEventSource.instances[1].url).toBe(
      "http://127.0.0.1:4870/evidence/stream?source=webhooks%3A100&source=orders%3A200&source=emails%3A300",
    );
  });

  it("pre-checks missing saved offsets before opening EventSource so partial cold offsets fetch all mark offsets concurrently", async () => {
    const requested: string[] = [];
    const pending = {
      webhooks: deferred<Response>(),
      orders: deferred<Response>(),
      emails: deferred<Response>(),
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        requested.push(url);
        if (url.endsWith("/manifest.json")) return jsonResponse(multiSourceManifest);
        if (url.endsWith("/evidence/webhooks")) return pending.webhooks.promise;
        if (url.endsWith("/evidence/orders")) return pending.orders.promise;
        if (url.endsWith("/evidence/emails")) return pending.emails.promise;
        return jsonResponse({ offset: 500, entries: [], reset: false });
      }),
    );

    const setItemSpy = vi.spyOn(localStorage, "setItem");
    // Only the first source has a saved offset; the remaining sources are cold
    setupMultiSourceOverlay({ "checkout.webhook.redelivery:webhooks": 10 });
    setItemSpy.mockClear();
    await flushMicrotasks();

    // No EventSource opened yet; all 3 mark requests were dispatched concurrently
    expect(MockEventSource.instances).toHaveLength(0);
    expect(requested).toEqual([
      "http://127.0.0.1:4870/manifest.json",
      "http://127.0.0.1:4870/evidence/webhooks",
      "http://127.0.0.1:4870/evidence/orders",
      "http://127.0.0.1:4870/evidence/emails",
    ]);

    pending.webhooks.resolve(jsonResponse({ offset: 111 }));
    pending.orders.resolve(jsonResponse({ offset: 222 }));
    pending.emails.resolve(jsonResponse({ offset: 333 }));
    await flushMicrotasks();

    expect(setItemSpy).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(localStorage.getItem("verso:multi-v1") ?? "{}");
    expect(saved.offsets).toEqual({
      "checkout.webhook.redelivery:webhooks": 111,
      "checkout.webhook.redelivery:orders": 222,
      "checkout.webhook.redelivery:emails": 333,
    });
    expect(MockEventSource.instances).toHaveLength(1);
    expect(MockEventSource.instances[0].url).toBe(
      "http://127.0.0.1:4870/evidence/stream?source=webhooks%3A111&source=orders%3A222&source=emails%3A333",
    );
  });

  it("discards stale multi-source markEvidence responses when switching items mid-flight", async () => {
    const markPending = {
      webhooks: deferred<Response>(),
      orders: deferred<Response>(),
      emails: deferred<Response>(),
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/manifest.json")) return jsonResponse(multiSourceManifest);
        if (url.endsWith("/evidence/webhooks")) return markPending.webhooks.promise;
        if (url.endsWith("/evidence/orders")) return markPending.orders.promise;
        if (url.endsWith("/evidence/emails")) return markPending.emails.promise;
        return jsonResponse({ offset: 10, entries: [], reset: false });
      }),
    );

    const el = setupMultiSourceOverlay({
      "checkout.webhook.redelivery:webhooks": 10,
      "checkout.webhook.redelivery:orders": 20,
      "checkout.webhook.redelivery:emails": 30,
    });
    await flushMicrotasks();
    expect(MockEventSource.instances).toHaveLength(1);

    // Mid-flight markEvidence cancelled by switching to item 1 must not mutate offsets, persist, or open a stream
    const slowMark = el.markEvidence();
    el.go(1);
    const setItemSpy = vi.spyOn(localStorage, "setItem");
    markPending.webhooks.resolve(jsonResponse({ offset: 901 }));
    markPending.orders.resolve(jsonResponse({ offset: 902 }));
    markPending.emails.resolve(jsonResponse({ offset: 903 }));
    await slowMark;

    expect(setItemSpy).not.toHaveBeenCalled();
    expect(MockEventSource.instances).toHaveLength(1);
    const saved = JSON.parse(localStorage.getItem("verso:multi-v1") ?? "{}");
    expect(saved.offsets).toEqual({
      "checkout.webhook.redelivery:webhooks": 10,
      "checkout.webhook.redelivery:orders": 20,
      "checkout.webhook.redelivery:emails": 30,
    });
  });
});

describe("VersoOverlay drafts, setup state, and compact completion banner", () => {
  const SERVER = "http://127.0.0.1:4173";
  let manifest: Manifest;
  let runResponse: {
    code: number;
    stdout: string;
    stderr: string;
    json?: { vars?: Record<string, string>; start?: string };
  };
  let assignSpy: ReturnType<typeof vi.fn<(url: string | URL) => void>>;

  function makeDraftManifest(): Manifest {
    return {
      version: 1,
      id: "example-v1",
      title: "Example shop v1",
      repo: "owner/shop",
      app: "http://127.0.0.1:3000",
      cwd: ".",
      evidence: {
        orders: {
          label: "Orders the shop placed",
          file: "shop.log",
          match: "order placed: (?<order>\\d+) total=(?<total>\\S+)",
        },
      },
      items: [
        {
          id: "checkout.coupon.applied",
          hash: "h1",
          title: "A coupon lowers the order total once",
          pr: 1,
          tags: ["money"],
          setup: { id: "setup", label: "Create a cart with one item", run: "echo ok" },
          steps: ["Open {{cart}}."],
          expect: "Total is {{total}}.",
          evidence: ["orders"],
          actions: [],
        },
        {
          id: "orders.list.empty-state",
          hash: "h2",
          title: "The order list explains an empty state",
          tags: [],
          start: "/orders?status=refunded",
          steps: ["Open {{start}}."],
          expect: "Shows empty state.",
          evidence: [],
          actions: [],
        },
      ],
    };
  }

  async function flush() {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  beforeEach(() => {
    manifest = makeDraftManifest();
    runResponse = { code: 0, stdout: "", stderr: "" };
    localStorage.clear();
    document.body.innerHTML = "";
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("http://127.0.0.1:3000/");
    createMediaController({ wide: true, coarse: false });
    assignSpy = vi.fn<(url: string | URL) => void>();
    vi.spyOn(window.location, "assign").mockImplementation(assignSpy);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/manifest.json")) return { json: async () => manifest };
        if (url.includes("/evidence/")) {
          const [, query] = url.split("?");
          if (query?.includes("offset=")) return { json: async () => ({ offset: 0, entries: [], reset: false }) };
          return { json: async () => ({ offset: 0 }) };
        }
        if (url.includes("/run/")) return { json: async () => runResponse };
        if (url.endsWith("/results")) return { json: async () => ({ file: "results/example.md" }) };
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
    if (!("showPopover" in HTMLElement.prototype)) {
      Object.defineProperty(HTMLElement.prototype, "showPopover", { configurable: true, value: () => {} });
      Object.defineProperty(HTMLElement.prototype, "hidePopover", { configurable: true, value: () => {} });
    }
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function mountDraftOverlay(): Promise<VersoOverlay> {
    const el = document.createElement("verso-overlay") as VersoOverlay;
    el.setAttribute("server", SERVER);
    document.body.append(el);
    await flush();
    return el;
  }

  it("renders a compact completion banner in detail view when all checks are voted", async () => {
    localStorage.setItem(
      "verso:example-v1",
      JSON.stringify({
        records: {
          "checkout.coupon.applied": { vote: "pass", hash: "h1", at: "2026-12-16T12:00:00Z" },
          "orders.list.empty-state": { vote: "pass", hash: "h2", at: "2026-12-16T12:00:00Z" },
        },
        vars: {},
        offsets: { "checkout.coupon.applied:orders": 0 },
        current: 0,
        detail: true,
      }),
    );

    const el = await mountDraftOverlay();
    const root = el.shadowRoot!;
    const banner = root.querySelector(".detail .finished.compact");
    expect(banner?.className).toBe("finished compact pass");
    expect(banner?.querySelector("strong")?.textContent).toBe("Ready to release");
    expect(banner?.querySelector('[data-do="save"]')).not.toBeNull();

    // Blocking skip shows release blocked in compact detail banner too
    root.querySelector<HTMLButtonElement>('[data-do="vote:skip"]')!.click();
    await flush();

    const blockedBanner = root.querySelector(".detail .finished.compact");
    expect(blockedBanner?.className).toBe("finished compact fail");
    expect(blockedBanner?.querySelector("strong")?.textContent).toBe("Release blocked: 1 blocking skip");
  });

  it("persists draft notes across navigate reloads and clears them when emptied or voted", async () => {
    localStorage.setItem(
      "verso:example-v1",
      JSON.stringify({
        records: {},
        vars: { "checkout.coupon.applied": { start: "/cart/42", cart: "/cart/42", coupon: "WELCOME10" } },
        offsets: { "checkout.coupon.applied:orders": 0 },
        current: 0,
        detail: true,
      }),
    );

    const first = await mountDraftOverlay();
    const firstRoot = first.shadowRoot!;
    const textarea = firstRoot.querySelector<HTMLTextAreaElement>("textarea[data-note]")!;
    textarea.value = "Coupon applied twice";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    const savedAfterInput = JSON.parse(localStorage.getItem("verso:example-v1")!);
    expect(savedAfterInput.drafts["checkout.coupon.applied"]).toBe("Coupon applied twice");

    textarea.value = "Coupon applied twice on refresh";
    firstRoot.querySelector<HTMLAnchorElement>('a[data-nav][href="/cart/42"]')!.click();
    expect(assignSpy).toHaveBeenCalledWith("/cart/42");

    const savedAfterNav = JSON.parse(localStorage.getItem("verso:example-v1")!);
    expect(savedAfterNav.drafts["checkout.coupon.applied"]).toBe("Coupon applied twice on refresh");

    first.remove();
    const second = await mountDraftOverlay();
    const secondRoot = second.shadowRoot!;
    const restored = secondRoot.querySelector<HTMLTextAreaElement>("textarea[data-note]")!;
    expect(restored.value).toBe("Coupon applied twice on refresh");

    restored.value = "";
    restored.dispatchEvent(new Event("input", { bubbles: true }));
    expect(JSON.parse(localStorage.getItem("verso:example-v1")!).drafts["checkout.coupon.applied"]).toBeUndefined();

    restored.value = "Total did not discount";
    restored.dispatchEvent(new Event("input", { bubbles: true }));
    secondRoot.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')!.click();
    await flush();

    const savedAfterVote = JSON.parse(localStorage.getItem("verso:example-v1")!);
    expect(savedAfterVote.drafts["checkout.coupon.applied"]).toBeUndefined();
    expect(savedAfterVote.records["checkout.coupon.applied"].note).toBe("Total did not discount");
  });

  it("tracks setup completion without vars.start, falls back to Ready copy, and never reads vars.brand", async () => {
    localStorage.setItem(
      "verso:example-v1",
      JSON.stringify({
        records: {},
        vars: {},
        offsets: { "checkout.coupon.applied:orders": 0 },
        current: 0,
        detail: true,
      }),
    );

    runResponse = { code: 0, stdout: "", stderr: "", json: { vars: { coupon: "WELCOME10", total: "9.00" } } };
    const el = await mountDraftOverlay();
    const root = el.shadowRoot!;

    expect(root.querySelector(".start")?.classList.contains("ready")).toBe(false);
    root.querySelector<HTMLButtonElement>('[data-do="setup:setup"]')!.click();
    await flush();

    expect(root.querySelector(".start")?.classList.contains("ready")).toBe(true);
    expect(root.querySelector(".start-title")?.textContent).toBe("Start state ready");
    expect(root.querySelector(".start-sub")?.textContent).toBe("coupon: WELCOME10 · total: 9.00");
    expect(root.querySelector(".start a[data-nav]")).toBeNull();
    expect(root.querySelector('[data-do="setup:setup"]')?.textContent).toContain("Recreate");
    expect(JSON.parse(localStorage.getItem("verso:example-v1")!).setupDone["checkout.coupon.applied"]).toBe(true);

    runResponse = { code: 0, stdout: "", stderr: "" };
    root.querySelector<HTMLButtonElement>('[data-do="setup:setup"]')!.click();
    await flush();

    expect(root.querySelector(".start")?.classList.contains("ready")).toBe(true);
    expect(root.querySelector(".start-sub")?.textContent).toBe("Ready");
    expect(root.querySelector(".start a[data-nav]")).toBeNull();

    runResponse = {
      code: 0,
      stdout: "",
      stderr: "",
      json: { start: "/cart/42", vars: { brand: "SecretBrand", coupon: "WELCOME10" } },
    };
    root.querySelector<HTMLButtonElement>('[data-do="setup:setup"]')!.click();
    await flush();

    expect(root.querySelector(".start-sub")?.textContent).toBe("/cart/42");
    expect(root.querySelector(".start-sub")?.textContent).not.toContain("SecretBrand");
    expect(root.querySelector('.start a[data-nav][href="/cart/42"]')).not.toBeNull();
  });

  it("resolves static start URLs in steps and expectations instead of rendering <mark>{{start}}</mark>", async () => {
    manifest.items[1] = {
      ...manifest.items[1],
      expect: "Visiting {{start}} shows empty state.",
    };
    localStorage.setItem(
      "verso:example-v1",
      JSON.stringify({
        records: {},
        vars: {},
        offsets: {},
        current: 1,
        detail: true,
      }),
    );

    const el = await mountDraftOverlay();
    const root = el.shadowRoot;
    expect(root).not.toBeNull();

    expect(root?.querySelector(".steps mark")).toBeNull();
    expect(root?.querySelector(".expect mark")).toBeNull();

    const stepLink = root?.querySelector<HTMLAnchorElement>('.steps a[data-nav][href="/orders?status=refunded"]');
    expect(stepLink?.textContent).toBe("/orders?status=refunded");
    const expectLink = root?.querySelector<HTMLAnchorElement>('.expect a[data-nav][href="/orders?status=refunded"]');
    expect(expectLink?.textContent).toBe("/orders?status=refunded");

    stepLink?.click();
    expect(assignSpy).toHaveBeenCalledWith("/orders?status=refunded");
  });

  it("shows the setup card Open button and resolves {{start}} when an item has static start and setup without start output", async () => {
    manifest.items[0] = {
      ...manifest.items[0],
      start: "/orders?status=refunded",
      steps: ["Open {{start}}.", "Apply {{coupon}}."],
      expect: "Page {{start}} shows total {{total}}.",
    };
    localStorage.setItem(
      "verso:example-v1",
      JSON.stringify({
        records: {},
        vars: {},
        offsets: { "checkout.coupon.applied:orders": 0 },
        current: 0,
        detail: true,
      }),
    );

    const el = await mountDraftOverlay();
    const root = el.shadowRoot;
    expect(root).not.toBeNull();

    // Before setup runs: setupReady stays false, Open button points to static start, {{start}} resolves
    expect(root?.querySelector(".start")?.classList.contains("ready")).toBe(false);
    expect(root?.querySelector(".start-title")?.textContent).toBe("Needs a start state");
    expect(root?.querySelector(".start-sub")?.textContent).toBe("Create a cart with one item");
    expect(root?.querySelector('.start a[data-nav][href="/orders?status=refunded"]')).not.toBeNull();
    expect(root?.querySelector('.steps a[data-nav][href="/orders?status=refunded"]')).not.toBeNull();
    expect(root?.querySelector('.expect a[data-nav][href="/orders?status=refunded"]')).not.toBeNull();

    // After setup runs without start output: setupReady becomes true, static start still powers Open and {{start}}
    runResponse = { code: 0, stdout: "", stderr: "", json: { vars: { coupon: "WELCOME10", total: "9.00" } } };
    root?.querySelector<HTMLButtonElement>('[data-do="setup:setup"]')?.click();
    await flush();

    expect(root?.querySelector(".start")?.classList.contains("ready")).toBe(true);
    expect(root?.querySelector(".start-sub")?.textContent).toBe("coupon: WELCOME10 · total: 9.00");
    expect(root?.querySelector('.start a[data-nav][href="/orders?status=refunded"]')).not.toBeNull();
    expect(root?.querySelector('.steps a[data-nav][href="/orders?status=refunded"]')).not.toBeNull();
    expect(root?.querySelector('.expect a[data-nav][href="/orders?status=refunded"]')).not.toBeNull();
  });

  it("overrides static item.start with dynamic vars.start from setup output in steps, expectations, and Open button", async () => {
    manifest.items[0] = {
      ...manifest.items[0],
      start: "/orders?status=refunded",
      steps: ["Open {{start}}."],
      expect: "Loaded {{start}}.",
    };
    localStorage.setItem(
      "verso:example-v1",
      JSON.stringify({
        records: {},
        vars: {},
        offsets: { "checkout.coupon.applied:orders": 0 },
        current: 0,
        detail: true,
      }),
    );

    const el = await mountDraftOverlay();
    const root = el.shadowRoot;
    expect(root).not.toBeNull();

    expect(root?.querySelector('.start a[data-nav][href="/orders?status=refunded"]')).not.toBeNull();
    expect(root?.querySelector('.steps a[data-nav][href="/orders?status=refunded"]')).not.toBeNull();

    runResponse = { code: 0, stdout: "", stderr: "", json: { start: "/cart/42" } };
    root?.querySelector<HTMLButtonElement>('[data-do="setup:setup"]')?.click();
    await flush();

    expect(root?.querySelector('.start a[data-nav][href="/cart/42"]')).not.toBeNull();
    expect(root?.querySelector('.start a[data-nav][href="/orders?status=refunded"]')).toBeNull();
    expect(root?.querySelector('.steps a[data-nav][href="/cart/42"]')).not.toBeNull();
    expect(root?.querySelector('.expect a[data-nav][href="/cart/42"]')).not.toBeNull();
  });

  it("does not render Open link or clickable <a> for unsafe static start URLs", async () => {
    manifest.items[0] = {
      ...manifest.items[0],
      start: "//evil.example/phish",
      steps: ["Open {{start}}."],
      expect: "Loaded {{start}}.",
    };
    localStorage.setItem(
      "verso:example-v1",
      JSON.stringify({
        records: {},
        vars: {},
        offsets: { "checkout.coupon.applied:orders": 0 },
        current: 0,
        detail: true,
      }),
    );

    const el = await mountDraftOverlay();
    const root = el.shadowRoot;
    expect(root).not.toBeNull();

    expect(root?.querySelector(".start a[data-nav]")).toBeNull();
    expect(root?.querySelector(".steps a[data-nav]")).toBeNull();
    expect(root?.querySelector(".expect a[data-nav]")).toBeNull();
    expect(root?.querySelector(".steps code")?.textContent).toBe("//evil.example/phish");
  });
});
