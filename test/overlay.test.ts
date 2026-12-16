// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Manifest } from "../src/manifest";
import { ago, fill, hostAllowed, mount, ringGradient, VersoOverlay } from "../src/overlay";

const MANIFEST: Manifest = {
  version: 1,
  id: "test-checklist",
  title: "Release checks",
  app: "http://127.0.0.1:3000",
  repo: "owner/repo",
  evidence: {
    api: { label: "API calls", file: "api.log", match: ".*" },
  },
  items: [
    {
      id: "first-check",
      title: "First check",
      tags: ["auth"],
      pr: 42,
      start: "/login",
      setup: { id: "seed", label: "Seed user", run: "echo seed" },
      steps: ["Open {{start}} for {{user}}"],
      expect: "User {{user}} signs in",
      evidence: ["api"],
      actions: [{ id: "ping", label: "Send ping", run: "echo pong" }],
      hash: "h1",
    },
    {
      id: "final-check",
      title: "Final check",
      tags: [],
      steps: ["Confirm final state"],
      expect: "Everything looks good",
      evidence: [],
      actions: [],
      hash: "h2",
    },
  ],
};

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

async function mountOverlay(options: { folded?: boolean; detail?: boolean; current?: number } = {}) {
  localStorage.clear();
  if (options.folded !== undefined || options.detail !== undefined || options.current !== undefined) {
    localStorage.setItem(
      `verso:${MANIFEST.id}`,
      JSON.stringify({
        records: {},
        vars: {},
        offsets: { "first-check:api": 0 },
        current: options.current ?? 0,
        folded: options.folded ?? false,
        detail: options.detail ?? false,
      }),
    );
  }
  mount("http://127.0.0.1:4111");
  const overlay = document.querySelector("verso-overlay") as VersoOverlay;
  await flush();
  await flush();
  const root = overlay.shadowRoot as ShadowRoot;
  return { overlay, root };
}

function pressKey(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    code: init.code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key),
    bubbles: true,
    composed: true,
    cancelable: true,
    ...init,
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

describe("overlay shell stability and focus management", () => {
  let resolveRun: ((value: unknown) => void) | undefined;

  beforeEach(() => {
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL("http://127.0.0.1:3000/");
    document.body.innerHTML = "";
    localStorage.clear();
    resolveRun = undefined;

    if (typeof HTMLElement.prototype.showPopover !== "function") {
      HTMLElement.prototype.showPopover = function () {};
      HTMLElement.prototype.hidePopover = function () {};
    }

    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      media: "(min-width: 768px)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));

    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) {
        return new Response(JSON.stringify(MANIFEST), { status: 200 });
      }
      if (url.includes("/evidence/")) {
        return new Response(JSON.stringify({ offset: 0, entries: [] }), { status: 200 });
      }
      if (url.includes("/run/first-check/seed")) {
        if (resolveRun) {
          const payload = await new Promise((resolve) => {
            resolveRun = resolve;
          });
          return new Response(JSON.stringify(payload), { status: 200 });
        }
        return new Response(
          JSON.stringify({ code: 0, stdout: "ok", stderr: "", json: { vars: { user: "alice" }, start: "/dashboard" } }),
          { status: 200 },
        );
      }
      if (url.includes("/run/first-check/ping")) {
        return new Response(JSON.stringify({ code: 0, stdout: "pong", stderr: "" }), { status: 200 });
      }
      if (url.endsWith("/results")) {
        return new Response(JSON.stringify({ file: "results.md" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    }));

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => {}) },
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("mounts persistent drawer chrome once without final-focus=none", async () => {
    const { root } = await mountOverlay();
    const content = root.querySelector("ui-drawer-content") as HTMLElement;
    const title = root.querySelector("ui-drawer-title") as HTMLElement;
    const description = root.querySelector("ui-drawer-description") as HTMLElement;

    expect(content.getAttribute("final-focus")).toBeNull();
    expect(title.textContent).toBe(MANIFEST.title);
    expect(description.textContent).toContain("0 of 2 checked");

    // Switch to detail view, then help view, then back to list view
    root.querySelector<HTMLButtonElement>('[data-row="0"]')?.click();
    await flush();
    expect(root.querySelector("ui-drawer-title")).toBe(title);
    expect(root.querySelector("ui-drawer-description")).toBe(description);

    root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    await flush();
    expect(root.querySelector("ui-drawer-title")).toBe(title);
    expect(root.querySelector("ui-drawer-description")).toBe(description);

    root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    await flush();
    expect(root.querySelector("ui-drawer-title")).toBe(title);
    expect(root.querySelector("ui-drawer-description")).toBe(description);
  });

  it("restores focus to [data-launcher] when closing via Escape or <ui-drawer-close>", async () => {
    const { overlay, root } = await mountOverlay({ folded: true });
    const launcher = root.querySelector<HTMLButtonElement>("[data-launcher]") as HTMLButtonElement;
    launcher.focus();
    launcher.click();
    await flush();

    const row0 = root.querySelector<HTMLButtonElement>('[data-row="0"]') as HTMLButtonElement;
    row0.focus();
    pressKey(row0, "Escape");
    await flush();

    expect(document.activeElement).toBe(overlay);
    expect(root.activeElement).toBe(launcher);
    expect(document.activeElement).not.toBe(document.body);

    // Re-open via launcher and close via <ui-drawer-close>
    launcher.click();
    await flush();
    const closeBtn = root.querySelector<HTMLButtonElement>("ui-drawer-close button") as HTMLButtonElement;
    closeBtn.focus();
    closeBtn.click();
    await flush();

    expect(document.activeElement).toBe(overlay);
    expect(root.activeElement).toBe(launcher);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("restores focus to host-page opener on Alt+V / Escape close, or falls back to [data-launcher]", async () => {
    const hostButton = document.createElement("button");
    hostButton.textContent = "Host action";
    document.body.append(hostButton);

    const { overlay, root } = await mountOverlay({ folded: true });
    const launcher = root.querySelector<HTMLButtonElement>("[data-launcher]") as HTMLButtonElement;

    // Open with Alt+V from host button, close with Escape
    hostButton.focus();
    expect(document.activeElement).toBe(hostButton);
    pressKey(hostButton, "v", { code: "KeyV", altKey: true });
    await flush();

    const row0 = root.querySelector<HTMLButtonElement>('[data-row="0"]') as HTMLButtonElement;
    row0.focus();
    pressKey(row0, "Escape");
    await flush();

    expect(document.activeElement).toBe(hostButton);

    // Open with Alt+V from host button, close with Alt+V
    pressKey(hostButton, "v", { code: "KeyV", altKey: true });
    await flush();
    pressKey(document, "v", { code: "KeyV", altKey: true });
    await flush();
    expect(document.activeElement).toBe(hostButton);

    // Open with Alt+V from host button, remove host button before closing -> fall back to [data-launcher]
    pressKey(hostButton, "v", { code: "KeyV", altKey: true });
    await flush();
    hostButton.remove();
    pressKey(document, "v", { code: "KeyV", altKey: true });
    await flush();

    expect(document.activeElement).toBe(overlay);
    expect(root.activeElement).toBe(launcher);
  });

  it("manages focus cleanly when toggling help via ? and via clicking the help toggle", async () => {
    const { root } = await mountOverlay();
    const row1 = root.querySelector<HTMLButtonElement>('[data-row="1"]') as HTMLButtonElement;
    const helpToggle = root.querySelector<HTMLButtonElement>('[data-do="help"]') as HTMLButtonElement;

    // Keyboard ? moves focus to section.help, Escape restores prior control
    row1.focus();
    pressKey(row1, "?", { code: "Slash", shiftKey: true });
    await flush();

    const helpSection = root.querySelector<HTMLElement>("section.help") as HTMLElement;
    expect(helpSection.getAttribute("tabindex")).toBe("-1");
    expect(helpToggle.getAttribute("aria-pressed")).toBe("true");
    expect(root.activeElement).toBe(helpSection);

    pressKey(helpSection, "Escape");
    await flush();

    expect(helpToggle.getAttribute("aria-pressed")).toBe("false");
    expect(root.activeElement?.getAttribute("data-row")).toBe("1");

    // Keyboard ? then ? again also restores focus
    const restoredRow1 = root.querySelector<HTMLButtonElement>('[data-row="1"]') as HTMLButtonElement;
    pressKey(restoredRow1, "?", { code: "Slash", shiftKey: true });
    await flush();
    expect(root.activeElement?.matches("section.help")).toBe(true);

    pressKey(root.activeElement as HTMLElement, "?", { code: "Slash", shiftKey: true });
    await flush();
    expect(root.activeElement?.getAttribute("data-row")).toBe("1");

    // Clicking the help toggle keeps focus on the help toggle
    helpToggle.focus();
    helpToggle.click();
    await flush();
    expect(helpToggle.getAttribute("aria-pressed")).toBe("true");
    expect(root.activeElement).toBe(helpToggle);
  });

  it("preserves focus during Copy, Save, Clear, Setup, Action, and voting on the final check", async () => {
    const { root } = await mountOverlay();

    // List view: Copy and Save keep focus on the exact button instance
    const listCopy = root.querySelector<HTMLButtonElement>('[data-do="copy"]') as HTMLButtonElement;
    listCopy.focus();
    listCopy.click();
    await flush();
    expect(root.activeElement).toBe(listCopy);
    expect(root.querySelector('[role="status"]')?.textContent).toBe("Results copied as Markdown.");

    const listSave = root.querySelector<HTMLButtonElement>('.list-foot [data-do="save"]') as HTMLButtonElement;
    listSave.focus();
    listSave.click();
    await flush();
    expect(root.activeElement).toBe(listSave);
    expect(root.querySelector('[role="status"]')?.textContent).toBe("Results saved to results.md");

    // Detail view item 0: Setup, Action, Clear keep focus on the exact button instance
    root.querySelector<HTMLButtonElement>('[data-row="0"]')?.click();
    await flush();

    const setupBtn = root.querySelector<HTMLButtonElement>('[data-do="setup:seed"]') as HTMLButtonElement;
    setupBtn.focus();
    setupBtn.click();
    await flush();
    expect(root.activeElement).toBe(setupBtn);
    expect(root.querySelector("[data-setup]")?.classList.contains("ready")).toBe(true);

    const actionBtn = root.querySelector<HTMLButtonElement>('[data-do="action:ping"]') as HTMLButtonElement;
    actionBtn.focus();
    actionBtn.click();
    await flush();
    expect(root.activeElement).toBe(actionBtn);
    expect(root.querySelector('[role="status"]')?.textContent).toBe("pong");

    const clearBtn = root.querySelector<HTMLButtonElement>('[data-do="mark"]') as HTMLButtonElement;
    clearBtn.focus();
    clearBtn.click();
    await flush();
    expect(root.activeElement).toBe(clearBtn);

    // Navigate to final check (item 1) and vote Pass -> stays on the Pass button
    root.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    await flush();
    root.querySelector<HTMLButtonElement>('[data-row="1"]')?.click();
    await flush();

    const passBtn = root.querySelector<HTMLButtonElement>('[data-do="vote:pass"]') as HTMLButtonElement;
    passBtn.focus();
    passBtn.click();
    await flush();
    expect(root.activeElement).toBe(passBtn);
    expect(passBtn.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector("[data-sub]")?.textContent).toContain("1 of 2 checked");
  });
});

