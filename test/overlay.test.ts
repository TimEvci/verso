// @vitest-environment happy-dom
// @vitest-environment-options { "url": "http://127.0.0.1:3000/" }
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import type { Manifest } from "../src/manifest";
import { ago, fill, hostAllowed, mount, ringGradient, safeNavUrl, VersoOverlay } from "../src/overlay";
import { createVersoServer } from "../src/serve";
import { raw } from "./fixtures";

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

  it("executes a single localStorage write and a single body innerHTML update without replacing panel chrome when clicking a list row", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: false });
    const panel = root.querySelector<HTMLElement>("[data-panel]")!;
    const body = root.querySelector<HTMLElement>("[data-body]")!;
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

  it("keeps <ui-drawer-title> and <ui-drawer-description> mounted as the same DOM nodes across renders", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: false });
    const title = root.querySelector("ui-drawer-title");
    const description = root.querySelector("ui-drawer-description");
    expect(title).toBeTruthy();
    expect(description).toBeTruthy();
    expect(title?.textContent).toBe("Test Checklist");
    expect(description?.textContent).toContain("0 of 2 checked");

    // List -> Detail
    root.querySelector<HTMLButtonElement>('[data-row="0"]')?.click();
    await flushMicrotasks();
    expect(root.querySelector("ui-drawer-title")).toBe(title);
    expect(root.querySelector("ui-drawer-description")).toBe(description);

    // Detail -> Help -> Detail
    root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    await flushMicrotasks();
    expect(root.querySelector("ui-drawer-title")).toBe(title);
    expect(root.querySelector("ui-drawer-description")).toBe(description);

    root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    await flushMicrotasks();
    expect(root.querySelector("ui-drawer-title")).toBe(title);
    expect(root.querySelector("ui-drawer-description")).toBe(description);

    // Vote + Copy + Save
    root.querySelector<HTMLButtonElement>('[data-do="vote:pass"]')?.click();
    await flushMicrotasks();
    expect(root.querySelector("ui-drawer-title")).toBe(title);
    expect(root.querySelector("ui-drawer-description")).toBe(description);
    expect(description?.textContent).toContain("1 of 2 checked");

    root.querySelector<HTMLButtonElement>('[data-do="copy"]')?.click();
    await flushMicrotasks();
    root.querySelector<HTMLButtonElement>('[data-do="save"]')?.click();
    await flushMicrotasks();
    expect(root.querySelector("ui-drawer-title")).toBe(title);
    expect(root.querySelector("ui-drawer-description")).toBe(description);
  });

  it("restores focus to [data-launcher] when closing via Escape or <ui-drawer-close>", async () => {
    const { overlay, root } = await mountOverlay({ folded: true, current: 0 });
    const launcher = root.querySelector<HTMLButtonElement>("[data-launcher]")!;
    launcher.focus();
    launcher.click();
    await flushMicrotasks();

    const row0 = root.querySelector<HTMLButtonElement>('[data-row="0"]')!;
    row0.focus();
    pressKey(row0, "Escape", { code: "Escape" });
    await flushMicrotasks();

    expect(document.activeElement).toBe(overlay);
    expect(root.activeElement).toBe(launcher);
    expect(document.activeElement).not.toBe(document.body);

    // Re-open via launcher and close via <ui-drawer-close>
    launcher.click();
    await flushMicrotasks();
    const closeBtn = root.querySelector<HTMLButtonElement>("ui-drawer-close button")!;
    closeBtn.focus();
    closeBtn.click();
    await flushMicrotasks();

    expect(document.activeElement).toBe(overlay);
    expect(root.activeElement).toBe(launcher);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("restores focus to host-page opener on Alt+V / Escape close, or falls back to [data-launcher]", async () => {
    const hostButton = document.createElement("button");
    hostButton.textContent = "Host action";
    document.body.append(hostButton);

    const { overlay, root } = await mountOverlay({ folded: true, current: 0 });
    const launcher = root.querySelector<HTMLButtonElement>("[data-launcher]")!;

    // Open with Alt+V from host button, close with Escape
    hostButton.focus();
    expect(document.activeElement).toBe(hostButton);
    pressKey(hostButton, "v", { code: "KeyV", altKey: true });
    await flushMicrotasks();

    const row0 = root.querySelector<HTMLButtonElement>('[data-row="0"]')!;
    row0.focus();
    pressKey(row0, "Escape", { code: "Escape" });
    await flushMicrotasks();

    expect(document.activeElement).toBe(hostButton);

    // Open with Alt+V from host button, close with Alt+V
    pressKey(hostButton, "v", { code: "KeyV", altKey: true });
    await flushMicrotasks();
    pressKey(document, "v", { code: "KeyV", altKey: true });
    await flushMicrotasks();
    expect(document.activeElement).toBe(hostButton);

    // Open with Alt+V from host button, remove host button before closing -> fall back to [data-launcher]
    pressKey(hostButton, "v", { code: "KeyV", altKey: true });
    await flushMicrotasks();
    hostButton.remove();
    pressKey(document, "v", { code: "KeyV", altKey: true });
    await flushMicrotasks();

    expect(document.activeElement).toBe(overlay);
    expect(root.activeElement).toBe(launcher);
  });

  it("manages focus cleanly when toggling help via ? and via clicking the help toggle", async () => {
    const { root } = await mountOverlay({ folded: false, current: 1, detail: false });
    const row1 = root.querySelector<HTMLButtonElement>('[data-row="1"]')!;
    const helpToggle = root.querySelector<HTMLButtonElement>('[data-do="help"]')!;

    // Keyboard ? moves focus to section.help, Escape restores prior control
    row1.focus();
    pressKey(row1, "?", { code: "Slash", shiftKey: true });
    await flushMicrotasks();

    const helpSection = root.querySelector<HTMLElement>("[data-help]")!;
    expect(helpSection.getAttribute("tabindex")).toBe("-1");
    expect(helpToggle.getAttribute("aria-pressed")).toBe("true");
    expect(root.activeElement).toBe(helpSection);

    pressKey(helpSection, "Escape", { code: "Escape" });
    await flushMicrotasks();

    expect(helpToggle.getAttribute("aria-pressed")).toBe("false");
    expect(root.activeElement?.getAttribute("data-row")).toBe("1");

    // Keyboard ? then ? again also restores prior control
    const restoredRow1 = root.querySelector<HTMLButtonElement>('[data-row="1"]')!;
    pressKey(restoredRow1, "?", { code: "Slash", shiftKey: true });
    await flushMicrotasks();
    expect(root.activeElement?.hasAttribute("data-help")).toBe(true);

    pressKey(root.activeElement as HTMLElement, "?", { code: "Slash", shiftKey: true });
    await flushMicrotasks();
    expect(root.activeElement?.getAttribute("data-row")).toBe("1");

    // Clicking the help toggle keeps focus on the help toggle while open
    helpToggle.focus();
    helpToggle.click();
    await flushMicrotasks();
    expect(helpToggle.getAttribute("aria-pressed")).toBe("true");
    expect(root.activeElement).toBe(helpToggle);
  });

  it("preserves exact DOM node focus during Copy, Save, Setup (including busy), Action, and final-check vote", async () => {
    const { root } = await mountOverlay({ folded: false, current: 0, detail: false });

    // List view: Copy and Save keep focus on the exact button instance
    const listCopy = root.querySelector<HTMLButtonElement>('[data-do="copy"]')!;
    listCopy.focus();
    listCopy.click();
    await flushMicrotasks();
    expect(root.activeElement).toBe(listCopy);
    expect(root.querySelector('[role="status"]')?.textContent).toBe("Results copied as Markdown.");

    const listSave = root.querySelector<HTMLButtonElement>('.list-foot [data-do="save"]')!;
    listSave.focus();
    listSave.click();
    await flushMicrotasks();
    expect(root.activeElement).toBe(listSave);
    expect(root.querySelector('[role="status"]')?.textContent).toBe("Results saved to verso-results.md");

    // Detail view item 0: Setup (busy and complete) and Action keep focus on the exact button instance
    root.querySelector<HTMLButtonElement>('[data-row="0"]')?.click();
    await flushMicrotasks();

    const pendingSetup = deferred<Response>();
    fetchMock.mockImplementationOnce(() => pendingSetup.promise);
    const setupBtn = root.querySelector<HTMLButtonElement>('[data-do="setup:seed"]')!;
    setupBtn.focus();
    setupBtn.click();
    expect(root.activeElement).toBe(setupBtn);
    expect(setupBtn.getAttribute("aria-disabled")).toBe("true");
    pendingSetup.resolve(jsonResponse({ code: 0, stdout: "seeded", stderr: "", json: { vars: { brand: "Acme" }, start: "/acme" } }));
    await flushMicrotasks();
    expect(root.activeElement).toBe(setupBtn);
    expect(setupBtn.hasAttribute("aria-disabled")).toBe(false);
    expect(root.querySelector("[data-setup]")?.classList.contains("ready")).toBe(true);
    expect(root.querySelector<HTMLAnchorElement>("[data-setup-open]")?.getAttribute("href")).toBe("/acme");

    const actionBtn = root.querySelector<HTMLButtonElement>('[data-do="action:ping"]')!;
    actionBtn.focus();
    actionBtn.click();
    await flushMicrotasks();
    expect(root.activeElement).toBe(actionBtn);
    expect(root.querySelector('[role="status"]')?.textContent).toBe("pong");

    // Navigate to final check (item 1) and vote Pass -> stays on the exact Pass button instance
    root.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    await flushMicrotasks();
    root.querySelector<HTMLButtonElement>('[data-row="1"]')?.click();
    await flushMicrotasks();

    const passBtn = root.querySelector<HTMLButtonElement>('[data-do="vote:pass"]')!;
    passBtn.focus();
    passBtn.click();
    await flushMicrotasks();
    expect(root.activeElement).toBe(passBtn);
    expect(passBtn.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector("[data-sub]")?.textContent).toContain("1 of 2 checked");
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
          return jsonResponse({ offset: 50, entries: [{ text: "Sending Email to: alice", groups: { to: "alice" } }], reset: false });
        }
        if (poll === 2) {
          return jsonResponse({ offset: 50, entries: [], reset: false });
        }
        return jsonResponse({ offset: 95, entries: [{ text: "Sending Email to: bob", groups: { to: "bob" } }], reset: false });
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
          return jsonResponse({ offset: 80, entries: [{ text: "Sending Email to: alice", groups: { to: "alice" } }], reset: false });
        }
        if (poll === 2) {
          return jsonResponse({ offset: 30, entries: [{ text: "Sending Email to: fresh", groups: { to: "fresh" } }], reset: true });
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
          return jsonResponse({ offset: 60, entries: [{ text: "Sending Email to: alice", groups: { to: "alice" } }], reset: false });
        }
        if (evidenceCall === 2) {
          return pending.promise;
        }
        return jsonResponse({ offset: 90, entries: [{ text: "Sending Email to: alice", groups: { to: "alice" } }, { text: "Sending Email to: bob", groups: { to: "bob" } }], reset: false });
      }),
    );

    const el = await mountOverlay("http://127.0.0.1:4870");
    expect(evidenceItems(el)).toEqual(["alice"]);

    // Start a slow poll on item 0 (cursor=60), then switch to item 1 before it finishes
    const slowPoll = el.refreshEvidence();
    el.go(1);
    pending.resolve(jsonResponse({ offset: 75, entries: [{ text: "Sending Email to: stale", groups: { to: "stale" } }], reset: false }));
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
            return { ok: response.ok, status: response.status, json: async () => JSON.parse(text) } as Response;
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
});
