import { appendFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { createVersoServer, resolveResultsFile } from "../src/serve";
import { raw } from "./fixtures";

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
