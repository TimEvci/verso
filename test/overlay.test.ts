// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Manifest } from "../src/manifest";
import { ago, fill, hostAllowed, POLL_BASE_MS, ringGradient, VersoOverlay } from "../src/overlay";

const SERVER = "http://127.0.0.1:4870";

function makeManifest(app = location.origin): Manifest {
  return {
    version: 1,
    id: "test-checklist",
    title: "Release check",
    app,
    evidence: {
      emails: { file: "app.log", match: "Sending Email to: (?<to>\\S+)", label: "Emails" },
      webhooks: { file: "hooks.log", match: "Hook (?<id>\\S+)", label: "Webhooks" },
    },
    items: [
      {
        id: "invoices.recipients.send",
        title: "Extra recipients get the invoice",
        tags: ["money"],
        setup: { id: "setup", label: "Create the start state", run: "" },
        steps: ["Open {{start}} for {{brand}}"],
        expect: "Two emails",
        evidence: ["emails"],
        actions: [{ id: "resend", label: "Resend", run: "" }],
        hash: "h1",
      },
      {
        id: "campaigns.unarchive.reconcile",
        title: "Unarchive releases payouts",
        tags: [],
        setup: { id: "setup", label: "Create campaign", run: "" },
        steps: ["Unarchive"],
        expect: "Released",
        evidence: ["webhooks"],
        actions: [],
        hash: "h2",
      },
    ],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  const raw = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    text: async () => raw,
    json: async () => body,
  } as Response;
}

async function flushMicrotasks(ticks = 12) {
  for (let i = 0; i < ticks; i++) await Promise.resolve();
}

function mountOverlay(): VersoOverlay {
  if (!customElements.get("verso-overlay")) customElements.define("verso-overlay", VersoOverlay);
  const el = document.createElement("verso-overlay") as VersoOverlay;
  el.setAttribute("server", SERVER);
  document.body.append(el);
  return el;
}

describe("the overlay", () => {
  beforeEach(() => {
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL("http://127.0.0.1:3000/dashboard");
    if (typeof HTMLElement.prototype.showPopover !== "function") {
      HTMLElement.prototype.showPopover = () => {};
      HTMLElement.prototype.hidePopover = () => {};
    }
    localStorage.clear();
    document.body.innerHTML = "";
    Object.defineProperty(document, "hidden", {
      value: false,
      configurable: true,
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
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

  it("renders a startup error banner with a working Retry button when /manifest.json fails", async () => {
    let manifestAttempts = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) {
        manifestAttempts += 1;
        if (manifestAttempts === 1) return jsonResponse({ error: "manifest: broken yaml" }, 500);
        return jsonResponse(makeManifest());
      }
      if (url.includes("/evidence/")) return jsonResponse({ offset: 0, entries: [] });
      return jsonResponse({ error: "unexpected" }, 404);
    });

    const el = mountOverlay();
    await flushMicrotasks();

    const alert = el.shadowRoot?.querySelector<HTMLElement>('[role="alert"]');
    expect(alert?.textContent).toContain("manifest: broken yaml");
    const retry = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="retry-startup"]');
    expect(retry).toBeTruthy();

    retry?.click();
    await flushMicrotasks();

    expect(el.shadowRoot?.querySelector(".title")?.textContent).toBe("Release check");
    expect(el.shadowRoot?.querySelector('[data-do="retry-startup"]')).toBeNull();
  });

  it("displays an origin mismatch explanation instead of exiting silently", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => jsonResponse(makeManifest("http://localhost:4000")));

    const el = mountOverlay();
    await flushMicrotasks();

    const alert = el.shadowRoot?.querySelector<HTMLElement>('[role="alert"]');
    expect(alert?.textContent).toContain("http://localhost:4000");
    expect(alert?.textContent).toContain("http://127.0.0.1:3000");
    expect(el.shadowRoot?.querySelector('[data-do="retry-startup"]')).toBeTruthy();
  });

  it("shows errors in both list view and detail view on failed save or clipboard write, never 'Results saved to undefined'", async () => {
    let resolveSave!: (res: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) return jsonResponse(makeManifest());
      if (url.includes("/evidence/")) return jsonResponse({ offset: 0, entries: [] });
      if (url.endsWith("/results")) {
        return await new Promise<Response>((resolve) => {
          resolveSave = resolve;
        });
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("Clipboard permission denied")) },
      configurable: true,
    });

    const el = mountOverlay();
    await flushMicrotasks();

    // List view: Save button shows busy state while in flight, then error banner on 403
    const listSave = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="save"]');
    listSave?.click();
    await flushMicrotasks(2);
    expect(el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="save"]')?.disabled).toBe(true);
    expect(el.shadowRoot?.textContent).toContain("Saving");

    resolveSave(jsonResponse({ error: "Only http://127.0.0.1:3000 may run commands" }, 403));
    await flushMicrotasks();

    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Only http://127.0.0.1:3000 may run commands");
    expect(el.shadowRoot?.textContent).not.toContain("Results saved to undefined");

    // List view: Copy clipboard failure
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="copy"]')?.click();
    await flushMicrotasks();
    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Clipboard permission denied");

    // Detail view: Save 500 error
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    await flushMicrotasks();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="save"]')?.click();
    await flushMicrotasks(2);
    resolveSave(jsonResponse({ error: "Disk full" }, 500));
    await flushMicrotasks();

    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Disk full");
    expect(el.shadowRoot?.textContent).not.toContain("Results saved to undefined");
  });

  it("displays HTTP 403/404 { error } payloads and timeout errors from runCommand without crashing", async () => {
    let runStep = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) return jsonResponse(makeManifest());
      if (url.includes("/evidence/")) return jsonResponse({ offset: 0, entries: [] });
      if (url.includes("/run/")) {
        runStep += 1;
        if (runStep === 1) return jsonResponse({ error: "Only http://127.0.0.1:3000 may run commands" }, 403);
        if (runStep === 2) return jsonResponse({ error: "No such command in the manifest" }, 404);
        return jsonResponse({ code: null, stdout: "", stderr: "", timedOut: true, error: "Command timed out after 180s" }, 500);
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });

    const el = mountOverlay();
    await flushMicrotasks();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    await flushMicrotasks();

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="action:resend"]')?.click();
    await flushMicrotasks();
    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Only http://127.0.0.1:3000 may run commands");

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="action:resend"]')?.click();
    await flushMicrotasks();
    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("No such command in the manifest");

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="action:resend"]')?.click();
    await flushMicrotasks();
    expect(el.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Command timed out after 180s");
  });

  it("accepts start-only setup JSON and binds setup results and evidence offsets to the originating item across switches", async () => {
    let resolveSetup!: (res: Response) => void;
    const markedSources: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) return jsonResponse(makeManifest());
      if (url.endsWith("/evidence/emails")) {
        markedSources.push("emails");
        return jsonResponse({ offset: 42, entries: [] });
      }
      if (url.endsWith("/evidence/webhooks")) {
        markedSources.push("webhooks");
        return jsonResponse({ offset: 7, entries: [] });
      }
      if (url.includes("/evidence/")) return jsonResponse({ offset: 42, entries: [] });
      if (url.endsWith("/run/invoices.recipients.send/setup")) {
        return await new Promise<Response>((resolve) => {
          resolveSetup = resolve;
        });
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });

    const el = mountOverlay();
    await flushMicrotasks();
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    await flushMicrotasks();
    markedSources.length = 0;

    // Start setup on item 0
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="setup:setup"]')?.click();
    await flushMicrotasks(2);

    // Switch to item 1 while setup is still running
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="back"]')?.click();
    await flushMicrotasks(2);
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:1"]')?.click();
    await flushMicrotasks();
    markedSources.length = 0;

    // Resolve item 0 setup with start-only JSON (no vars)
    resolveSetup(jsonResponse({ code: 0, stdout: '{"start":"/preview"}\n', stderr: "", json: { start: "/preview" } }));
    await flushMicrotasks();

    const saved = JSON.parse(localStorage.getItem("verso:test-checklist") ?? "{}");
    expect(saved.vars["invoices.recipients.send"]).toEqual({ start: "/preview" });
    expect(saved.vars["campaigns.unarchive.reconcile"]).toBeUndefined();
    expect(saved.offsets["invoices.recipients.send:emails"]).toBe(42);
    expect(markedSources).toEqual(["emails"]);
  });

  it("pauses evidence polling when folded or hidden, backs off on error, never overlaps in-flight requests, and recovers on Retry", async () => {
    vi.useFakeTimers();
    let failEvidence = false;
    let evidenceCalls = 0;
    let pendingResolve!: (res: Response) => void;
    let holdNextEvidence = false;

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/manifest.json")) return Promise.resolve(jsonResponse(makeManifest()));
      if (url.includes("/evidence/emails")) {
        evidenceCalls += 1;
        if (holdNextEvidence) {
          holdNextEvidence = false;
          return new Promise<Response>((resolve) => {
            pendingResolve = resolve;
          });
        }
        if (failEvidence) return Promise.reject(new Error("Connection refused"));
        if (!url.includes("offset=")) return Promise.resolve(jsonResponse({ offset: 10, entries: [] }));
        return Promise.resolve(
          jsonResponse({ offset: 20, entries: [{ text: "Sending Email to: alice", groups: { to: "alice" } }] }),
        );
      }
      return Promise.resolve(jsonResponse({ error: "unexpected" }, 404));
    });

    const el = mountOverlay();
    await flushMicrotasks(10);
    // Open detail view for item 0
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="go:0"]')?.click();
    await flushMicrotasks(10);

    // 1. In-flight guard: hold a poll request and advance time; no overlapping fetch occurs
    const callsBeforeHold = evidenceCalls;
    holdNextEvidence = true;
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS);
    expect(evidenceCalls).toBe(callsBeforeHold + 1);
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS * 3);
    expect(evidenceCalls).toBe(callsBeforeHold + 1);
    pendingResolve?.(jsonResponse({ offset: 20, entries: [] }));
    await flushMicrotasks(10);

    // 2. Failure -> disconnected UI replaces "Waiting for the app", and exponential backoff applies (4000ms after 1st fail)
    failEvidence = true;
    const callsBeforeFail = evidenceCalls;
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS);
    await flushMicrotasks(10);
    expect(evidenceCalls).toBe(callsBeforeFail + 1);
    const evidencePanel = el.shadowRoot?.querySelector("[data-evidence]");
    expect(evidencePanel?.textContent).toContain("Disconnected");
    expect(evidencePanel?.textContent).toContain("Connection refused");
    expect(evidencePanel?.textContent).not.toContain("Waiting for the app");
    expect(evidencePanel?.querySelector('[data-do="retry-evidence"]')).toBeTruthy();

    // After 2000ms (base interval), should NOT have polled yet because backoff is 4000ms
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS);
    expect(evidenceCalls).toBe(callsBeforeFail + 1);
    // After another 2000ms (total 4000ms), backoff fires
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS);
    await flushMicrotasks(10);
    expect(evidenceCalls).toBe(callsBeforeFail + 2);

    // 3. Clicking Retry recovers immediately when server returns
    failEvidence = false;
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-do="retry-evidence"]')?.click();
    await flushMicrotasks(10);
    expect(el.shadowRoot?.querySelector("[data-evidence]")?.textContent).toContain("alice");
    expect(el.shadowRoot?.querySelector("[data-evidence]")?.textContent).not.toContain("Disconnected");

    // 4. Pausing when document.hidden is true
    const callsBeforeHidden = evidenceCalls;
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS * 5);
    expect(evidenceCalls).toBe(callsBeforeHidden);

    // Resuming when document becomes visible
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks(10);
    expect(evidenceCalls).toBeGreaterThan(callsBeforeHidden);

    // 5. Pausing when drawer is folded
    const callsBeforeFold = evidenceCalls;
    el.shadowRoot?.querySelector("ui-drawer")?.dispatchEvent(new CustomEvent("openchange", { detail: { value: false } }));
    await vi.advanceTimersByTimeAsync(POLL_BASE_MS * 5);
    expect(evidenceCalls).toBe(callsBeforeFold);
  });
});
