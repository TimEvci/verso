// @vitest-environment happy-dom
// @vitest-environment-options { "url": "http://127.0.0.1:3000/" }
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { type Manifest, parseManifest } from "../src/manifest";
import {
  ago,
  fill,
  hostAllowed,
  loadPrefs,
  mount,
  POLL_BASE_MS,
  PREFS_KEY,
  ringGradient,
  safeNavUrl,
  savePrefs,
  VersoOverlay,
} from "../src/overlay";
import { castVote, type Records } from "../src/results";
import { createVersoServer } from "../src/serve";
import { hash, raw } from "./fixtures";

if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);

const SERVER = "http://127.0.0.1:4870";

function makeManifest(app = location.origin): Manifest {
  return {
    version: 1,
    id: "test-checklist",
    title: "Release check",
    app,
    evidence: {
      emails: { file: "app.log", match: "Sending Email to: (?<to>\\S+)", label: "Emails" },
      webhooks: { file: "hooks.log", match: "Hook (?<id>\\S+)", label: "Webhooks" },
    },
    items: [
      {
        id: "invoices.recipients.send",
        title: "Extra recipients get the invoice",
        tags: ["money"],
        setup: { id: "setup", label: "Create the start state", run: "" },
        steps: ["Open {{start}} for {{brand}}"],
        expect: "Two emails",
        evidence: ["emails"],
        actions: [{ id: "resend", label: "Resend", run: "" }],
        hash: "h1",
      },
      {
        id: "campaigns.unarchive.reconcile",
        title: "Unarchive releases payouts",
        tags: [],
        setup: { id: "setup", label: "Create campaign", run: "" },
        steps: ["Unarchive"],
        expect: "Released",
        evidence: ["webhooks"],
        actions: [],
        hash: "h2",
      },
    ],
  };
}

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
      return new Response(JSON.stringify(responsiveManifest), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ offset: 0, entries: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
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

const realStringify = JSON.stringify;

function jsonResponse(payload: unknown, status = 200): Response {
  const text = realStringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    text: async () => text,
    json: async () => payload,
  } as Response;
}

async function flushMicrotasks(ticks = 12) {
  for (let i = 0; i < ticks; i++) await Promise.resolve();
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

function mountErrorOverlay(): VersoOverlay {
  if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);
  const el = document.createElement("verso-overlay") as VersoOverlay;
  el.setAttribute("server", SERVER);
  document.body.append(el);
  mounted.push(el);
  return el;
}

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
      if (target.endsWith("/manifest.json")) return jsonResponse(manifest);
      return jsonResponse({ offset: 0, entries: [] });
    }),
  );
  if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);
  const el = document.createElement("verso-overlay") as VersoOverlay;
  el.setAttribute("server", "http://127.0.0.1:4173");
  mounted.push(el);
  await el.connectedCallback();
  return el;
}

beforeEach(() => {
  (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL("http://127.0.0.1:3000/");
  if (typeof HTMLElement.prototype.showPopover !== "function") {
    HTMLElement.prototype.showPopover = () => {};
    HTMLElement.prototype.hidePopover = () => {};
  }
  Object.defineProperty(document, "hidden", {
    value: false,
    configurable: true,
  });
});

afterEach(() => {
  while (mounted.length) mounted.pop()?.disconnectedCallback();
  for (const el of document.querySelectorAll("verso-overlay")) el.remove();
  for (const el of document.querySelectorAll("[data-ui-portal]")) el.remove();
  document.body.innerHTML = "";
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the overlay", () => {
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

  it("renders a startup error banner with a working Retry button when /manifest.json fails", async () => {
    let manifestAttempts = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) {
        manifestAttempts += 1;
        if (manifestAttempts === 1) return jsonResponse({ error: "manifest: broken yaml" }, 500);
        return jsonResponse(makeManifest());
      }
      if (url.includes("/evidence/")) return jsonResponse({ offset: 0, entries: [] });
      return jsonResponse({ error: "unexpected" }, 404);
    });

    const el = mountErrorOverlay();
    await flushMicrotasks();

    const alert = el.shadowRoot?.querySelector<HTMLElement>('[role="alert"]');
    expect(alert?.textContent).toContain("manifest: broken yaml");
    const retry = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="retry-startup"]');
    expect(retry).toBeTruthy();

    retry?.click();
    await flushMicrotasks();

    expect(el.shadowRoot?.querySelector(".title")?.textContent).toBe("Release check");
    expect(el.shadowRoot?.querySelector('[data-do="retry-startup"]')).toBeNull();
  });

  it("displays an origin mismatch explanation instead of exiting silently", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => jsonResponse(makeManifest("http://localhost:4000")));

    const el = mountErrorOverlay();
    await flushMicrotasks();

    const alert = el.shadowRoot?.querySelector<HTMLElement>('[role="alert"]');
    expect(alert?.textContent).toContain("http://localhost:4000");
    expect(alert?.textContent).toContain("http://127.0.0.1:3000");
    expect(el.shadowRoot?.querySelector('[data-do="retry-startup"]')).toBeTruthy();
  });

  it("shows errors in both list view and detail view on failed save or clipboard write, never 'Results saved to undefined'", async () => {
    let resolveSave!: (res: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) return jsonResponse(makeManifest());
      if (url.includes("/evidence/")) return jsonResponse({ offset: 0, entries: [] });
      if (url.endsWith("/results")) {
        return await new Promise<Response>((resolve) => {
          resolveSave = resolve;
        });
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("Clipboard permission denied")) },
      configurable: true,
    });

    const el = mountErrorOverlay();
    await flushMicrotasks();

    // List view: Save button shows busy state while in flight, then error banner on 403
    const listSave = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="save"]');
    listSave?.click();
    await flushMicrotasks(2);
    expect(el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="save"]')?.disabled).toBe(true);
    expect(el.shadowRoot?.textContent).toContain("Saving");

    resolveSave(jsonResponse({ error: "Only http://127.0.0.1:3000 may run commands" }, 403));
    await flushMicrotasks();

    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain(
      "Only http://127.0.0.1:3000 may run commands",
    );
    expect(el.shadowRoot?.textContent).not.toContain("Results saved to undefined");

    // List view: Copy clipboard failure
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="copy"]')?.click();
    await flushMicrotasks();
    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Clipboard permission denied");

    // Detail view: Save 500 error
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    await flushMicrotasks();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="save"]')?.click();
    await flushMicrotasks(2);
    resolveSave(jsonResponse({ error: "Disk full" }, 500));
    await flushMicrotasks();

    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Disk full");
    expect(el.shadowRoot?.textContent).not.toContain("Results saved to undefined");
  });

  it("displays HTTP 403/404 { error } payloads and timeout errors from runCommand without crashing", async () => {
    let runStep = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) return jsonResponse(makeManifest());
      if (url.includes("/evidence/")) return jsonResponse({ offset: 0, entries: [] });
      if (url.includes("/run/")) {
        runStep += 1;
        if (runStep === 1) return jsonResponse({ error: "Only http://127.0.0.1:3000 may run commands" }, 403);
        if (runStep === 2) return jsonResponse({ error: "No such command in the manifest" }, 404);
        return jsonResponse(
          { code: null, stdout: "", stderr: "", timedOut: true, error: "Command timed out after 180s" },
          500,
        );
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });

    const el = mountErrorOverlay();
    await flushMicrotasks();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    await flushMicrotasks();

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="action:resend"]')?.click();
    await flushMicrotasks();
    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain(
      "Only http://127.0.0.1:3000 may run commands",
    );

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="action:resend"]')?.click();
    await flushMicrotasks();
    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("No such command in the manifest");

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="action:resend"]')?.click();
    await flushMicrotasks();
    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Command timed out after 180s");
  });

  it("accepts start-only setup JSON and binds setup results and evidence offsets to the originating item across switches", async () => {
    let resolveSetup!: (res: Response) => void;
    const markedSources: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) return jsonResponse(makeManifest());
      if (url.endsWith("/evidence/emails")) {
        markedSources.push("emails");
        return jsonResponse({ offset: 42, entries: [] });
      }
      if (url.endsWith("/evidence/webhooks")) {
        markedSources.push("webhooks");
        return jsonResponse({ offset: 7, entries: [] });
      }
      if (url.includes("/evidence/")) return jsonResponse({ offset: 42, entries: [] });
      if (url.endsWith("/run/invoices.recipients.send/setup")) {
        return await new Promise<Response>((resolve) => {
          resolveSetup = resolve;
        });
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });

    const el = mountErrorOverlay();
    await flushMicrotasks();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    await flushMicrotasks();
    markedSources.length = 0;

    // Start setup on item 0
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="setup:setup"]')?.click();
    await flushMicrotasks(2);

    // Switch to item 1 while setup is still running
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    await flushMicrotasks(2);
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:1"]')?.click();
    await flushMicrotasks();
    markedSources.length = 0;

    // Resolve item 0 setup with start-only JSON (no vars)
    resolveSetup(jsonResponse({ code: 0, stdout: '{"start":"/preview"}\n', stderr: "", json: { start: "/preview" } }));
    await flushMicrotasks();

    const saved = JSON.parse(localStorage.getItem("verso:test-checklist") ?? "{}");
    expect(saved.vars["invoices.recipients.send"]).toEqual({ start: "/preview" });
    expect(saved.vars["campaigns.unarchive.reconcile"]).toBeUndefined();
    expect(saved.offsets["invoices.recipients.send:emails"]).toBe(42);
    expect(markedSources).toEqual(["emails"]);
  });

  it("pauses evidence polling when folded or hidden, backs off on error, never overlaps in-flight requests, and recovers on Retry", async () => {
    vi.useFakeTimers();
    let failEvidence = false;
    let evidenceCalls = 0;
    let pendingResolve!: (res: Response) => void;
    let holdNextEvidence = false;

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) return Promise.resolve(jsonResponse(makeManifest()));
      if (url.includes("/evidence/emails")) {
        evidenceCalls += 1;
        if (holdNextEvidence) {
          holdNextEvidence = false;
          return new Promise<Response>((resolve) => {
            pendingResolve = resolve;
          });
        }
        if (failEvidence) return Promise.reject(new Error("Connection refused"));
        if (!url.includes("offset=")) return Promise.resolve(jsonResponse({ offset: 10, entries: [] }));
        return Promise.resolve(
          jsonResponse({ offset: 20, entries: [{ text: "Sending Email to: alice", groups: { to: "alice" } }] }),
        );
      }
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 404));
    });

    const el = mountErrorOverlay();
    await flushMicrotasks(10);
    // Open detail view for item 0
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    await flushMicrotasks(10);

    // 1. In-flight guard: hold a poll request and advance time; no overlapping fetch occurs
    const callsBeforeHold = evidenceCalls;
    holdNextEvidence = true;
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS);
    expect(evidenceCalls).toBe(callsBeforeHold + 1);
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS * 3);
    expect(evidenceCalls).toBe(callsBeforeHold + 1);
    pendingResolve?.(jsonResponse({ offset: 20, entries: [] }));
    await flushMicrotasks(10);

    // 2. Failure -> disconnected UI replaces "Waiting for the app", and exponential backoff applies (4000ms after 1st fail)
    failEvidence = true;
    const callsBeforeFail = evidenceCalls;
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS);
    await flushMicrotasks(10);
    expect(evidenceCalls).toBe(callsBeforeFail + 1);
    const evidencePanel = el.shadowRoot?.querySelector("[data-evidence]");
    expect(evidencePanel?.textContent).toContain("Disconnected");
    expect(evidencePanel?.textContent).toContain("Connection refused");
    expect(evidencePanel?.textContent).not.toContain("Waiting for the app");
    expect(evidencePanel?.querySelector('[data-do="retry-evidence"]')).toBeTruthy();

    // After 2000ms (base interval), should NOT have polled yet because backoff is 4000ms
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS);
    expect(evidenceCalls).toBe(callsBeforeFail + 1);
    // After another 2000ms (total 4000ms), backoff fires
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS);
    await flushMicrotasks(10);
    expect(evidenceCalls).toBe(callsBeforeFail + 2);

    // 3. Clicking Retry recovers immediately when server returns
    failEvidence = false;
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="retry-evidence"]')?.click();
    await flushMicrotasks(10);
    expect(el.shadowRoot?.querySelector("[data-evidence]")?.textContent).toContain("alice");
    expect(el.shadowRoot?.querySelector("[data-evidence]")?.textContent).not.toContain("Disconnected");

    // 4. Pausing when document.hidden is true
    const callsBeforeHidden = evidenceCalls;
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS * 5);
    expect(evidenceCalls).toBe(callsBeforeHidden);

    // Resuming when document becomes visible
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks(10);
    expect(evidenceCalls).toBeGreaterThan(callsBeforeHidden);

    // 5. Pausing when drawer is folded
    const callsBeforeFold = evidenceCalls;
    el.shadowRoot
      ?.querySelector("ui-drawer")
      ?.dispatchEvent(new CustomEvent("openchange", { detail: { value: false } }));
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS * 5);
    expect(evidenceCalls).toBe(callsBeforeFold);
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

describe("incremental evidence polling", () => {
  const mounted: Array<{ disconnectedCallback: () => void }> = [];

  afterEach(() => {
    while (mounted.length) mounted.pop()?.disconnectedCallback();
    document.body.innerHTML = "";
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function setAppUrl() {
    (window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL("http://127.0.0.1:3000/");
  }

  async function mountOverlay(server: string) {
    setAppUrl();
    localStorage.setItem(
      "verso:app-v1",
      JSON.stringify({
        records: {},
        vars: {},
        offsets: { "invoices.recipients.send:emails": 10 },
        current: 0,
        detail: true,
      }),
    );
    const el = document.createElement("verso-overlay") as HTMLElement & {
      connectedCallback: () => Promise<void>;
      disconnectedCallback: () => void;
      refreshEvidence: () => Promise<void>;
      markEvidence: () => Promise<void>;
      go: (index: number, focus?: boolean) => void;
    };
    el.setAttribute("server", server);
    mounted.push(el);
    await el.connectedCallback();
    return el;
  }

  function evidenceItems(el: HTMLElement): string[] {
    return Array.from(el.shadowRoot?.querySelectorAll("[data-evidence] li") ?? []).map((li) => li.textContent ?? "");
  }

  it("advances the in-memory cursor on polls without mutating localStorage or rewriting DOM when idle", async () => {
    const urls: string[] = [];
    let poll = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        urls.push(url);
        if (url.endsWith("/manifest.json")) return jsonResponse(manifestFixture);
        poll++;
        if (poll === 1) {
          return jsonResponse({
            offset: 50,
            entries: [{ text: "Sending Email to: alice", groups: { to: "alice" } }],
            reset: false,
          });
        }
        if (poll === 2) {
          return jsonResponse({ offset: 50, entries: [], reset: false });
        }
        return jsonResponse({
          offset: 95,
          entries: [{ text: "Sending Email to: bob", groups: { to: "bob" } }],
          reset: false,
        });
      }),
    );

    const el = await mountOverlay("http://127.0.0.1:4870");
    expect(evidenceItems(el)).toEqual(["alice"]);
    expect(urls).toEqual(["http://127.0.0.1:4870/manifest.json", "http://127.0.0.1:4870/evidence/emails?offset=10"]);

    const stringifySpy = vi.spyOn(JSON, "stringify");
    const panel = el.shadowRoot?.querySelector("[data-evidence]") as HTMLElement;
    const initialLi = panel.querySelector("li");

    // Idle poll: uses cursor 50, zero JSON.stringify calls, zero DOM rewrites
    await el.refreshEvidence();
    expect(urls.at(-1)).toBe("http://127.0.0.1:4870/evidence/emails?offset=50");
    expect(stringifySpy).not.toHaveBeenCalled();
    expect(panel.querySelector("li")).toBe(initialLi);

    // Append poll: uses cursor 50, appends bob in order without JSON.stringify
    await el.refreshEvidence();
    expect(urls.at(-1)).toBe("http://127.0.0.1:4870/evidence/emails?offset=50");
    expect(stringifySpy).not.toHaveBeenCalled();
    expect(evidenceItems(el)).toEqual(["alice", "bob"]);

    // Saved mark offset in localStorage remains immutable (10)
    const saved = JSON.parse(localStorage.getItem("verso:app-v1") ?? "{}");
    expect(saved.offsets["invoices.recipients.send:emails"]).toBe(10);
  });

  it("replaces stale entries on reset and skips DOM rewrite when already empty", async () => {
    let poll = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/manifest.json")) return jsonResponse(manifestFixture);
        poll++;
        if (poll === 1) {
          return jsonResponse({
            offset: 80,
            entries: [{ text: "Sending Email to: alice", groups: { to: "alice" } }],
            reset: false,
          });
        }
        if (poll === 2) {
          return jsonResponse({
            offset: 30,
            entries: [{ text: "Sending Email to: fresh", groups: { to: "fresh" } }],
            reset: true,
          });
        }
        return jsonResponse({ offset: 0, entries: [], reset: true });
      }),
    );

    const el = await mountOverlay("http://127.0.0.1:4870");
    expect(evidenceItems(el)).toEqual(["alice"]);

    // Truncated with new entry
    await el.refreshEvidence();
    expect(evidenceItems(el)).toEqual(["fresh"]);

    // Deleted file -> clears to waiting state
    await el.refreshEvidence();
    expect(evidenceItems(el)).toEqual(["Waiting for the app"]);

    // Still deleted -> reset=true with [] should not rewrite DOM
    const panel = el.shadowRoot?.querySelector("[data-evidence]") as HTMLElement;
    const waitingLi = panel.querySelector("li");
    await el.refreshEvidence();
    expect(panel.querySelector("li")).toBe(waitingLi);
  });

  it("resets cursors and discards stale in-flight poll responses when switching items or clearing", async () => {
    const urls: string[] = [];
    const pending = deferred<Response>();
    let evidenceCall = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        urls.push(url);
        if (url.endsWith("/manifest.json")) return jsonResponse(manifestFixture);
        if (url.endsWith("/evidence/emails")) return jsonResponse({ offset: 200, entries: [] });
        evidenceCall++;
        if (evidenceCall === 1) {
          return jsonResponse({
            offset: 60,
            entries: [{ text: "Sending Email to: alice", groups: { to: "alice" } }],
            reset: false,
          });
        }
        if (evidenceCall === 2) {
          return pending.promise;
        }
        return jsonResponse({
          offset: 90,
          entries: [
            { text: "Sending Email to: alice", groups: { to: "alice" } },
            { text: "Sending Email to: bob", groups: { to: "bob" } },
          ],
          reset: false,
        });
      }),
    );

    const el = await mountOverlay("http://127.0.0.1:4870");
    expect(evidenceItems(el)).toEqual(["alice"]);

    // Start a slow poll on item 0 (cursor=60), then switch to item 1 before it finishes
    const slowPoll = el.refreshEvidence();
    el.go(1);
    pending.resolve(
      jsonResponse({
        offset: 75,
        entries: [{ text: "Sending Email to: stale", groups: { to: "stale" } }],
        reset: false,
      }),
    );
    await slowPoll;

    // Return to item 0 -> cursor was cleared, so it replays from saved mark offset 10
    el.go(0);
    await flushMicrotasks();
    expect(urls.at(-1)).toBe("http://127.0.0.1:4870/evidence/emails?offset=10");
    expect(evidenceItems(el)).toEqual(["alice", "bob"]);

    // Clear (markEvidence) updates both saved mark offset and cursor to 200
    await el.markEvidence();
    const saved = JSON.parse(localStorage.getItem("verso:app-v1") ?? "{}");
    expect(saved.offsets["invoices.recipients.send:emails"]).toBe(200);
  });

  it("transfers only deltas across 10 consecutive polls against the real companion server", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "verso-e2e-"));
    const log = path.join(dir, "app.log");
    const manifestPath = path.join(dir, "checklist.yaml");
    writeFileSync(manifestPath, stringify(raw));
    writeFileSync(log, "boot\n");
    const server = createVersoServer({ manifestFile: manifestPath, resultsDir: path.join(dir, "results") });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // Seed 20 matching lines after mark offset 5 ("boot\n")
      for (let i = 0; i < 20; i++) {
        appendFileSync(log, `{"message":"📧 Sending Email to: user${i}@example.com"}\n`);
      }

      const realFetch = globalThis.fetch.bind(globalThis);
      const evidenceSizes: number[] = [];
      const evidenceUrls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL, init?: RequestInit) => {
          const url = String(input);
          const response = await realFetch(input, init);
          if (url.includes("/evidence/emails?offset=")) {
            const text = await response.text();
            evidenceUrls.push(url);
            evidenceSizes.push(Buffer.byteLength(text, "utf8"));
            return {
              ok: response.ok,
              status: response.status,
              statusText: response.statusText,
              text: async () => text,
              json: async () => JSON.parse(text),
            } as Response;
          }
          return response;
        }),
      );

      setAppUrl();
      localStorage.setItem(
        "verso:app-v1",
        JSON.stringify({
          records: {},
          vars: {},
          offsets: { "invoices.recipients.send:emails": 5 },
          current: 0,
          detail: true,
        }),
      );

      const el = document.createElement("verso-overlay") as HTMLElement & {
        connectedCallback: () => Promise<void>;
        disconnectedCallback: () => void;
        refreshEvidence: () => Promise<void>;
      };
      el.setAttribute("server", base);
      mounted.push(el);
      await el.connectedCallback();
      expect(evidenceSizes.length).toBe(1);

      // Run 9 more idle polls (total 10 consecutive polls)
      for (let i = 0; i < 9; i++) {
        await el.refreshEvidence();
      }

      expect(evidenceSizes.length).toBe(10);
      const initialBytes = evidenceSizes[0];
      const idleBytes = evidenceSizes.slice(1);
      expect(initialBytes).toBeGreaterThan(1000);
      // Every idle poll should transfer only the minimal empty JSON payload (< 64 bytes)
      for (const size of idleBytes) {
        expect(size).toBeLessThan(64);
      }
      // First poll uses mark offset 5; subsequent polls advance past 5
      expect(evidenceUrls[0]).toContain("offset=5");
      for (const url of evidenceUrls.slice(1)) {
        expect(url).not.toContain("offset=5");
      }

      // Append a new matching line -> only the delta transfers and appends in order
      appendFileSync(log, '{"message":"📧 Sending Email to: late@example.com"}\n');
      await el.refreshEvidence();
      expect(evidenceSizes.at(-1)).toBeLessThan(200);
      expect(evidenceItems(el).at(-1)).toBe("late@example.com");
      expect(evidenceItems(el).length).toBe(21);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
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

  async function mountMultiSourceOverlay(offsets: Record<string, number>) {
    setAppUrl();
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
    const el = document.createElement("verso-overlay") as HTMLElement & {
      connectedCallback: () => Promise<void>;
      disconnectedCallback: () => void;
      refreshEvidence: () => Promise<void>;
      markEvidence: () => Promise<void>;
      go: (index: number, focus?: boolean) => void;
    };
    el.setAttribute("server", "http://127.0.0.1:4870");
    mounted.push(el);
    await el.connectedCallback();
    return el;
  }

  it("fetches multiple evidence sources concurrently on refreshEvidence and renders once without persisting", async () => {
    const requested: string[] = [];
    let phase: "mount" | "poll" | "next" = "mount";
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
        if (phase === "mount") {
          return jsonResponse({ offset: 10, entries: [], reset: false });
        }
        if (phase === "poll") {
          if (url.includes("/evidence/webhooks?")) return pending.webhooks.promise;
          if (url.includes("/evidence/orders?")) return pending.orders.promise;
          if (url.includes("/evidence/emails?")) return pending.emails.promise;
        }
        return jsonResponse({ offset: 99, entries: [], reset: false });
      }),
    );

    const el = await mountMultiSourceOverlay({
      "checkout.webhook.redelivery:webhooks": 10,
      "checkout.webhook.redelivery:orders": 20,
      "checkout.webhook.redelivery:emails": 30,
    });

    const panel = el.shadowRoot?.querySelector("[data-evidence]") as HTMLElement;
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    let renderWrites = 0;
    if (descriptor?.set) {
      Object.defineProperty(panel, "innerHTML", {
        configurable: true,
        get: () => descriptor.get?.call(panel) ?? "",
        set(value: string) {
          renderWrites++;
          descriptor.set?.call(panel, value);
        },
      });
    }
    const setItemSpy = vi.spyOn(localStorage, "setItem");

    phase = "poll";
    requested.length = 0;
    const pollPromise = el.refreshEvidence();

    // All 3 source polls are dispatched concurrently before any response resolves
    expect(requested).toEqual([
      "http://127.0.0.1:4870/evidence/webhooks?offset=10",
      "http://127.0.0.1:4870/evidence/orders?offset=10",
      "http://127.0.0.1:4870/evidence/emails?offset=10",
    ]);

    // Resolve out of order
    pending.emails.resolve(
      jsonResponse({ offset: 35, entries: [{ text: "email e1", groups: { id: "e1" } }], reset: false }),
    );
    pending.webhooks.resolve(
      jsonResponse({ offset: 15, entries: [{ text: "webhook w1", groups: { id: "w1" } }], reset: false }),
    );
    pending.orders.resolve(
      jsonResponse({ offset: 25, entries: [{ text: "order o1", groups: { id: "o1" } }], reset: false }),
    );
    await pollPromise;

    expect(renderWrites).toBe(1);
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(evidenceItems(el)).toEqual(["w1", "o1", "e1"]);

    // Subsequent poll uses all three updated in-memory cursors concurrently
    phase = "next";
    requested.length = 0;
    await el.refreshEvidence();
    expect(requested).toEqual([
      "http://127.0.0.1:4870/evidence/webhooks?offset=15",
      "http://127.0.0.1:4870/evidence/orders?offset=25",
      "http://127.0.0.1:4870/evidence/emails?offset=35",
    ]);
  });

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

    const el = await mountMultiSourceOverlay({
      "checkout.webhook.redelivery:webhooks": 10,
      "checkout.webhook.redelivery:orders": 20,
      "checkout.webhook.redelivery:emails": 30,
    });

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
  });

  it("pre-checks missing saved offsets before polling so partial cold offsets delegate to markEvidence without wasted fetches", async () => {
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

    setAppUrl();
    // Only the first source has a saved offset; the remaining sources are cold
    localStorage.setItem(
      "verso:multi-v1",
      JSON.stringify({
        records: {},
        vars: {},
        offsets: { "checkout.webhook.redelivery:webhooks": 10 },
        current: 0,
        detail: true,
      }),
    );
    const setItemSpy = vi.spyOn(localStorage, "setItem");

    const el = document.createElement("verso-overlay") as HTMLElement & {
      connectedCallback: () => Promise<void>;
      disconnectedCallback: () => void;
      refreshEvidence: () => Promise<void>;
    };
    el.setAttribute("server", "http://127.0.0.1:4870");
    mounted.push(el);

    const connectPromise = el.connectedCallback();
    await flushMicrotasks();

    // Zero ?offset= poll requests were issued; markEvidence fetched all 3 concurrently
    expect(requested).toEqual([
      "http://127.0.0.1:4870/manifest.json",
      "http://127.0.0.1:4870/evidence/webhooks",
      "http://127.0.0.1:4870/evidence/orders",
      "http://127.0.0.1:4870/evidence/emails",
    ]);

    pending.webhooks.resolve(jsonResponse({ offset: 111 }));
    pending.orders.resolve(jsonResponse({ offset: 222 }));
    pending.emails.resolve(jsonResponse({ offset: 333 }));
    await connectPromise;

    expect(setItemSpy).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(localStorage.getItem("verso:multi-v1") ?? "{}");
    expect(saved.offsets).toEqual({
      "checkout.webhook.redelivery:webhooks": 111,
      "checkout.webhook.redelivery:orders": 222,
      "checkout.webhook.redelivery:emails": 333,
    });

    // Next refresh polls all 3 sources concurrently from the newly marked offsets
    requested.length = 0;
    await el.refreshEvidence();
    expect(requested).toEqual([
      "http://127.0.0.1:4870/evidence/webhooks?offset=111",
      "http://127.0.0.1:4870/evidence/orders?offset=222",
      "http://127.0.0.1:4870/evidence/emails?offset=333",
    ]);
  });

  it("discards stale multi-source refreshEvidence and markEvidence responses when switching items mid-flight", async () => {
    let phase: "mount" | "slowPoll" | "slowMark" | "after" = "mount";
    const pollPending = {
      webhooks: deferred<Response>(),
      orders: deferred<Response>(),
      emails: deferred<Response>(),
    };
    const markPending = {
      webhooks: deferred<Response>(),
      orders: deferred<Response>(),
      emails: deferred<Response>(),
    };
    const requested: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        requested.push(url);
        if (url.endsWith("/manifest.json")) return jsonResponse(multiSourceManifest);
        if (phase === "mount") return jsonResponse({ offset: 10, entries: [], reset: false });
        if (phase === "slowPoll") {
          if (url.includes("/evidence/webhooks?")) return pollPending.webhooks.promise;
          if (url.includes("/evidence/orders?")) return pollPending.orders.promise;
          if (url.includes("/evidence/emails?")) return pollPending.emails.promise;
        }
        if (phase === "slowMark") {
          if (url.endsWith("/evidence/webhooks")) return markPending.webhooks.promise;
          if (url.endsWith("/evidence/orders")) return markPending.orders.promise;
          if (url.endsWith("/evidence/emails")) return markPending.emails.promise;
        }
        return jsonResponse({ offset: 10, entries: [], reset: false });
      }),
    );

    const el = await mountMultiSourceOverlay({
      "checkout.webhook.redelivery:webhooks": 10,
      "checkout.webhook.redelivery:orders": 20,
      "checkout.webhook.redelivery:emails": 30,
    });

    // Mid-flight refreshEvidence cancelled by switching to item 1
    phase = "slowPoll";
    const slowPoll = el.refreshEvidence();
    pollPending.webhooks.resolve(
      jsonResponse({ offset: 40, entries: [{ text: "webhook stale", groups: { id: "stale-w" } }], reset: false }),
    );
    el.go(1);
    pollPending.orders.resolve(
      jsonResponse({ offset: 50, entries: [{ text: "order stale", groups: { id: "stale-o" } }], reset: false }),
    );
    pollPending.emails.resolve(
      jsonResponse({ offset: 60, entries: [{ text: "email stale", groups: { id: "stale-e" } }], reset: false }),
    );
    await slowPoll;

    // Return to item 0 -> cursors were cleared, so it replays from saved offsets (10, 20, 30)
    phase = "after";
    requested.length = 0;
    el.go(0);
    await flushMicrotasks();
    expect(requested).toEqual([
      "http://127.0.0.1:4870/evidence/webhooks?offset=10",
      "http://127.0.0.1:4870/evidence/orders?offset=20",
      "http://127.0.0.1:4870/evidence/emails?offset=30",
    ]);

    // Mid-flight markEvidence cancelled by switching to item 1 must not mutate offsets or persist
    phase = "slowMark";
    const slowMark = el.markEvidence();
    el.go(1);
    const setItemSpy = vi.spyOn(localStorage, "setItem");
    markPending.webhooks.resolve(jsonResponse({ offset: 901 }));
    markPending.orders.resolve(jsonResponse({ offset: 902 }));
    markPending.emails.resolve(jsonResponse({ offset: 903 }));
    await slowMark;

    expect(setItemSpy).not.toHaveBeenCalled();
    const saved = JSON.parse(localStorage.getItem("verso:multi-v1") ?? "{}");
    expect(saved.offsets).toEqual({
      "checkout.webhook.redelivery:webhooks": 10,
      "checkout.webhook.redelivery:orders": 20,
      "checkout.webhook.redelivery:emails": 30,
    });
  });

  it("propagates fetch errors from Promise.all and resets refreshingGen for subsequent polls", async () => {
    let failOnce = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/manifest.json")) return jsonResponse(multiSourceManifest);
        if (failOnce && url.includes("/evidence/orders?")) {
          throw new Error("network down");
        }
        return jsonResponse({
          offset: 42,
          entries: [{ text: `entry from ${url}`, groups: { id: url.split("/evidence/")[1]?.split("?")[0] ?? "" } }],
          reset: false,
        });
      }),
    );

    const el = await mountMultiSourceOverlay({
      "checkout.webhook.redelivery:webhooks": 10,
      "checkout.webhook.redelivery:orders": 20,
      "checkout.webhook.redelivery:emails": 30,
    });

    failOnce = true;
    await expect(el.refreshEvidence()).resolves.toBe(false);
    expect(el.shadowRoot?.querySelector(".evidence-error")?.textContent).toContain("network down");

    // Subsequent poll is not blocked by a stuck refreshingGen
    failOnce = false;
    await expect(el.refreshEvidence()).resolves.toBe(true);
    expect(evidenceItems(el)).toEqual(["webhooks", "webhooks", "orders", "orders", "emails", "emails"]);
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
        if (url.endsWith("/manifest.json")) return jsonResponse(manifest);
        if (url.includes("/evidence/")) {
          const [, query] = url.split("?");
          if (query?.includes("offset=")) return jsonResponse({ offset: 0, entries: [], reset: false });
          return jsonResponse({ offset: 0 });
        }
        if (url.includes("/run/")) return jsonResponse(runResponse);
        if (url.endsWith("/results")) return jsonResponse({ file: "results/example.md" });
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
