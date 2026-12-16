import { appendFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createConnection } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { createVersoServer, isAllowedHost, resolveResultsFile } from "../src/serve";
import { raw } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "verso-"));
const log = path.join(dir, "app.log");
const server = createVersoServer({ manifestFile: path.join(dir, "checklist.yaml"), resultsDir: path.join(dir, "results") });
let port = 0;
let base = "";
const app = "http://127.0.0.1:3000";
const builtOverlay = path.resolve(import.meta.dirname, "..", "dist", "verso.js");

function sendRaw(reqPath: string, options: { method?: string; host?: string | null; headers?: Record<string, string> } = {}) {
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

beforeAll(async () => {
  writeFileSync(path.join(dir, "checklist.yaml"), stringify(raw));
  writeFileSync(log, "boot\n");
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
    const expectedOverlayStatus = existsSync(builtOverlay) ? 200 : 404;
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`, `[::1]:${port}`]) {
      expect((await sendRaw("/manifest.json", { host })).status).toBe(200);
      expect((await sendRaw("/evidence/emails?offset=0", { host })).status).toBe(200);
      expect((await sendRaw("/verso.js", { host })).status).toBe(expectedOverlayStatus);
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

describe("isAllowedHost", () => {
  it("accepts loopback hosts with optional ports and mixed case", () => {
    for (const host of ["127.0.0.1", "127.0.0.1:4870", "localhost", "localhost:4870", "LOCALHOST:4870", "[::1]", "[::1]:4870"]) {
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
