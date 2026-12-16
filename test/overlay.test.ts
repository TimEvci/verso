// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseManifest } from "../src/manifest";
import { ago, fill, hostAllowed, mount, ringGradient, type VersoOverlay } from "../src/overlay";
import { hash, raw } from "./fixtures";

describe("the overlay", () => {
  afterEach(() => {
    document.querySelector("verso-overlay")?.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  async function mountOverlay() {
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

  it("renders help as a focusable region, manages focus transitions, and does not block arrow keys", async () => {
    const overlay = await mountOverlay();
    const root = overlay.shadowRoot as ShadowRoot;

    const helpButton = root.querySelector<HTMLButtonElement>('button[data-do="help"]')!;
    helpButton.click();

    const help = root.querySelector<HTMLElement>("section.help[data-help]");
    expect(help).toBeTruthy();
    expect(help?.getAttribute("tabindex")).toBe("0");
    expect(help?.getAttribute("aria-label")).toBe("Keyboard shortcuts");
    expect(root.activeElement).toBe(help);

    const arrowDown = new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true, composed: true, cancelable: true });
    help!.dispatchEvent(arrowDown);
    expect(arrowDown.defaultPrevented).toBe(false);

    // Background re-render keeps focus on the help region.
    (overlay as unknown as { render(): void }).render();
    expect(root.activeElement).toBe(root.querySelector("section.help[data-help]"));

    // Escape closes help and restores focus to the current row.
    const escape = new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, composed: true, cancelable: true });
    root.querySelector("section.help[data-help]")!.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(root.querySelector("section.help")).toBeNull();
    expect(root.activeElement).toBe(root.querySelector('[data-row="0"]'));

    // ? toggles help open and closed, restoring focus on close.
    const openHelp = new KeyboardEvent("keydown", { key: "?", code: "Slash", shiftKey: true, bubbles: true, composed: true, cancelable: true });
    root.querySelector('[data-row="0"]')!.dispatchEvent(openHelp);
    expect(openHelp.defaultPrevented).toBe(true);
    expect(root.activeElement).toBe(root.querySelector("section.help[data-help]"));

    const closeHelp = new KeyboardEvent("keydown", { key: "?", code: "Slash", shiftKey: true, bubbles: true, composed: true, cancelable: true });
    root.querySelector("section.help[data-help]")!.dispatchEvent(closeHelp);
    expect(closeHelp.defaultPrevented).toBe(true);
    expect(root.querySelector("section.help")).toBeNull();
    expect(root.activeElement).toBe(root.querySelector('[data-row="0"]'));

    // Opening help from detail view and closing via Escape restores focus to [data-detail].
    root.querySelector<HTMLButtonElement>('[data-row="0"]')!.click();
    expect(root.activeElement).toBe(root.querySelector("[data-detail]"));
    root.querySelector("[data-detail]")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "?", code: "Slash", shiftKey: true, bubbles: true, composed: true, cancelable: true }),
    );
    expect(root.activeElement).toBe(root.querySelector("section.help[data-help]"));
    root.querySelector("section.help[data-help]")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, composed: true, cancelable: true }),
    );
    expect(root.activeElement).toBe(root.querySelector("[data-detail]"));
  });
});
