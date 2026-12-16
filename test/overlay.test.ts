// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ago, fill, hostAllowed, ringGradient, VersoOverlay } from "../src/overlay";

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

class MockEventSource extends EventTarget {
  static instances: MockEventSource[] = [];
  readonly url: string;
  closed = false;

  constructor(url: string) {
    super();
    this.url = url;
    MockEventSource.instances.push(this);
  }

  emit(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }

  close() {
    this.closed = true;
  }
}

const TEST_MANIFEST = {
  version: 1,
  id: "sse-test-v1",
  title: "SSE Test",
  app: "http://127.0.0.1:3000",
  evidence: {
    webhooks: { file: "app.log", match: "webhook (?<event>\\S+)", label: "Webhooks" },
    orders: { file: "app.log", match: "order (?<id>\\d+)", label: "Orders" },
  },
  items: [
    {
      id: "item.multi",
      title: "Multi-source check",
      tags: [],
      steps: ["Trigger action"],
      expect: "Both sources update",
      evidence: ["webhooks", "orders"],
      actions: [],
      hash: "h1",
    },
    {
      id: "item.single",
      title: "Single-source check",
      tags: [],
      steps: ["Trigger order"],
      expect: "Order updates",
      evidence: ["orders"],
      actions: [],
      hash: "h2",
    },
    {
      id: "item.none",
      title: "No-evidence check",
      tags: [],
      steps: ["Inspect page"],
      expect: "Looks good",
      evidence: [],
      actions: [],
      hash: "h3",
    },
  ],
};

async function flush() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe("VersoOverlay SSE lifecycle", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    MockEventSource.instances = [];
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setupOverlay(initialOffsets?: Record<string, number>, markResponseOffsets: Record<string, number> = { webhooks: 10, orders: 20 }) {
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL("http://127.0.0.1:3000/");
    if (!("showPopover" in HTMLElement.prototype)) {
      Object.defineProperty(HTMLElement.prototype, "showPopover", { value: () => {}, configurable: true });
      Object.defineProperty(HTMLElement.prototype, "hidePopover", { value: () => {}, configurable: true });
    }
    if (!customElements.get("verso-overlay")) {
      customElements.define("verso-overlay", VersoOverlay);
    }
    if (initialOffsets) {
      localStorage.setItem(
        `verso:${TEST_MANIFEST.id}`,
        JSON.stringify({ records: {}, vars: {}, offsets: initialOffsets, current: 0, detail: true }),
      );
    }
    vi.stubGlobal("EventSource", MockEventSource);
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) {
        return new Response(JSON.stringify(TEST_MANIFEST), { status: 200, headers: { "content-type": "application/json" } });
      }
      const match = url.match(/\/evidence\/([\w-]+)$/);
      if (match) {
        const offset = markResponseOffsets[match[1]] ?? 0;
        return new Response(JSON.stringify({ offset, entries: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const intervalSpy = vi.spyOn(globalThis, "setInterval");

    const el = document.createElement("verso-overlay") as VersoOverlay;
    el.setAttribute("server", "http://127.0.0.1:4870");
    document.body.append(el);
    return { el, fetchMock, intervalSpy };
  }

  it("opens one multiplexed EventSource without polling and handles snapshot, append, and reset", async () => {
    const { el, intervalSpy } = setupOverlay({ "item.multi:webhooks": 100, "item.multi:orders": 200 });
    await flush();

    expect(intervalSpy).not.toHaveBeenCalled();
    expect(MockEventSource.instances).toHaveLength(1);
    const stream = MockEventSource.instances[0];
    expect(stream.url).toBe("http://127.0.0.1:4870/evidence/stream?source=webhooks%3A100&source=orders%3A200");

    stream.emit("snapshot", { source: "orders", offset: 250, entries: [{ line: 0, text: "order 1", groups: { id: "1" } }] });
    stream.emit("append", { source: "orders", offset: 310, entries: [{ line: 1, text: "order 2", groups: { id: "2" } }] });

    const panel = el.shadowRoot?.querySelector("[data-evidence]");
    expect(panel?.textContent).toContain("1");
    expect(panel?.textContent).toContain("2");

    // Mark offsets in localStorage must remain immutable across snapshot/append/reset
    const saved = JSON.parse(localStorage.getItem(`verso:${TEST_MANIFEST.id}`) ?? "{}");
    expect(saved.offsets).toEqual({ "item.multi:webhooks": 100, "item.multi:orders": 200 });

    // Reset replaces stale entries without duplicating
    stream.emit("reset", { source: "orders", offset: 40, entries: [{ line: 0, text: "order 99", groups: { id: "99" } }] });
    expect(panel?.textContent).toContain("99");
    expect(panel?.textContent).not.toContain("order 1");
    const orderItems = [...(el.shadowRoot?.querySelectorAll("[data-evidence] .source:nth-child(2) li") ?? [])].map((li) => li.textContent);
    expect(orderItems).toEqual(["99"]);
  });

  it("closes previous EventSource when switching items via go and opens none for no-evidence items", async () => {
    const { el } = setupOverlay({
      "item.multi:webhooks": 10,
      "item.multi:orders": 20,
      "item.single:orders": 50,
    });
    await flush();
    expect(MockEventSource.instances).toHaveLength(1);
    const firstStream = MockEventSource.instances[0];

    // Switch to item 1 (single evidence source) via back + row click
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:1"]')?.click();
    await flush();

    expect(firstStream.closed).toBe(true);
    expect(MockEventSource.instances).toHaveLength(2);
    const secondStream = MockEventSource.instances[1];
    expect(secondStream.closed).toBe(false);
    expect(secondStream.url).toBe("http://127.0.0.1:4870/evidence/stream?source=orders%3A50");

    // Switch to item 2 (no evidence sources)
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:2"]')?.click();
    await flush();

    expect(secondStream.closed).toBe(true);
    expect(MockEventSource.instances).toHaveLength(2);
  });

  it("updates saved mark offsets, clears displayed entries, and reconnects on Clear (markEvidence)", async () => {
    const { el } = setupOverlay(
      { "item.multi:webhooks": 10, "item.multi:orders": 20 },
      { webhooks: 500, orders: 600 },
    );
    await flush();
    const firstStream = MockEventSource.instances[0];
    firstStream.emit("snapshot", { source: "orders", offset: 600, entries: [{ line: 0, text: "order 7", groups: { id: "7" } }] });
    expect(el.shadowRoot?.querySelector("[data-evidence]")?.textContent).toContain("7");

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="mark"]')?.click();
    await flush();

    expect(firstStream.closed).toBe(true);
    expect(MockEventSource.instances).toHaveLength(2);
    expect(MockEventSource.instances[1].url).toBe(
      "http://127.0.0.1:4870/evidence/stream?source=webhooks%3A500&source=orders%3A600",
    );
    const saved = JSON.parse(localStorage.getItem(`verso:${TEST_MANIFEST.id}`) ?? "{}");
    expect(saved.offsets).toEqual({ "item.multi:webhooks": 500, "item.multi:orders": 600 });
    expect(el.shadowRoot?.querySelector("[data-evidence]")?.textContent).toContain("Waiting for the app");
  });

  it("closes the active EventSource on disconnectedCallback", async () => {
    const { el } = setupOverlay({ "item.multi:webhooks": 10, "item.multi:orders": 20 });
    await flush();
    expect(MockEventSource.instances).toHaveLength(1);
    const stream = MockEventSource.instances[0];
    expect(stream.closed).toBe(false);

    el.remove();
    expect(stream.closed).toBe(true);
  });
});

