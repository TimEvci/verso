import { appendFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, truncateSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { createVersoServer, readEvidence, resolveResultsFile } from "../src/serve";
import { raw } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "verso-"));
const log = path.join(dir, "app.log");
const server = createVersoServer({ manifestFile: path.join(dir, "checklist.yaml"), resultsDir: path.join(dir, "results") });
let base = "";
const app = "http://127.0.0.1:3000";

beforeAll(async () => {
  writeFileSync(path.join(dir, "checklist.yaml"), stringify(raw));
  writeFileSync(log, "boot\n");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("the Verso companion server", () => {
  it("serves the manifest without the commands it runs", async () => {
    const manifest = await (await fetch(`${base}/manifest.json`)).json();
    expect(manifest.items[0].setup).toEqual({ id: "setup", label: "Create the start state" });
    expect(JSON.stringify(manifest)).not.toContain("echo");
  });

  it("shows only evidence written after the mark", async () => {
    const { offset } = await (await fetch(`${base}/evidence/emails`)).json();
    appendFileSync(log, '{"message":"📧 Sending Email to: alice"}\nnoise\n{"message":"📧 Sending Email to: bob"}\n');
    const { entries } = await (await fetch(`${base}/evidence/emails?offset=${offset}`)).json();
    expect(entries.map((e: { groups: { to: string } }) => e.groups.to)).toEqual(["alice", "bob"]);
  });

  it("runs a declared command for the app's origin", async () => {
    const response = await fetch(`${base}/run/invoices.recipients.send/setup`, { method: "POST", headers: { origin: app } });
    expect(response.status).toBe(200);
    expect((await response.json()).json).toEqual({ start: "/a", vars: { brand: "B" } });
  });

  it("refuses a command from another origin", async () => {
    const response = await fetch(`${base}/run/invoices.recipients.send/resend`, { method: "POST", headers: { origin: "https://evil.test" } });
    expect(response.status).toBe(403);
  });

  it("refuses a command the manifest does not declare", async () => {
    const response = await fetch(`${base}/run/invoices.recipients.send/rm`, { method: "POST", headers: { origin: app } });
    expect(response.status).toBe(404);
  });

  it("saves the results file", async () => {
    const response = await fetch(`${base}/results`, { method: "POST", headers: { origin: app }, body: "## App v1\n" });
    expect(response.status).toBe(200);
    expect((await response.json()).file).toBe(path.join(dir, "results", "app-v1.md"));
  });

  it("never writes results outside resultsDir when a manifest has a traversal id", async () => {
    const isolated = mkdtempSync(path.join(tmpdir(), "verso-traversal-"));
    const resultsDir = path.join(isolated, "results");
    const manifestFile = path.join(isolated, "checklist.yaml");
    const traversal = structuredClone(raw);
    traversal.id = "../escaped-canary";
    writeFileSync(manifestFile, stringify(traversal));

    const testServer = createVersoServer({ manifestFile, resultsDir });
    await new Promise<void>((resolve) => testServer.listen(0, "127.0.0.1", resolve));
    try {
      const testBase = `http://127.0.0.1:${(testServer.address() as AddressInfo).port}`;
      const response = await fetch(`${testBase}/results`, {
        method: "POST",
        headers: { origin: app },
        body: "VERSO_TRAVERSAL_CANARY",
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(existsSync(path.join(isolated, "escaped-canary.md"))).toBe(false);
    } finally {
      testServer.close();
    }
  });
});

describe("resolveResultsFile", () => {
  const resultsDir = path.join(tmpdir(), "verso-results");

  it.each(["app-v1", "example-v1"])("resolves direct child for valid id %s", (id) => {
    expect(resolveResultsFile(resultsDir, id)).toBe(path.resolve(resultsDir, `${id}.md`));
  });

  it.each([
    "../escaped-canary",
    "a/b",
    "a\\b",
    "../verso-results-evil/canary",
    "/etc/passwd",
    "bad\0id",
    "",
  ])("rejects unsafe id %s", (id) => {
    expect(resolveResultsFile(resultsDir, id)).toBeNull();
  });
});

interface SseEvent {
  event: string;
  data: { source: string; offset: number; entries: { line: number; text: string; groups: Record<string, string> }[] };
}

async function openSse(url: string) {
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const queue: SseEvent[] = [];
  const waiters: ((ev: SseEvent) => void)[] = [];

  const pump = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let event = "message";
          let data = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          if (!data) continue;
          const parsed: SseEvent = { event, data: JSON.parse(data) };
          const waiter = waiters.shift();
          if (waiter) waiter(parsed);
          else queue.push(parsed);
        }
      }
    } catch {}
  })();

  const nextEvent = (timeoutMs = 2000): Promise<SseEvent> => {
    const queued = queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for SSE event after ${timeoutMs}ms`)), timeoutMs);
      waiters.push((ev) => {
        clearTimeout(timer);
        resolve(ev);
      });
    });
  };

  const close = async () => {
    controller.abort();
    try {
      await reader.cancel();
    } catch {}
    await pump;
  };

  return { response, nextEvent, close };
}

function activeWatcherCount() {
  return process.getActiveResourcesInfo().filter((r) => r === "FSWrap" || r === "FSEventWrap").length;
}

describe("evidence SSE stream", () => {
  const sseDir = mkdtempSync(path.join(tmpdir(), "verso-sse-"));
  const sharedLog = path.join(sseDir, "shop.log");
  const delayedLog = path.join(sseDir, "nested", "delayed.log");
  const sseManifest = {
    ...raw,
    id: "sse-v1",
    evidence: {
      orders: { file: "shop.log", match: "order placed: (?<order>\\d+)", label: "Orders" },
      webhooks: { file: "shop.log", match: "webhook (?<event>[a-z_.]+) for (?<order>\\d+)", label: "Webhooks" },
      delayed: { file: "nested/delayed.log", match: "ready: (?<id>\\w+)", label: "Delayed" },
    },
    items: [
      { ...raw.items[0], evidence: ["orders", "webhooks"] },
      { ...raw.items[1], evidence: ["delayed"] },
    ],
  };
  const sseServer = createVersoServer({
    manifestFile: path.join(sseDir, "checklist.yaml"),
    resultsDir: path.join(sseDir, "results"),
  });
  let sseBase = "";

  beforeAll(async () => {
    writeFileSync(path.join(sseDir, "checklist.yaml"), stringify(sseManifest));
    writeFileSync(sharedLog, "boot\n");
    await new Promise<void>((resolve) => sseServer.listen(0, "127.0.0.1", resolve));
    sseBase = `http://127.0.0.1:${(sseServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    sseServer.closeAllConnections?.();
    await new Promise<void>((resolve) => sseServer.close(() => resolve()));
  });

  it("validates query parameters and returns SSE + CORS headers", async () => {
    const missing = await fetch(`${sseBase}/evidence/stream`);
    expect(missing.status).toBe(400);

    const unknown = await fetch(`${sseBase}/evidence/stream?source=nope:0`);
    expect(unknown.status).toBe(404);

    const sse = await openSse(`${sseBase}/evidence/stream?source=orders:0`);
    expect(sse.response.status).toBe(200);
    expect(sse.response.headers.get("content-type")).toBe("text/event-stream");
    expect(sse.response.headers.get("access-control-allow-origin")).toBe(app);
    await sse.nextEvent();
    await sse.close();
  });

  it("streams initial snapshots for multiple sources and incremental appends with partial-line safety", async () => {
    writeFileSync(sharedLog, "order placed: 1\nwebhook payment.created for 1\n");
    const sse = await openSse(`${sseBase}/evidence/stream?source=orders:0&source=webhooks:0`);

    const snap1 = await sse.nextEvent();
    const snap2 = await sse.nextEvent();
    const snaps = Object.fromEntries([snap1, snap2].map((e) => [e.data.source, e]));
    expect(snaps.orders.event).toBe("snapshot");
    expect(snaps.orders.data.entries.map((e) => e.groups.order)).toEqual(["1"]);
    expect(snaps.webhooks.event).toBe("snapshot");
    expect(snaps.webhooks.data.entries.map((e) => e.groups.event)).toEqual(["payment.created"]);

    // Append a non-matching line and a partial matching line (without trailing newline)
    appendFileSync(sharedLog, "unrelated noise\norder placed: 2");
    await new Promise((r) => setTimeout(r, 80));
    // Complete the partial line with newline
    const start = performance.now();
    appendFileSync(sharedLog, "\n");
    const appendEv = await sse.nextEvent();
    const latencyMs = performance.now() - start;

    expect(appendEv.event).toBe("append");
    expect(appendEv.data.source).toBe("orders");
    expect(appendEv.data.entries.map((e) => e.groups.order)).toEqual(["2"]);
    expect(latencyMs).toBeLessThan(200);

    await sse.close();
  });

  it("emits reset when a watched log file is truncated", async () => {
    writeFileSync(sharedLog, "order placed: 10\norder placed: 11\norder placed: 12\n");
    const sse = await openSse(`${sseBase}/evidence/stream?source=orders:0`);
    const snap = await sse.nextEvent();
    expect(snap.event).toBe("snapshot");
    expect(snap.data.entries.map((e) => e.groups.order)).toEqual(["10", "11", "12"]);

    // Truncate to shorter content
    writeFileSync(sharedLog, "order placed: 99\n");
    const resetEv = await sse.nextEvent();
    expect(resetEv.event).toBe("reset");
    expect(resetEv.data.source).toBe("orders");
    expect(resetEv.data.entries.map((e) => e.groups.order)).toEqual(["99"]);

    // Truncate to 0 bytes
    truncateSync(sharedLog, 0);
    const emptyReset = await sse.nextEvent();
    expect(emptyReset.event).toBe("reset");
    expect(emptyReset.data.entries).toEqual([]);
    expect(emptyReset.data.offset).toBe(0);

    await sse.close();
  });

  it("emits reset when a watched log file is rotated/replaced with a larger file", async () => {
    writeFileSync(sharedLog, "order placed: 20\n");
    const sse = await openSse(`${sseBase}/evidence/stream?source=orders:0`);
    const snap = await sse.nextEvent();
    expect(snap.event).toBe("snapshot");
    expect(snap.data.entries.map((e) => e.groups.order)).toEqual(["20"]);

    // Rotate by renaming old file away and creating a larger new file at the same path
    renameSync(sharedLog, `${sharedLog}.1`);
    writeFileSync(sharedLog, "order placed: 21\norder placed: 22\norder placed: 23\n");

    let ev = await sse.nextEvent();
    // If watcher observed the brief disappearance before recreation, consume empty reset then next event
    if (ev.event === "reset" && ev.data.entries.length === 0) {
      ev = await sse.nextEvent();
      expect(ev.data.entries.map((e) => e.groups.order)).toEqual(["21", "22", "23"]);
    } else {
      expect(ev.event).toBe("reset");
      expect(ev.data.entries.map((e) => e.groups.order)).toEqual(["21", "22", "23"]);
    }

    // Subsequent appends on the new inode should still stream
    appendFileSync(sharedLog, "order placed: 24\n");
    const appendEv = await sse.nextEvent();
    expect(appendEv.event).toBe("append");
    expect(appendEv.data.entries.map((e) => e.groups.order)).toEqual(["24"]);

    await sse.close();
  });

  it("watches parent directory until a missing log file and its directory appear", async () => {
    const sse = await openSse(`${sseBase}/evidence/stream?source=delayed:0`);
    const snap = await sse.nextEvent();
    expect(snap.event).toBe("snapshot");
    expect(snap.data.source).toBe("delayed");
    expect(snap.data.entries).toEqual([]);

    mkdirSync(path.dirname(delayedLog), { recursive: true });
    await new Promise((r) => setTimeout(r, 30));
    writeFileSync(delayedLog, "ready: alpha\n");

    const ev = await sse.nextEvent();
    expect(ev.event).toBe("append");
    expect(ev.data.source).toBe("delayed");
    expect(ev.data.entries.map((e) => e.groups.id)).toEqual(["alpha"]);

    await sse.close();
  });

  it("closes all file watchers on client disconnect with zero leaked handles", async () => {
    await new Promise((r) => setTimeout(r, 50));
    const baseline = activeWatcherCount();
    const sse = await openSse(`${sseBase}/evidence/stream?source=orders:0&source=webhooks:0`);
    try {
      await sse.nextEvent();
      await sse.nextEvent();

      // Shared log path should create exactly 1 watcher for both sources
      expect(activeWatcherCount()).toBe(baseline + 1);
    } finally {
      await sse.close();
    }
    // Allow close event to propagate on server
    await new Promise((r) => setTimeout(r, 50));
    expect(activeWatcherCount()).toBe(baseline);
  });

  it("readEvidence detects truncation and advances cursor to last complete newline byte", async () => {
    const file = path.join(sseDir, "unit.log");
    writeFileSync(file, "order placed: 1\norder placed: 2");
    const first = await readEvidence(file, /order placed: (?<order>\d+)/, 0, { completeLinesOnly: true });
    expect(first.truncated).toBe(false);
    expect(first.entries.map((e) => e.groups.order)).toEqual(["1"]);
    expect(first.offset).toBe(Buffer.byteLength("order placed: 1\n"));

    appendFileSync(file, "\n");
    const second = await readEvidence(file, /order placed: (?<order>\d+)/, first.offset, { completeLinesOnly: true });
    expect(second.truncated).toBe(false);
    expect(second.entries.map((e) => e.groups.order)).toEqual(["2"]);
    expect(second.offset).toBe(Buffer.byteLength("order placed: 1\norder placed: 2\n"));
  });
});
