import { appendFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { createVersoServer, resolveResultsFile } from "../src/serve";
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

  it("sends CORS headers for local origins when loading the manifest fails", async () => {
    const brokenDir = mkdtempSync(path.join(tmpdir(), "verso-broken-"));
    const brokenFile = path.join(brokenDir, "checklist.yaml");
    writeFileSync(brokenFile, "version: 2\n");
    const brokenServer = createVersoServer({ manifestFile: brokenFile, resultsDir: path.join(brokenDir, "results") });
    await new Promise<void>((resolve) => brokenServer.listen(0, "127.0.0.1", resolve));
    const brokenBase = `http://127.0.0.1:${(brokenServer.address() as AddressInfo).port}`;
    try {
      const localRes = await fetch(`${brokenBase}/manifest.json`, { headers: { origin: "http://localhost:3000" } });
      expect(localRes.status).toBe(500);
      expect(localRes.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
      expect(await localRes.json()).toEqual({ error: expect.stringContaining("version") });

      const remoteRes = await fetch(`${brokenBase}/manifest.json`, { headers: { origin: "https://evil.test" } });
      expect(remoteRes.status).toBe(500);
      expect(remoteRes.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      brokenServer.close();
    }
  });

  it("returns timedOut: true and a timeout message when a command exceeds the timeout", async () => {
    const slowDir = mkdtempSync(path.join(tmpdir(), "verso-slow-"));
    const slowFile = path.join(slowDir, "checklist.yaml");
    writeFileSync(
      slowFile,
      stringify({
        ...raw,
        items: [
          {
            ...raw.items[0],
            actions: [{ id: "slow", label: "Slow", run: "sleep 5" }],
          },
        ],
      }),
    );
    const slowServer = createVersoServer({
      manifestFile: slowFile,
      resultsDir: path.join(slowDir, "results"),
      commandTimeoutMs: 120,
    });
    await new Promise<void>((resolve) => slowServer.listen(0, "127.0.0.1", resolve));
    const slowBase = `http://127.0.0.1:${(slowServer.address() as AddressInfo).port}`;
    try {
      const response = await fetch(`${slowBase}/run/invoices.recipients.send/slow`, {
        method: "POST",
        headers: { origin: app },
      });
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body.timedOut).toBe(true);
      expect(body.error).toMatch(/timed out/i);
    } finally {
      slowServer.close();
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
