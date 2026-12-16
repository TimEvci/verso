// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Manifest } from "../src/manifest";
import { ago, fill, hostAllowed, mount, ringGradient, VersoOverlay } from "../src/overlay";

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

function jsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as Response;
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
