// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ago, fill, hostAllowed, loadPrefs, PREFS_KEY, ringGradient, savePrefs } from "../src/overlay";

describe("the overlay", () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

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
});
