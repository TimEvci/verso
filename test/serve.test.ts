import { appendFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  createVersoServer,
  MAX_EVIDENCE_LINE_LENGTH,
  MAX_RESULTS_BYTES,
  readEvidence,
  resolveResultsFile,
} from "../src/serve";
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

  it("rejects nested-quantifier evidence regexes without stalling concurrent requests", async () => {
    const redosDir = mkdtempSync(path.join(tmpdir(), "verso-redos-"));
    const redosManifest = structuredClone(raw);
    redosManifest.evidence.emails.match = "^(a+)+$";
    writeFileSync(path.join(redosDir, "checklist.yaml"), stringify(redosManifest));
    writeFileSync(path.join(redosDir, "app.log"), `${"a".repeat(25)}!\n`);
    const redosServer = createVersoServer({
      manifestFile: path.join(redosDir, "checklist.yaml"),
      resultsDir: path.join(redosDir, "results"),
    });
    await new Promise<void>((resolve) => redosServer.listen(0, "127.0.0.1", resolve));
    const redosBase = `http://127.0.0.1:${(redosServer.address() as AddressInfo).port}`;
    try {
      const t0 = performance.now();
      const evidencePromise = fetch(`${redosBase}/evidence/emails?offset=0`);
      await new Promise((r) => setTimeout(r, 20));
      const tConcurrentStart = performance.now();
      const manifestRes = await fetch(`${redosBase}/manifest.json`);
      const concurrentMs = performance.now() - tConcurrentStart;
      const evidenceRes = await evidencePromise;
      const evidenceMs = performance.now() - t0;

      expect(evidenceRes.status).toBe(500);
      expect(manifestRes.status).toBe(500);
      expect(evidenceMs).toBeLessThan(500);
      expect(concurrentMs).toBeLessThan(200);
    } finally {
      redosServer.close();
    }
  });

  it("truncates evidence lines longer than MAX_EVIDENCE_LINE_LENGTH before matching", async () => {
    const longLog = path.join(dir, "long.log");
    const longLine = `PREFIX_OK ${"x".repeat(MAX_EVIDENCE_LINE_LENGTH)} SUFFIX_TOO_FAR\n`;
    writeFileSync(longLog, longLine);

    const prefixResult = await readEvidence(longLog, "PREFIX_OK", 0);
    expect(prefixResult.entries).toHaveLength(1);

    const suffixResult = await readEvidence(longLog, "SUFFIX_TOO_FAR", 0);
    expect(suffixResult.entries).toHaveLength(0);

    await expect(readEvidence(longLog, "^(a+)+$", 0)).rejects.toThrow(/unsafe regular expression/);
  });

  it("rejects oversized POST /results payloads with 413 and writes no file", async () => {
    const isolatedDir = mkdtempSync(path.join(tmpdir(), "verso-large-"));
    const resultsDir = path.join(isolatedDir, "results");
    writeFileSync(path.join(isolatedDir, "checklist.yaml"), stringify(raw));
    const isolatedServer = createVersoServer({
      manifestFile: path.join(isolatedDir, "checklist.yaml"),
      resultsDir,
    });
    await new Promise<void>((resolve) => isolatedServer.listen(0, "127.0.0.1", resolve));
    const isolatedBase = `http://127.0.0.1:${(isolatedServer.address() as AddressInfo).port}`;
    try {
      const postRes = await fetch(`${isolatedBase}/results`, {
        method: "POST",
        headers: { origin: app, "content-type": "text/markdown" },
        body: "x".repeat(12 * 1024 * 1024),
      });
      expect(postRes.status).toBe(413);
      expect(existsSync(path.join(resultsDir, `${raw.id}.md`))).toBe(false);
    } finally {
      isolatedServer.close();
    }
  });

  it("rejects oversized chunked UTF-8 POST /results streams with 413 and writes no file", async () => {
    const isolatedDir = mkdtempSync(path.join(tmpdir(), "verso-chunked-"));
    const resultsDir = path.join(isolatedDir, "results");
    writeFileSync(path.join(isolatedDir, "checklist.yaml"), stringify(raw));
    const isolatedServer = createVersoServer({
      manifestFile: path.join(isolatedDir, "checklist.yaml"),
      resultsDir,
    });
    await new Promise<void>((resolve) => isolatedServer.listen(0, "127.0.0.1", resolve));
    const isolatedBase = `http://127.0.0.1:${(isolatedServer.address() as AddressInfo).port}`;
    try {
      // Each "😀" is 4 UTF-8 bytes; 300_000 chars = 1,200,000 bytes > MAX_RESULTS_BYTES (1 MiB)
      const chunk = new TextEncoder().encode("😀".repeat(10_000)); // 40,000 bytes
      const chunkCount = Math.ceil((MAX_RESULTS_BYTES + 1) / chunk.byteLength) + 1;
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= chunkCount) {
            controller.close();
            return;
          }
          sent++;
          controller.enqueue(chunk);
        },
      });
      const postRes = await fetch(`${isolatedBase}/results`, {
        method: "POST",
        headers: { origin: app, "content-type": "text/markdown" },
        body: stream,
        // @ts-expect-error Node fetch requires duplex for streaming request bodies
        duplex: "half",
      });
      expect(postRes.status).toBe(413);
      expect(existsSync(path.join(resultsDir, `${raw.id}.md`))).toBe(false);
    } finally {
      isolatedServer.close();
    }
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
