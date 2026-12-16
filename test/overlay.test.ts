// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Manifest } from "../src/manifest";
import { ago, fill, hostAllowed, mount, ringGradient, safeNavUrl, VersoOverlay } from "../src/overlay";

const MANIFEST: Manifest = {
  version: 1,
  id: "test-a11y",
  title: "Release checks",
  app: "http://localhost:3000",
  repo: "TimEvci/verso",
  evidence: {},
  items: [
    {
      id: "checkout",
      title: "Checkout completes with a saved card",
      pr: 1,
      tags: ["money"],
      steps: ["Open cart"],
      expect: "Receipt shown",
      evidence: [],
      actions: [],
      hash: "h1",
    },
    {
      id: "login",
      title: "Magic link signs the user in",
      pr: 2,
      tags: ["auth"],
      steps: ["Request link"],
      expect: "Dashboard loads",
      evidence: [],
      actions: [],
      hash: "h2",
    },
    {
      id: "export",
      title: "Invoice history exports to CSV",
      tags: [],
      steps: ["Click export"],
      expect: "CSV downloads",
      evidence: [],
      actions: [],
      hash: "h3",
    },
  ],
};

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function collectText(node: Node, { includeSr }: { includeSr: boolean }): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as Element;
  if (el.getAttribute("aria-hidden") === "true") return "";
  if (!includeSr && el.classList.contains("sr")) return "";
  const parts: string[] = [];
  for (const child of el.childNodes) {
    const text = collectText(child, { includeSr });
    if (text) parts.push(text);
  }
  return parts.join(el.matches(".launcher, .row, .row-text") ? " " : "");
}

function accessibleName(el: Element): string {
  const ariaLabel = el.getAttribute("aria-label");
  if (ariaLabel) return normalize(ariaLabel);
  return normalize(collectText(el, { includeSr: true }));
}

function visibleText(el: Element): string {
  return normalize(collectText(el, { includeSr: false }));
}

async function mountOverlay(saved?: object): Promise<{ root: ShadowRoot; panel: HTMLElement }> {
  localStorage.clear();
  if (saved) localStorage.setItem(`verso:${MANIFEST.id}`, JSON.stringify(saved));
  Object.defineProperty(window, "location", {
    configurable: true,
    value: new URL(MANIFEST.app),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(MANIFEST), { status: 200, headers: { "Content-Type": "application/json" } })),
  );
  mount("http://127.0.0.1:4173");
  const host = document.querySelector("verso-overlay") as VersoOverlay;
  await vi.waitFor(() => {
    expect(host.shadowRoot?.querySelector("[data-launcher]")).not.toBeNull();
    const panel = host.shadowRoot?.querySelector<HTMLElement>("[data-panel]") ?? document.querySelector<HTMLElement>("[data-panel]");
    expect(panel?.querySelector("header.top")).not.toBeNull();
  });
  const root = host.shadowRoot as ShadowRoot;
  const panel = (root.querySelector<HTMLElement>("[data-panel]") ?? document.querySelector<HTMLElement>("[data-panel]"))!;
  return { root, panel };
}

afterEach(() => {
  document.querySelectorAll("verso-overlay").forEach((el) => el.remove());
  document.querySelectorAll("[data-ui-portal]").forEach((el) => el.remove());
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

  it("derives .launcher accessible name from visible text with .sr context and hidden keycaps", async () => {
    const { root } = await mountOverlay();
    const launcher = root.querySelector<HTMLButtonElement>("[data-launcher]")!;

    expect(launcher.hasAttribute("aria-label")).toBe(false);
    expect(launcher.getAttribute("aria-keyshortcuts")).toBe("Alt+V");

    const kbds = [...launcher.querySelectorAll("kbd")];
    expect(kbds.length).toBe(2);
    for (const keycap of kbds) expect(keycap.getAttribute("aria-hidden")).toBe("true");

    const name = accessibleName(launcher);
    const visible = visibleText(launcher);
    expect(visible).toContain("Verso");
    expect(visible).toContain("0/3");
    for (const token of visible.split(" ")) expect(name).toContain(token);
    expect(name).toContain("checklist");
    expect(name).toContain("checked");
  });

  it("derives .row accessible names from visible text and includes vote status via .sr", async () => {
    const now = new Date().toISOString();
    const { panel } = await mountOverlay({
      records: {
        checkout: { vote: "fail", note: "Card declined", at: now, hash: "h1" },
        login: { vote: "pass", at: now, hash: "h2" },
      },
      vars: {},
      offsets: {},
      current: 0,
    });

    const rows = [...panel.querySelectorAll<HTMLButtonElement>("button.row")];
    expect(rows).toHaveLength(3);

    for (const [index, row] of rows.entries()) {
      expect(row.hasAttribute("aria-label")).toBe(false);
      const keycap = row.querySelector("kbd");
      expect(keycap?.getAttribute("aria-hidden")).toBe("true");

      const name = accessibleName(row);
      const visible = visibleText(row);
      expect(name).toContain(visible);
      expect(name).toContain(MANIFEST.items[index]!.title);
    }

    expect(accessibleName(rows[0]!)).toContain("Card declined");
    expect(accessibleName(rows[0]!)).toContain("Failed");
    expect(accessibleName(rows[1]!)).toContain("Passed");
    expect(accessibleName(rows[2]!)).toContain("Open");
  });

  it("derives .back accessible name from visible progress text with .sr label and Escape shortcut", async () => {
    const { panel } = await mountOverlay({ records: {}, vars: {}, offsets: {}, current: 0, detail: true });
    const back = panel.querySelector<HTMLButtonElement>("button.back")!;

    expect(back.hasAttribute("aria-label")).toBe(false);
    expect(back.getAttribute("aria-keyshortcuts")).toBe("Escape");

    const name = accessibleName(back);
    const visible = visibleText(back);
    expect(visible).toBe("1 of 3");
    expect(name).toContain(visible);
    expect(name).toContain("Back to all checks");

    for (const keycap of panel.querySelectorAll(".vote kbd, .foot-actions kbd, .icon kbd")) {
      expect(keycap.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("keeps non-button shortcut <kbd> elements readable to assistive technology", async () => {
    const { panel } = await mountOverlay();
    const footerHintKbds = [...panel.querySelectorAll(".list-foot > span:first-child kbd")];
    expect(footerHintKbds.length).toBeGreaterThan(0);
    for (const keycap of footerHintKbds) {
      expect(keycap.hasAttribute("aria-hidden")).toBe(false);
    }
  });
});
