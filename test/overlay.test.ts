// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseManifest } from "../src/manifest";
import { VersoOverlay, ago, fill, hostAllowed, ringGradient } from "../src/overlay";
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

async function mountOverlay(options: { wide?: boolean; coarse?: boolean; platform?: string } = {}) {
  localStorage.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("http://127.0.0.1:3000/");
  const media = createMediaController({ wide: options.wide ?? true, coarse: options.coarse ?? false });
  if (options.platform !== undefined) {
    Object.defineProperty(navigator, "platform", { value: options.platform, configurable: true });
    Object.defineProperty(navigator, "userAgent", { value: options.platform, configurable: true });
  }
  const manifest = parseManifest(raw, hash);
  const fetchSpy = vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.endsWith("/manifest.json")) {
      return { json: async () => manifest } as Response;
    }
    return { json: async () => ({ offset: 0, entries: [] }) } as Response;
  });
  vi.stubGlobal("fetch", fetchSpy);
  const el = document.createElement("verso-overlay") as VersoOverlay;
  el.setAttribute("server", "http://127.0.0.1:4123");
  document.body.append(el);
  await vi.waitFor(() => {
    expect(el.shadowRoot?.querySelector("[data-panel]")?.innerHTML).toContain(manifest.title);
  });
  return { el, root: el.shadowRoot as ShadowRoot, media };
}

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

  it("renders the Help glyph without kbd and separates skip warnings from keyboard hints", async () => {
    const { root } = await mountOverlay({ wide: false, coarse: true, platform: "iPhone" });
    const helpBtn = root.querySelector<HTMLButtonElement>('[data-do="help"]');
    expect(helpBtn).not.toBeNull();
    expect(helpBtn?.querySelector("kbd")).toBeNull();
    expect(helpBtn?.textContent?.trim()).toBe("?");

    // Open first check (tagged "money", so skip blocks release)
    root.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    const warning = root.querySelector(".foot .foot-warning");
    expect(warning?.textContent).toBe("A skip here blocks the release");
    expect(root.querySelector(".foot .foot-hint")).toBeNull();

    // Open second check (no blocking tag)
    root.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    root.querySelector<HTMLButtonElement>('[data-do="go:1"]')?.click();
    expect(root.querySelector(".foot .foot-warning")).toBeNull();
    expect(root.querySelector(".foot .foot-hint")).not.toBeNull();
  });

  it("adapts launcher, Help view, and fail validation copy for macOS, Windows/Linux, and touch", async () => {
    // Windows/Linux
    const win = await mountOverlay({ wide: true, coarse: false, platform: "Win32" });
    expect(win.root.querySelector<HTMLElement>("[data-launcher]")?.title).toBe("Verso checklist (Alt+V)");
    expect(win.root.querySelector(".launcher-label")?.textContent).toBe("Verso AltV");
    win.root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    expect(win.root.querySelector(".help")?.textContent).toContain("AltV");
    expect(win.root.querySelector(".help")?.textContent).toContain("CtrlEnter");
    win.root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    win.root.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    win.root.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')?.click();
    expect(win.root.querySelector(".error")?.textContent).toBe("Say what is wrong, then press Ctrl+Enter or Fail.");
    win.el.remove();

    // macOS
    const mac = await mountOverlay({ wide: true, coarse: false, platform: "MacIntel" });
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
    const touch = await mountOverlay({ wide: false, coarse: true, platform: "iPhone" });
    expect(touch.root.querySelector<HTMLElement>("[data-launcher]")?.title).toBe("Verso checklist");
    expect(touch.root.querySelector(".launcher-label")?.textContent).toBe("Verso");
    touch.root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    const touchHelp = touch.root.querySelector(".help")?.textContent ?? "";
    expect(touchHelp).toContain("Reviewing on touch");
    expect(touchHelp).not.toMatch(/[⌥⌘↵]/);
    touch.root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    touch.root.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    touch.root.querySelector<HTMLButtonElement>('[data-do="vote:fail"]')?.click();
    expect(touch.root.querySelector(".error")?.textContent).toBe("Say what is wrong, then tap Fail.");
  });

  it("rebuilds the drawer shell across the 768px breakpoint while preserving state and cleans up listeners", async () => {
    const { el, root, media } = await mountOverlay({ wide: true, coarse: false, platform: "Linux x86_64" });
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

    // Open Help and resize back above 768px -> preserves Help view and draft
    root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    expect(root.querySelector(".help")).not.toBeNull();
    media.wide.setMatches(true);
    expect(root.querySelector("ui-drawer-content")?.classList.contains("side")).toBe(true);
    expect(root.querySelector(".help")).not.toBeNull();

    // Leave Help -> draft note is still preserved
    root.querySelector<HTMLButtonElement>('[data-do="help"]')?.click();
    expect(root.querySelector<HTMLTextAreaElement>("textarea[data-note]")?.value).toBe("Draft note before resize");

    // Disconnecting unsubscribes both media-query listeners
    expect(media.wide.listeners.size).toBe(1);
    expect(media.coarse.listeners.size).toBe(1);
    el.remove();
    expect(media.wide.listeners.size).toBe(0);
    expect(media.coarse.listeners.size).toBe(0);
  });
});
