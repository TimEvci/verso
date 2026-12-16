// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseManifest } from "../src/manifest";
import { ago, fill, hostAllowed, ringGradient, VersoOverlay } from "../src/overlay";
import { castVote, type Records } from "../src/results";
import { hash, raw } from "./fixtures";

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
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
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
    expect(ago(new Date(now.getTime() - seconds * 1000).toISOString(), now)).toBe(text);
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
