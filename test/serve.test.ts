import * as childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { appendFileSync, existsSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import http, { request as httpRequest } from "node:http";
import { type AddressInfo, createConnection } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import * as manifestModule from "../src/manifest";
import * as regexModule from "../src/regex";
import {
  createVersoServer,
  isAllowedHost,
  MAX_EVIDENCE_LINE_LENGTH,
  MAX_RESULTS_BYTES,
  readEvidence,
  resolveResultsFile,
} from "../src/serve";
import { raw } from "./fixtures";

vi.mock("../src/manifest", { spy: true });
vi.mock("../src/regex", { spy: true });
const actualSpawn = vi.hoisted(() => ({ current: undefined as typeof childProcess.spawn | undefined }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  actualSpawn.current = actual.spawn;
  return {
    ...actual,
    spawn: vi.fn(actual.spawn),
  };
});
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: vi.fn(actual.readFileSync),
    existsSync: vi.fn(actual.existsSync),
    statSync: vi.fn(actual.statSync),
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
    stat: vi.fn(actual.stat),
  };
});

const dir = mkdtempSync(path.join(tmpdir(), "verso-"));
const log = path.join(dir, "app.log");
const bundle = path.join(dir, "verso.js");
const server = createVersoServer({
  manifestFile: path.join(dir, "checklist.yaml"),
  resultsDir: path.join(dir, "results"),
  bundleFile: bundle,
});
let base = "";
let port = 0;
const app = "http://127.0.0.1:3000";

function sendRaw(
  reqPath: string,
  options: { method?: string; host?: string | null; headers?: Record<string, string> } = {},
) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.host !== undefined && options.host !== null) {
      headers.Host = options.host;
    }
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: reqPath,
        method: options.method ?? "GET",
        setHost: options.host === undefined,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk as Buffer));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function rawGet(urlPath: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = http.get({ hostname: "127.0.0.1", port, path: urlPath, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
  });
}

beforeAll(async () => {
  writeFileSync(path.join(dir, "checklist.yaml"), stringify(raw));
  writeFileSync(log, "boot\n");
  writeFileSync(bundle, `console.log("verso bundle");\n`.repeat(100));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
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
    const response = await fetch(`${base}/run/invoices.recipients.send/setup`, {
      method: "POST",
      headers: { origin: app },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).json).toEqual({ start: "/a", vars: { brand: "B" } });
  });

  it("returns HTTP 500 when spawn fails and keeps the server healthy", async () => {
    const spawnMock = vi.mocked(childProcess.spawn);
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter() as childProcess.ChildProcess;
      child.stdout = new EventEmitter() as childProcess.ChildProcess["stdout"];
      child.stderr = new EventEmitter() as childProcess.ChildProcess["stderr"];
      child.kill = () => true;
      queueMicrotask(() => {
        const error = Object.assign(new Error("spawn bash ENOENT"), { code: "ENOENT" });
        child.emit("error", error);
      });
      return child;
    });
    try {
      const response = await fetch(`${base}/run/invoices.recipients.send/setup`, {
        method: "POST",
        headers: { origin: app },
      });
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ code: null, stderr: "spawn bash ENOENT" });
      const health = await fetch(`${base}/manifest.json`);
      expect(health.status).toBe(200);
    } finally {
      spawnMock.mockReset();
      if (actualSpawn.current) spawnMock.mockImplementation(actualSpawn.current);
    }
  });

  it("falls back to the default shell on Windows when bash is missing", async () => {
    const spawnMock = vi.mocked(childProcess.spawn);
    spawnMock.mockClear();
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
    spawnMock.mockImplementation(((command, options) => {
      if (options && typeof options === "object" && "shell" in options && options.shell === "bash") {
        const child = new EventEmitter() as childProcess.ChildProcess;
        child.stdout = new EventEmitter() as childProcess.ChildProcess["stdout"];
        child.stderr = new EventEmitter() as childProcess.ChildProcess["stderr"];
        child.kill = () => true;
        queueMicrotask(() => {
          const error = Object.assign(new Error("spawn bash ENOENT"), { code: "ENOENT" });
          child.emit("error", error);
        });
        return child;
      }
      // Node's shell:true uses cmd.exe when process.platform is win32, which POSIX hosts lack.
      if (platform) Object.defineProperty(process, "platform", platform);
      return actualSpawn.current?.(
        command as string,
        options as childProcess.SpawnOptions,
      ) as childProcess.ChildProcess;
    }) as typeof childProcess.spawn);
    try {
      const response = await fetch(`${base}/run/invoices.recipients.send/resend`, {
        method: "POST",
        headers: { origin: app },
      });
      expect(response.status).toBe(200);
      const payload = (await response.json()) as { code: number | null; stdout: string };
      expect(payload.code).toBe(0);
      expect(payload.stdout.trim()).toBe("resent");
      expect(
        spawnMock.mock.calls.map(([, options]) => (options as childProcess.SpawnOptions | undefined)?.shell),
      ).toEqual(["bash", true]);
      const health = await fetch(`${base}/manifest.json`);
      expect(health.status).toBe(200);
    } finally {
      if (platform) Object.defineProperty(process, "platform", platform);
      spawnMock.mockReset();
      if (actualSpawn.current) spawnMock.mockImplementation(actualSpawn.current);
    }
  });

  it("returns HTTP 500 when the Windows fallback spawn throws synchronously", async () => {
    const spawnMock = vi.mocked(childProcess.spawn);
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
    spawnMock.mockImplementation(((_command, options) => {
      if (options && typeof options === "object" && "shell" in options && options.shell === "bash") {
        const child = new EventEmitter() as childProcess.ChildProcess;
        child.stdout = new EventEmitter() as childProcess.ChildProcess["stdout"];
        child.stderr = new EventEmitter() as childProcess.ChildProcess["stderr"];
        child.kill = () => true;
        queueMicrotask(() => {
          const error = Object.assign(new Error("spawn bash ENOENT"), { code: "ENOENT" });
          child.emit("error", error);
        });
        return child;
      }
      throw Object.assign(new Error("spawn E2BIG"), { code: "E2BIG" });
    }) as typeof childProcess.spawn);
    try {
      const response = await fetch(`${base}/run/invoices.recipients.send/setup`, {
        method: "POST",
        headers: { origin: app },
      });
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ code: null, stderr: "spawn E2BIG" });
      const health = await fetch(`${base}/manifest.json`);
      expect(health.status).toBe(200);
    } finally {
      if (platform) Object.defineProperty(process, "platform", platform);
      spawnMock.mockReset();
      if (actualSpawn.current) spawnMock.mockImplementation(actualSpawn.current);
    }
  });

  it("refuses a command from another origin", async () => {
    const response = await fetch(`${base}/run/invoices.recipients.send/resend`, {
      method: "POST",
      headers: { origin: "https://evil.test" },
    });
    expect(response.status).toBe(403);
  });

  it("refuses a command the manifest does not declare", async () => {
    const response = await fetch(`${base}/run/invoices.recipients.send/rm`, {
      method: "POST",
      headers: { origin: app },
    });
    expect(response.status).toBe(404);
  });

  it("saves the results file", async () => {
    const response = await fetch(`${base}/results`, { method: "POST", headers: { origin: app }, body: "## App v1\n" });
    expect(response.status).toBe(200);
    expect((await response.json()).file).toBe(path.join(dir, "results", "app-v1.md"));
  });

  it("serves /verso.js with ETag revalidation and gzip compression", async () => {
    const plain = await rawGet("/verso.js", { "accept-encoding": "identity" });
    expect(plain.status).toBe(200);
    expect(plain.headers["content-type"]).toBe("text/javascript");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers["cache-control"]).toBe("no-cache");
    expect(plain.headers.etag).toMatch(/^"[0-9a-f]{16}"$/);
    expect(plain.headers.vary).toContain("accept-encoding");

    const gzipped = await rawGet("/verso.js", { "accept-encoding": "gzip" });
    expect(gzipped.status).toBe(200);
    expect(gzipped.headers["content-encoding"]).toBe("gzip");
    expect(gzipped.headers.etag).toBe(plain.headers.etag);
    expect(gzipped.body.length).toBeLessThan(plain.body.length);
    expect(gunzipSync(gzipped.body).toString("utf8")).toBe(plain.body.toString("utf8"));

    const notModified = await rawGet("/verso.js", {
      "accept-encoding": "gzip",
      "if-none-match": plain.headers.etag as string,
    });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.etag).toBe(plain.headers.etag);
    expect(notModified.headers["cache-control"]).toBe("no-cache");
    expect(notModified.body.length).toBe(0);

    const stale = await rawGet("/verso.js", {
      "accept-encoding": "gzip",
      "if-none-match": '"0000000000000000"',
    });
    expect(stale.status).toBe(200);
    expect(stale.headers["content-encoding"]).toBe("gzip");
  });

  it("advances cursor incrementally and returns reset: false on idle polls", async () => {
    const { offset: mark } = await (await fetch(`${base}/evidence/emails`)).json();
    appendFileSync(log, '{"message":"📧 Sending Email to: carol"}\n');
    const first = await (await fetch(`${base}/evidence/emails?offset=${mark}`)).json();
    expect(first.reset).toBe(false);
    expect(first.entries.map((e: { groups: { to: string } }) => e.groups.to)).toEqual(["carol"]);
    expect(first.offset).toBeGreaterThan(mark);

    const idle = await (await fetch(`${base}/evidence/emails?offset=${first.offset}`)).json();
    expect(idle).toEqual({ offset: first.offset, entries: [], reset: false });

    appendFileSync(log, '{"message":"📧 Sending Email to: dave"}\n');
    const second = await (await fetch(`${base}/evidence/emails?offset=${idle.offset}`)).json();
    expect(second.reset).toBe(false);
    expect(second.entries.map((e: { groups: { to: string } }) => e.groups.to)).toEqual(["dave"]);
    expect(second.offset).toBeGreaterThan(idle.offset);
  });

  it("holds a partial trailing line until completed with a newline", async () => {
    const { offset: mark } = await (await fetch(`${base}/evidence/emails`)).json();
    appendFileSync(log, '{"message":"📧 Sending Email to: partial');
    const held = await (await fetch(`${base}/evidence/emails?offset=${mark}`)).json();
    expect(held).toEqual({ offset: mark, entries: [], reset: false });

    appendFileSync(log, '-user"}\n');
    const completed = await (await fetch(`${base}/evidence/emails?offset=${held.offset}`)).json();
    expect(completed.reset).toBe(false);
    expect(completed.entries.map((e: { groups: { to: string } }) => e.groups.to)).toEqual(["partial-user"]);
    expect(completed.offset).toBeGreaterThan(mark);

    const next = await (await fetch(`${base}/evidence/emails?offset=${completed.offset}`)).json();
    expect(next).toEqual({ offset: completed.offset, entries: [], reset: false });
  });

  it("sets reset: true when the log file is truncated or deleted", async () => {
    const tempLog = path.join(dir, "truncate.log");
    const pattern = 'Sending Email to: (?<to>[^"\\s]+)';
    writeFileSync(tempLog, '{"message":"Sending Email to: first"}\n{"message":"Sending Email to: second"}\n');
    const initial = await readEvidence(tempLog, pattern, 0);
    expect(initial.reset).toBe(false);
    expect(initial.entries.map((e) => e.groups.to)).toEqual(["first", "second"]);

    // Truncate to smaller content
    writeFileSync(tempLog, '{"message":"Sending Email to: after-truncate"}\n');
    const truncated = await readEvidence(tempLog, pattern, initial.offset);
    expect(truncated.reset).toBe(true);
    expect(truncated.entries.map((e) => e.groups.to)).toEqual(["after-truncate"]);

    // Truncate to 0 bytes
    writeFileSync(tempLog, "");
    const emptied = await readEvidence(tempLog, pattern, truncated.offset);
    expect(emptied).toEqual({ offset: 0, entries: [], reset: true });

    // Delete file
    unlinkSync(tempLog);
    const missing = await readEvidence(tempLog, pattern, 0);
    expect(missing).toEqual({ offset: 0, entries: [], reset: true });
  });

  it("preserves the 256 KiB tail cap when the log grows faster than one poll", async () => {
    const bigLog = path.join(dir, "big.log");
    const pattern = 'Sending Email to: (?<to>[^"\\s]+)';
    const earlyLine = '{"message":"Sending Email to: early"}\n';
    const filler = `${"x".repeat(1023)}\n`.repeat(300); // > 256 KiB
    const tailLine = '{"message":"Sending Email to: tail"}\n';
    writeFileSync(bigLog, earlyLine + filler + tailLine);

    const result = await readEvidence(bigLog, pattern, 0);
    expect(result.reset).toBe(false);
    expect(result.entries.map((e) => e.groups.to)).toEqual(["tail"]);
    expect(result.offset).toBe(Buffer.byteLength(earlyLine + filler + tailLine, "utf8"));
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

  it("rejects untrusted Host headers on GET and OPTIONS endpoints", async () => {
    const badHost = `rebind.example:${port}`;
    for (const reqPath of ["/manifest.json", "/evidence/emails?offset=0", "/verso.js"]) {
      const res = await sendRaw(reqPath, { host: badHost });
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body)).toEqual({ error: "Forbidden host" });
    }
    const optRes = await sendRaw("/manifest.json", { method: "OPTIONS", host: badHost });
    expect(optRes.status).toBe(403);
    expect(JSON.parse(optRes.body)).toEqual({ error: "Forbidden host" });
  });

  it("rejects missing and malformed Host headers", async () => {
    for (const host of ["", `evil@127.0.0.1:${port}`, `127.0.0.1:${port}/path`]) {
      const res = await sendRaw("/manifest.json", { host });
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body)).toEqual({ error: "Forbidden host" });
    }
    const rawHttp10 = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port }, () => {
        socket.write("GET /manifest.json HTTP/1.0\r\n\r\n");
      });
      const chunks: Buffer[] = [];
      socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      socket.on("error", reject);
    });
    expect(rawHttp10).toMatch(/^HTTP\/1\.1 403 Forbidden\r\n/);
    expect(rawHttp10).toContain('{"error":"Forbidden host"}');
  });

  it("allows loopback Host headers", async () => {
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`, `[::1]:${port}`]) {
      expect((await sendRaw("/manifest.json", { host })).status).toBe(200);
      expect((await sendRaw("/evidence/emails?offset=0", { host })).status).toBe(200);
      expect((await sendRaw("/verso.js", { host })).status).toBe(200);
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

  it("rejects non-integer, empty, and non-finite evidence offsets with 400 and stays healthy", async () => {
    for (const badOffset of ["NaN", "abc", "1.5", "Infinity", "-Infinity", "", "   ", "9007199254740992"]) {
      const response = await fetch(`${base}/evidence/emails?offset=${encodeURIComponent(badOffset)}`, {
        headers: { origin: "https://untrusted.example" },
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Invalid offset" });
    }

    const health = await fetch(`${base}/manifest.json`);
    expect(health.status).toBe(200);
  });

  it("preserves omitted, -1, 0, and large safe integer evidence offsets", async () => {
    const omitted = await fetch(`${base}/evidence/emails`);
    expect(omitted.status).toBe(200);
    const omittedBody = await omitted.json();
    expect(omittedBody.entries).toEqual([]);
    expect(omittedBody.offset).toBeGreaterThan(0);

    const negativeOne = await fetch(`${base}/evidence/emails?offset=-1`);
    expect(negativeOne.status).toBe(200);
    expect(await negativeOne.json()).toEqual(omittedBody);

    const zero = await fetch(`${base}/evidence/emails?offset=0`);
    expect(zero.status).toBe(200);
    expect((await zero.json()).reset).toBe(false);

    const beyondSize = await fetch(`${base}/evidence/emails?offset=${omittedBody.offset + 10_000}`);
    expect(beyondSize.status).toBe(200);
    expect((await beyondSize.json()).reset).toBe(true);
  });

  it("rejects invalid offsets passed directly to readEvidence", async () => {
    for (const badOffset of [
      Number.NaN,
      1.5,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -1,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      await expect(readEvidence(log, ".*", badOffset)).rejects.toThrow(RangeError);
    }
  });

  it("catches unexpected async request handler errors with 500 and keeps the server alive", async () => {
    const statSpy = vi.mocked(fsPromises.stat);
    statSpy.mockRejectedValueOnce(Object.assign(new Error("permission denied"), { code: "EACCES" }));

    const failed = await fetch(`${base}/evidence/emails?offset=0`);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "permission denied" });

    const health = await fetch(`${base}/manifest.json`);
    expect(health.status).toBe(200);
  });
});

describe("evidence time budget", () => {
  const budgetLog = path.join(dir, "budget.log");
  const hits = Array.from({ length: 20 }, (_, i) => `hit ${i}`);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Moves the clock `stepMs` forward on every read, so the budget trips at the same line every run. */
  function stepClock(stepMs: number) {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => {
      now += stepMs;
      return now;
    });
  }

  /** Polls the way the overlay does, each time from the offset the previous poll returned. */
  async function pollUntilIdle(content: Buffer, from = 0) {
    writeFileSync(budgetLog, content);
    const polls: Awaited<ReturnType<typeof readEvidence>>[] = [];
    let cursor = from;
    while (polls.length < 100) {
      const poll = await readEvidence(budgetLog, "hit \\d+", cursor);
      if (poll.offset === cursor) break;
      polls.push(poll);
      cursor = poll.offset;
    }
    return { polls, cursor, texts: polls.flatMap((poll) => poll.entries.map((entry) => entry.text)) };
  }

  it.each([
    { name: "ASCII", prefix: Buffer.from("x "), eol: Buffer.from("\n") },
    { name: "multibyte", prefix: Buffer.from("é漢🎉 "), eol: Buffer.from("\n") },
    { name: "invalid UTF-8", prefix: Buffer.from([0xff, 0xc3, 0x28, 0xe2, 0x82, 0x20]), eol: Buffer.from("\n") },
    { name: "cut character before each newline", prefix: Buffer.from("x "), eol: Buffer.from([0xe2, 0x82, 0x0a]) },
    { name: "CRLF and blank lines", prefix: Buffer.from("\r\n\n"), eol: Buffer.from("\r\n") },
  ])("resumes at the first unscanned line without loss or duplicates: $name", async ({ prefix, eol }) => {
    const complete = Buffer.concat(hits.flatMap((hit) => [prefix, Buffer.from(hit), eol]));
    const content = Buffer.concat([complete, Buffer.from("hit 99")]);
    stepClock(90);

    const { polls, cursor, texts } = await pollUntilIdle(content);

    expect(polls.length).toBeGreaterThan(1);
    expect(texts).toEqual(hits);
    expect(polls.map((poll) => content[poll.offset - 1])).toEqual(polls.map(() => 0x0a));
    expect(cursor).toBe(complete.length);
  });

  it("scans one line per poll when the clock jumps past the budget before the first line", async () => {
    const content = Buffer.from(`${hits.join("\n")}\n`);
    stepClock(300);

    const { polls, cursor, texts } = await pollUntilIdle(content);

    expect(polls.map((poll) => poll.entries.length)).toEqual(hits.map(() => 1));
    expect(texts).toEqual(hits);
    expect(cursor).toBe(content.length);
  });

  it("reports a reset once when the first poll after it runs out of budget", async () => {
    const content = Buffer.from(`${hits.join("\n")}\n`);
    stepClock(90);

    const { polls, cursor, texts } = await pollUntilIdle(content, content.length + 1000);

    expect(polls.length).toBeGreaterThan(1);
    expect(polls.map((poll) => poll.reset)).toEqual(polls.map((_, i) => i === 0));
    expect(texts).toEqual(hits);
    expect(cursor).toBe(content.length);
  });
});

describe("isAllowedHost", () => {
  it("accepts loopback hosts with optional ports and mixed case", () => {
    for (const host of [
      "127.0.0.1",
      "127.0.0.1:4870",
      "localhost",
      "localhost:4870",
      "LOCALHOST:4870",
      "[::1]",
      "[::1]:4870",
    ]) {
      expect(isAllowedHost(host)).toBe(true);
    }
  });

  it("rejects missing, non-loopback, and malformed hosts", () => {
    for (const host of [
      undefined,
      "",
      "rebind.example",
      "rebind.example:4870",
      "127.0.0.1.evil.com:4870",
      "localhost.evil.com:4870",
      "evil@127.0.0.1:4870",
      "127.0.0.1:4870/path",
      "127.0.0.1:4870?query=1",
      "127.0.0.1:4870#frag",
      "127.0.0.1 4870",
      " 127.0.0.1:4870",
      "localhost:99999",
      "localhost:abc",
      ":4870",
    ]) {
      expect(isAllowedHost(host)).toBe(false);
    }
  });
});

describe("resolveResultsFile", () => {
  const resultsDir = path.join(tmpdir(), "verso-results");

  it.each(["app-v1", "example-v1"])("resolves direct child for valid id %s", (id) => {
    expect(resolveResultsFile(resultsDir, id)).toBe(path.resolve(resultsDir, `${id}.md`));
  });

  it.each(["../escaped-canary", "a/b", "a\\b", "../verso-results-evil/canary", "/etc/passwd", "bad\0id", ""])(
    "rejects unsafe id %s",
    (id) => {
      expect(resolveResultsFile(resultsDir, id)).toBeNull();
    },
  );
});

async function waitFor(check: () => Promise<boolean>, timeoutMs = 500, intervalMs = 15): Promise<number> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return Date.now() - start;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs} ms`);
}

describe("manifest and bundle watching", () => {
  const cacheDir = mkdtempSync(path.join(tmpdir(), "verso-cache-"));
  const manifestFile = path.join(cacheDir, "checklist.yaml");
  const logFile = path.join(cacheDir, "app.log");
  const bundleFile = path.join(cacheDir, "verso.js");
  const cacheServer = createVersoServer({ manifestFile, resultsDir: path.join(cacheDir, "results"), bundleFile });
  let cacheBase = "";

  beforeAll(async () => {
    writeFileSync(manifestFile, stringify(raw));
    writeFileSync(logFile, "boot\n");
    writeFileSync(bundleFile, 'console.log("cached verso bundle");\n');
    await new Promise<void>((resolve) => cacheServer.listen(0, "127.0.0.1", resolve));
    cacheBase = `http://127.0.0.1:${(cacheServer.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => cacheServer.close(() => resolve()));
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it("deduplicates concurrent cold-start loads into a single parse", async () => {
    const parseSpy = vi.mocked(manifestModule.parseManifest);
    parseSpy.mockClear();

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => fetch(`${cacheBase}/manifest.json`).then((r) => r.json())),
    );
    for (const data of responses) {
      expect(data.title).toBe("App v1");
    }
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });

  it("serves unchanged manifest and bundle from memory with zero fs or stat syscalls", async () => {
    // Warm the cache
    const initial = await fetch(`${cacheBase}/manifest.json`);
    expect(initial.status).toBe(200);
    expect((await fetch(`${cacheBase}/verso.js`)).status).toBe(200);

    const parseSpy = vi.mocked(manifestModule.parseManifest);
    const readFileSyncSpy = vi.mocked(fs.readFileSync);
    const existsSyncSpy = vi.mocked(fs.existsSync);
    const statSyncSpy = vi.mocked(fs.statSync);
    const readFileSpy = vi.mocked(fsPromises.readFile);
    const statSpy = vi.mocked(fsPromises.stat);
    parseSpy.mockClear();
    readFileSyncSpy.mockClear();
    existsSyncSpy.mockClear();
    statSyncSpy.mockClear();
    readFileSpy.mockClear();
    statSpy.mockClear();

    const optRes = await fetch(`${cacheBase}/manifest.json`, { method: "OPTIONS" });
    expect(optRes.status).toBe(204);

    const manifestRes = await fetch(`${cacheBase}/manifest.json`);
    expect(manifestRes.status).toBe(200);
    expect((await manifestRes.json()).title).toBe("App v1");

    const bundleRes = await fetch(`${cacheBase}/verso.js`);
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers.get("etag")).toMatch(/^"[0-9a-f]{16}"$/);

    expect(parseSpy).not.toHaveBeenCalled();
    expect(readFileSyncSpy).not.toHaveBeenCalled();
    expect(existsSyncSpy).not.toHaveBeenCalled();
    expect(statSyncSpy).not.toHaveBeenCalled();
    expect(readFileSpy).not.toHaveBeenCalled();
    expect(statSpy).not.toHaveBeenCalled();

    const markRes = await fetch(`${cacheBase}/evidence/emails`);
    expect(markRes.status).toBe(200);
    const { offset } = (await markRes.json()) as { offset: number };

    const pollRes = await fetch(`${cacheBase}/evidence/emails?offset=${offset}`);
    expect(pollRes.status).toBe(200);
    expect((await pollRes.json()).entries).toEqual([]);

    expect(parseSpy).not.toHaveBeenCalled();
    expect(readFileSyncSpy).not.toHaveBeenCalled();
    expect(existsSyncSpy).not.toHaveBeenCalled();
    expect(statSyncSpy).not.toHaveBeenCalled();
    expect(readFileSpy).not.toHaveBeenCalled();
  });

  it("reloads on in-place edit and atomic rename without restarting", async () => {
    const parseSpy = vi.mocked(manifestModule.parseManifest);
    parseSpy.mockClear();

    const newOrigin = "http://127.0.0.1:4100";
    writeFileSync(manifestFile, stringify({ ...raw, title: "App v3 in-place", app: newOrigin }));

    await waitFor(async () => {
      const res = await fetch(`${cacheBase}/manifest.json`);
      if (res.status !== 200) return false;
      return (await res.json()).title === "App v3 in-place";
    });
    expect(parseSpy).toHaveBeenCalledTimes(1);

    const inPlace = await fetch(`${cacheBase}/manifest.json`);
    expect(inPlace.status).toBe(200);
    expect(inPlace.headers.get("access-control-allow-origin")).toBe(newOrigin);
    const inPlaceBody = await inPlace.json();
    expect(inPlaceBody.title).toBe("App v3 in-place");
    expect(inPlaceBody.cwd).toBeUndefined();
    expect(JSON.stringify(inPlaceBody)).not.toContain("echo");

    // Verify POST origin enforcement reflects the updated app origin
    const denied = await fetch(`${cacheBase}/run/invoices.recipients.send/setup`, {
      method: "POST",
      headers: { origin: app },
    });
    expect(denied.status).toBe(403);

    const allowed = await fetch(`${cacheBase}/run/invoices.recipients.send/setup`, {
      method: "POST",
      headers: { origin: newOrigin },
    });
    expect(allowed.status).toBe(200);

    // Atomic rename (different inode)
    const tmpManifest = path.join(cacheDir, "checklist.yaml.tmp");
    writeFileSync(tmpManifest, stringify({ ...raw, title: "App v4 atomic" }));
    renameSync(tmpManifest, manifestFile);

    await waitFor(async () => {
      const res = await fetch(`${cacheBase}/manifest.json`);
      if (res.status !== 200) return false;
      return (await res.json()).title === "App v4 atomic";
    });
  });

  it("invalidates stale cache on broken YAML and recovers once fixed", async () => {
    writeFileSync(manifestFile, "version: [broken\n");

    await waitFor(async () => (await fetch(`${cacheBase}/manifest.json`)).status === 500);

    const broken1 = await fetch(`${cacheBase}/manifest.json`);
    expect(broken1.status).toBe(500);
    expect((await broken1.json()).error).toBeTypeOf("string");

    // Second request while still broken must also return 500, not stale cached state
    const broken2 = await fetch(`${cacheBase}/manifest.json`);
    expect(broken2.status).toBe(500);

    // Restore valid manifest
    writeFileSync(manifestFile, stringify({ ...raw, title: "App v5 recovered" }));
    await waitFor(async () => {
      const res = await fetch(`${cacheBase}/manifest.json`);
      if (res.status !== 200) return false;
      return (await res.json()).title === "App v5 recovered";
    });
  });

  it("handles missing evidence log file asynchronously", async () => {
    writeFileSync(
      manifestFile,
      stringify({
        ...raw,
        evidence: { missing: { file: "does-not-exist.log", match: ".*", label: "Missing" } },
        items: [{ id: "a.b.c", title: "Missing log", steps: ["Step"], expect: "Ok", evidence: ["missing"] }],
      }),
    );

    await waitFor(async () => {
      const res = await fetch(`${cacheBase}/manifest.json`);
      if (res.status !== 200) return false;
      return (await res.json()).items[0]?.id === "a.b.c";
    });

    const mark = await (await fetch(`${cacheBase}/evidence/missing`)).json();
    expect(mark).toEqual({ offset: 0, entries: [] });

    const poll = await (await fetch(`${cacheBase}/evidence/missing?offset=0`)).json();
    expect(poll).toEqual({ offset: 0, entries: [], reset: true });
  });

  it("reuses precompiled evidence regexes across polls and recompiles when checklist.yaml changes", async () => {
    const regexDir = mkdtempSync(path.join(tmpdir(), "verso-regex-cache-"));
    const regexManifest = path.join(regexDir, "checklist.yaml");
    const regexLog = path.join(regexDir, "app.log");
    const regexServer = createVersoServer({
      manifestFile: regexManifest,
      resultsDir: path.join(regexDir, "results"),
    });
    const validateSpy = vi.mocked(regexModule.validateEvidenceRegex);
    try {
      writeFileSync(regexManifest, stringify(raw));
      writeFileSync(regexLog, "boot\n");
      await new Promise<void>((resolve) => regexServer.listen(0, "127.0.0.1", resolve));
      const regexBase = `http://127.0.0.1:${(regexServer.address() as AddressInfo).port}`;

      validateSpy.mockClear();
      const { offset: mark } = (await (await fetch(`${regexBase}/evidence/emails`)).json()) as { offset: number };
      expect(validateSpy).toHaveBeenCalledTimes(1);

      validateSpy.mockClear();
      appendFileSync(regexLog, '{"message":"📧 Sending Email to: first"}\n');
      const poll1 = (await (await fetch(`${regexBase}/evidence/emails?offset=${mark}`)).json()) as {
        offset: number;
        entries: { groups: { to: string } }[];
        reset: boolean;
      };
      expect(poll1.reset).toBe(false);
      expect(poll1.entries.map((e) => e.groups.to)).toEqual(["first"]);

      appendFileSync(regexLog, '{"message":"📧 Sending Email to: second"}\n');
      const poll2 = (await (await fetch(`${regexBase}/evidence/emails?offset=${poll1.offset}`)).json()) as {
        offset: number;
        entries: { groups: { to: string } }[];
        reset: boolean;
      };
      expect(poll2.reset).toBe(false);
      expect(poll2.entries.map((e) => e.groups.to)).toEqual(["second"]);
      expect(validateSpy).not.toHaveBeenCalled();

      // Update the evidence regex in checklist.yaml and wait for reload
      const updated = structuredClone(raw);
      updated.evidence.emails.match = 'Dispatched Mail to: (?<to>[^"\\s]+)';
      writeFileSync(regexManifest, stringify(updated));

      await waitFor(async () => {
        const res = await fetch(`${regexBase}/manifest.json`);
        if (res.status !== 200) return false;
        const data = (await res.json()) as { evidence: { emails: { match: string } } };
        return data.evidence.emails.match === updated.evidence.emails.match;
      });
      expect(validateSpy).toHaveBeenCalledTimes(1);

      validateSpy.mockClear();
      appendFileSync(
        regexLog,
        '{"message":"📧 Sending Email to: ignored"}\n{"message":"Dispatched Mail to: reloaded"}\n',
      );
      const poll3 = (await (await fetch(`${regexBase}/evidence/emails?offset=${poll2.offset}`)).json()) as {
        offset: number;
        entries: { groups: { to: string } }[];
        reset: boolean;
      };
      expect(poll3.reset).toBe(false);
      expect(poll3.entries.map((e) => e.groups.to)).toEqual(["reloaded"]);
      expect(validateSpy).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => regexServer.close(() => resolve()));
      rmSync(regexDir, { recursive: true, force: true });
    }
  });

  it("cleans up watchers and pending debounce timers on server.close()", async () => {
    const closeDir = mkdtempSync(path.join(tmpdir(), "verso-close-"));
    const closeManifest = path.join(closeDir, "checklist.yaml");
    const closeServer = createVersoServer({ manifestFile: closeManifest, resultsDir: path.join(closeDir, "results") });
    try {
      writeFileSync(closeManifest, stringify(raw));
      await new Promise<void>((resolve) => closeServer.listen(0, "127.0.0.1", resolve));
      const closeBase = `http://127.0.0.1:${(closeServer.address() as AddressInfo).port}`;

      expect((await fetch(`${closeBase}/manifest.json`)).status).toBe(200);
      // Trigger a debounced reload right before closing to verify timer cleanup
      writeFileSync(closeManifest, stringify({ ...raw, title: "Pending" }));
    } finally {
      await new Promise<void>((resolve) => closeServer.close(() => resolve()));
      rmSync(closeDir, { recursive: true, force: true });
    }
  });
});
