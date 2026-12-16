// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseManifest } from "../src/manifest";
import { ago, fill, hostAllowed, ringGradient, VersoOverlay } from "../src/overlay";
import { castVote } from "../src/results";
import { hash, raw } from "./fixtures";

if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);

const testManifest = parseManifest(
  {
    ...raw,
    items: [
      {
        id: "campaigns.unarchive.reconcile",
        title: "Unarchive releases payouts",
        steps: ["Unarchive"],
        expect: "Released",
      },
      {
        id: "invoices.recipients.send",
        title: "Extra recipients get the invoice",
        pr: 12,
        tags: ["money"],
        steps: ["Open invoice"],
        expect: "Two emails",
      },
      {
        id: "auth.session.rotate",
        title: "Session rotates on sign in",
        tags: ["auth"],
        steps: ["Sign in"],
        expect: "New session id",
      },
    ],
  },
  hash,
);

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function mountOverlay(saved?: { records?: ReturnType<typeof castVote>; current?: number; detail?: boolean }) {
  localStorage.clear();
  if (saved) {
    localStorage.setItem(
      `verso:${testManifest.id}`,
      JSON.stringify({ records: {}, vars: {}, offsets: {}, current: 0, ...saved }),
    );
  }
  const el = document.createElement("verso-overlay") as VersoOverlay;
  el.setAttribute("server", "http://127.0.0.1:4321");
  document.body.append(el);
  await flush();
  await flush();
  return { el, root: el.shadowRoot as ShadowRoot };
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

describe("VersoOverlay blocking skip guardrail and banner recovery", () => {
  beforeEach(() => {
    if (typeof HTMLElement.prototype.showPopover !== "function") {
      HTMLElement.prototype.showPopover = function () {};
      HTMLElement.prototype.hidePopover = function () {};
    }
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL("http://127.0.0.1:3000/");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/manifest.json")) return new Response(JSON.stringify(testManifest), { status: 200 });
        return new Response(JSON.stringify({ offset: 0, entries: [] }), { status: 200 });
      }),
    );
  });

  afterEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("blocks skipping a money check without a note, focuses the note field, and lets Cmd+Enter submit the skip", async () => {
    const { root } = await mountOverlay({ current: 1, detail: false });

    const row = root.querySelector<HTMLButtonElement>('[data-row="1"]') as HTMLButtonElement;
    row.focus();
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", bubbles: true, composed: true }));

    const note = root.querySelector<HTMLTextAreaElement>("textarea[data-note]");
    const error = root.querySelector<HTMLElement>(".error");
    expect(root.querySelector("[data-detail]")).not.toBeNull();
    expect(note).not.toBeNull();
    expect(root.activeElement).toBe(note);
    expect(note?.getAttribute("placeholder")).toBe("Note, needed to fail or skip");
    expect(error?.textContent).toContain("Skipping this check blocks the release");
    expect(root.querySelector(".foot-warn")?.textContent).toBe("A skip here blocks the release");
    expect(root.querySelector(".dock .foot-hint")).toBeNull();

    (note as HTMLTextAreaElement).value = "Stripe sandbox offline";
    note?.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    note?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", metaKey: true, bubbles: true, composed: true }));

    const saved = JSON.parse(localStorage.getItem(`verso:${testManifest.id}`) ?? "{}");
    expect(saved.records["invoices.recipients.send"]?.vote).toBe("skip");
    expect(saved.records["invoices.recipients.send"]?.note).toBe("Stripe sandbox offline");
  });

  it("renders plain checks with standard fail-only note placeholder and keyboard hint class", async () => {
    const { root } = await mountOverlay({ current: 0, detail: true });

    expect(root.querySelector<HTMLTextAreaElement>("textarea[data-note]")?.getAttribute("placeholder")).toBe("Note, needed to fail");
    expect(root.querySelector(".dock .foot-hint")).not.toBeNull();
    expect(root.querySelector(".dock .foot-warn")).toBeNull();
  });

  it("renders blocked fail state across all surfaces when blockedSkips > 0 and failed === 0, and Review blockers opens the first blocker", async () => {
    const now = new Date("2026-12-16T10:00:00Z");
    const [plain, money, auth] = testManifest.items as [
      (typeof testManifest.items)[0],
      (typeof testManifest.items)[0],
      (typeof testManifest.items)[0],
    ];
    let records = castVote({}, plain, "pass", undefined, now);
    records = castVote(records, money, "skip", "Stripe sandbox offline", now);
    records = castVote(records, auth, "pass", undefined, now);

    const { root } = await mountOverlay({ records, current: 0, detail: false });

    const launcher = root.querySelector<HTMLElement>("[data-launcher]") as HTMLElement;
    expect(launcher.className).toContain("launcher fail done");
    expect(launcher.querySelector(".ring-core")?.innerHTML).toContain("M4.8 4.8l4.4 4.4");

    const sub = root.querySelector<HTMLElement>(".sub") as HTMLElement;
    expect(sub.querySelector(".dot.fail")).not.toBeNull();
    expect(sub.textContent).toContain("1 blocking skip");

    const segments = root.querySelectorAll(".seg");
    expect(segments[0]?.className).toBe("seg pass");
    expect(segments[1]?.className).toBe("seg fail");
    expect(segments[2]?.className).toBe("seg pass");

    const blockedRow = root.querySelector<HTMLButtonElement>('[data-row="1"]') as HTMLButtonElement;
    expect(blockedRow.className).toContain("row fail");
    expect(blockedRow.querySelector(".status.fail")).not.toBeNull();
    expect(blockedRow.querySelector(".row-note")?.textContent).toContain("Blocks release · Stripe sandbox offline");

    const banner = root.querySelector<HTMLElement>(".finished") as HTMLElement;
    expect(banner.className).toBe("finished fail");
    expect(banner.querySelector(".status.fail")).not.toBeNull();
    expect(banner.querySelector("strong")?.textContent).toBe("Release blocked: 1 blocking skip");
    expect(banner.querySelector('[data-do="save"]')?.textContent).toContain("Save results");

    const reviewBtn = banner.querySelector<HTMLButtonElement>('[data-do="review-blockers"]') as HTMLButtonElement;
    expect(reviewBtn).not.toBeNull();
    expect(reviewBtn.textContent).toBe("Review blockers");
    reviewBtn.click();

    expect(root.querySelector(".item-title")?.textContent).toBe("Extra recipients get the invoice");
    const verdict = root.querySelector<HTMLElement>(".verdict") as HTMLElement;
    expect(verdict.className).toBe("verdict fail");
    expect(verdict.querySelector(".status.fail")).not.toBeNull();
    expect(verdict.textContent).toContain("Skipped · blocks release");
    expect(verdict.textContent).toContain("Stripe sandbox offline");
  });

  it("Review blockers opens the first failed item when it precedes a blocking skip", async () => {
    const now = new Date("2026-12-16T10:00:00Z");
    const [plain, money, auth] = testManifest.items as [
      (typeof testManifest.items)[0],
      (typeof testManifest.items)[0],
      (typeof testManifest.items)[0],
    ];
    let records = castVote({}, plain, "fail", "Payout stayed locked", now);
    records = castVote(records, money, "skip", "Stripe sandbox offline", now);
    records = castVote(records, auth, "pass", undefined, now);

    const { root } = await mountOverlay({ records, current: 2, detail: false });

    const banner = root.querySelector<HTMLElement>(".finished") as HTMLElement;
    expect(banner.querySelector("strong")?.textContent).toBe("Release blocked: 1 failed, 1 blocking skip");

    banner.querySelector<HTMLButtonElement>('[data-do="review-blockers"]')?.click();
    expect(root.querySelector(".item-title")?.textContent).toBe("Unarchive releases payouts");
  });
});
