// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Manifest } from "../src/manifest";
import { ago, fill, hostAllowed, nextOpenIndex, ringGradient, safeNavUrl, VersoOverlay } from "../src/overlay";

const SERVER = "http://127.0.0.1:4173";

function makeManifest(): Manifest {
  return {
    version: 1,
    id: "example-v1",
    title: "Example shop v1",
    repo: "owner/shop",
    app: "http://127.0.0.1:3000",
    cwd: ".",
    evidence: {
      orders: { label: "Orders the shop placed", file: "shop.log", match: "order placed: (?<order>\\d+) total=(?<total>\\S+)" },
      webhooks: { label: "Payment webhooks received", file: "shop.log", match: "webhook (?<event>payment\\.[a-z_]+) for order (?<order>\\d+)" },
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
        id: "checkout.webhook.redelivery",
        hash: "h2",
        title: "A redelivered payment webhook changes nothing",
        tags: ["money"],
        start: "/orders/42",
        steps: ["Check webhook."],
        expect: "One webhook.",
        evidence: ["webhooks", "orders"],
        actions: [],
      },
      {
        id: "orders.list.empty-state",
        hash: "h3",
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

  it("finds the next open check after the current index and wraps around", () => {
    const manifest = makeManifest();
    const pass = (hash: string) => ({ vote: "pass" as const, hash, at: "2026-12-16T12:00:00Z" });
    expect(nextOpenIndex(manifest, { "orders.list.empty-state": pass("h3"), "checkout.webhook.redelivery": pass("h2") }, 2)).toBe(0);
    expect(nextOpenIndex(manifest, { "checkout.coupon.applied": pass("h1") }, 0)).toBe(1);
    expect(
      nextOpenIndex(
        manifest,
        {
          "checkout.coupon.applied": pass("h1"),
          "checkout.webhook.redelivery": pass("h2"),
          "orders.list.empty-state": pass("h3"),
        },
        1,
      ),
    ).toBe(-1);
  });
});

describe("VersoOverlay behavior", () => {
  let manifest: Manifest;
  let evidenceBySource: Record<string, Array<{ text: string; groups: Record<string, string> }>>;
  let runResponse: { code: number; stdout: string; stderr: string; json?: { vars?: Record<string, string>; start?: string } };
  let assignSpy: ReturnType<typeof vi.fn<(url: string | URL) => void>>;

  beforeEach(() => {
    manifest = makeManifest();
    evidenceBySource = { orders: [], webhooks: [] };
    runResponse = { code: 0, stdout: "", stderr: "" };
    localStorage.clear();
    document.body.innerHTML = "";
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("http://127.0.0.1:3000/");
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    assignSpy = vi.fn<(url: string | URL) => void>();
    vi.spyOn(window.location, "assign").mockImplementation(assignSpy);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/manifest.json")) {
          return { json: async () => manifest };
        }
        if (url.includes("/evidence/")) {
          const pathPart = url.split("/evidence/")[1] ?? "";
          const [source, query] = pathPart.split("?");
          if (query?.includes("offset=")) {
            return { json: async () => ({ entries: evidenceBySource[source] ?? [] }) };
          }
          return { json: async () => ({ offset: 0 }) };
        }
        if (url.includes("/run/")) {
          return { json: async () => runResponse };
        }
        if (url.endsWith("/results")) {
          return { json: async () => ({ file: "results/example.md" }) };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
    if (!("showPopover" in HTMLElement.prototype)) {
      Object.defineProperty(HTMLElement.prototype, "showPopover", { configurable: true, value: () => {} });
      Object.defineProperty(HTMLElement.prototype, "hidePopover", { configurable: true, value: () => {} });
    }
    if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  async function mountOverlay(): Promise<VersoOverlay> {
    const el = document.createElement("verso-overlay") as VersoOverlay;
    el.setAttribute("server", SERVER);
    document.body.append(el);
    await flush();
    return el;
  }

  it("wraps to index 0 when voting on the last item while item 0 is still open, and returns to listView on the final open vote", async () => {
    localStorage.setItem(
      "verso:example-v1",
      JSON.stringify({
        records: {
          "checkout.webhook.redelivery": { vote: "pass", hash: "h2", at: "2026-12-16T12:00:00Z" },
        },
        vars: {},
        offsets: { "checkout.coupon.applied:orders": 0 },
        current: 2,
        detail: true,
      }),
    );

    const el = await mountOverlay();
    const root = el.shadowRoot!;
    expect(root.querySelector(".item-title")?.textContent).toBe("The order list explains an empty state");

    root.querySelector<HTMLButtonElement>('[data-do="vote:pass"]')!.click();
    await flush();

    expect(root.querySelector("[data-detail]")).not.toBeNull();
    expect(root.querySelector(".item-title")?.textContent).toBe("A coupon lowers the order total once");

    root.querySelector<HTMLButtonElement>('[data-do="vote:pass"]')!.click();
    await flush();

    expect(root.querySelector("[data-detail]")).toBeNull();
    expect(root.querySelector("ul.list")).not.toBeNull();
    const saveBtn = root.querySelector<HTMLButtonElement>('.finished [data-do="save"]');
    expect(saveBtn).not.toBeNull();
    expect(root.activeElement).toBe(saveBtn);

    root.querySelector<HTMLButtonElement>('[data-do="go:0"]')!.click();
    await flush();

    expect(root.querySelector("[data-detail]")).not.toBeNull();
    expect(root.querySelector('.detail .finished.compact [data-do="save"]')).not.toBeNull();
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

    const first = await mountOverlay();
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
    const second = await mountOverlay();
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

  it("renders named capture groups with escaped labels and falls back to entry text", async () => {
    evidenceBySource = {
      orders: [
        { text: "order placed: 42 total=9.00", groups: { order: "42", total: "9.00" } },
        { text: "raw <line>", groups: {} },
      ],
      webhooks: [{ text: "webhook payment.succeeded for order 42", groups: { event: "payment.succeeded", order: "42" } }],
    };
    localStorage.setItem(
      "verso:example-v1",
      JSON.stringify({
        records: {},
        vars: {},
        offsets: { "checkout.webhook.redelivery:webhooks": 0, "checkout.webhook.redelivery:orders": 0 },
        current: 1,
        detail: true,
      }),
    );

    const el = await mountOverlay();
    const root = el.shadowRoot!;
    const rows = Array.from(root.querySelectorAll("[data-evidence] li")).map((li) => li.textContent?.trim());
    expect(rows).toEqual(["event: payment.succeeded order: 42", "order: 42 total: 9.00", "raw <line>"]);
    expect(root.querySelector("[data-evidence]")!.innerHTML).toContain("raw &lt;line&gt;");
    expect(root.querySelector("[data-evidence] line")).toBeNull();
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
    const el = await mountOverlay();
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

    runResponse = { code: 0, stdout: "", stderr: "", json: { start: "/cart/42", vars: { brand: "SecretBrand", coupon: "WELCOME10" } } };
    root.querySelector<HTMLButtonElement>('[data-do="setup:setup"]')!.click();
    await flush();

    expect(root.querySelector(".start-sub")?.textContent).toBe("/cart/42");
    expect(root.querySelector(".start-sub")?.textContent).not.toContain("SecretBrand");
    expect(root.querySelector('.start a[data-nav][href="/cart/42"]')).not.toBeNull();
  });
});
