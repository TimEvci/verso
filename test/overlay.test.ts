// @vitest-environment happy-dom
// @vitest-environment-options { "url": "http://127.0.0.1:3000/" }
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Manifest } from "../src/manifest";
import { ago, fill, hostAllowed, mount, ringGradient, safeNavUrl, VersoOverlay } from "../src/overlay";

if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);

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

describe("the overlay", () => {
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
    expect(safeNavUrl("http://127.0.0.1:3000/orders/42", "http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000/orders/42");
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
    const el = document.createElement("verso-overlay") as any;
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
    expect(ringGradient({ passed: 0, failed: 0, skipped: 0, total: 0 })).toBe("conic-gradient(var(--ring-track) 0.0deg 360deg)");
  });

  it.each([
    [10, "just now"],
    [5 * 60, "5 min ago"],
    [3 * 3600, "3 h ago"],
  ])("says a vote %i seconds old is %s", (seconds, text) => {
    const now = new Date("2026-12-16T12:00:00Z");
    expect(ago(new Date(now.getTime() - seconds * 1000).toISOString(), now)).toBe(text);
  });
});

describe("VersoOverlay focus, scroll, and shortcuts", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;
  let clipboardWrite: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    HTMLElement.prototype.showPopover = function () {};
    HTMLElement.prototype.hidePopover = function () {};
    Element.prototype.getAnimations = () => [];
    Element.prototype.scrollIntoView = function () {};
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
        return jsonResponse({ code: 0, stdout: "seeded", stderr: "", json: { vars: { brand: "Acme" }, start: "/acme" } });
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

  it("executes a single localStorage write and a single panel innerHTML update when clicking a list row", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: false });
    const panel = root.querySelector<HTMLElement>("[data-panel]")!;
    const setItemSpy = vi.spyOn(localStorage, "setItem");

    let innerHtmlWrites = 0;
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!;
    Object.defineProperty(panel, "innerHTML", {
      configurable: true,
      get() {
        return descriptor.get!.call(this);
      },
      set(value: string) {
        innerHtmlWrites += 1;
        descriptor.set!.call(this, value);
      },
    });

    const row = root.querySelector<HTMLButtonElement>('[data-row="1"]')!;
    row.click();

    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(innerHtmlWrites).toBe(1);
    expect(root.querySelector("[data-detail]")).toBeTruthy();
    expect(root.activeElement?.hasAttribute("data-detail")).toBe(true);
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

    stream.emit("snapshot", { source: "orders", offset: 250, entries: [{ line: 0, text: "order 1", groups: { id: "1" } }] });
    stream.emit("append", { source: "orders", offset: 310, entries: [{ line: 1, text: "order 2", groups: { id: "2" } }] });

    const panel = el.shadowRoot?.querySelector("[data-evidence]") as HTMLElement;
    expect(panel.textContent).toContain("1");
    expect(panel.textContent).toContain("2");

    // Mark offsets in localStorage must remain immutable across snapshot/append/reset
    const saved = JSON.parse(localStorage.getItem(`verso:${SSE_MANIFEST.id}`) ?? "{}");
    expect(saved.offsets).toEqual({ "item.multi:webhooks": 100, "item.multi:orders": 200 });

    // Reset replaces stale entries without duplicating
    stream.emit("reset", { source: "orders", offset: 40, entries: [{ line: 0, text: "order 99", groups: { id: "99" } }] });
    const orderItems = [...(el.shadowRoot?.querySelectorAll("[data-evidence] .source:nth-child(2) li") ?? [])].map((li) => li.textContent);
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
    const { el } = setupOverlay(
      { "item.multi:webhooks": 10, "item.multi:orders": 20 },
      { webhooks: 500, orders: 600 },
    );
    await flushMicrotasks();
    const firstStream = MockEventSource.instances[0];
    firstStream.emit("snapshot", { source: "orders", offset: 600, entries: [{ line: 0, text: "order 7", groups: { id: "7" } }] });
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
});
