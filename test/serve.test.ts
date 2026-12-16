import * as fs from "node:fs";
import { appendFileSync, existsSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import * as manifestModule from "../src/manifest";
import { createVersoServer, resolveResultsFile } from "../src/serve";
import { raw } from "./fixtures";

vi.mock("../src/manifest", { spy: true });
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
  };
});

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

describe("manifest and bundle caching", () => {
  const cacheDir = mkdtempSync(path.join(tmpdir(), "verso-cache-"));
  const manifestFile = path.join(cacheDir, "checklist.yaml");
  const logFile = path.join(cacheDir, "app.log");
  const cacheServer = createVersoServer({ manifestFile, resultsDir: path.join(cacheDir, "results") });
  let cacheBase = "";

  beforeAll(async () => {
    writeFileSync(manifestFile, stringify(raw));
    writeFileSync(logFile, "boot\n");
    await new Promise<void>((resolve) => cacheServer.listen(0, "127.0.0.1", resolve));
    cacheBase = `http://127.0.0.1:${(cacheServer.address() as AddressInfo).port}`;
  });
  afterAll(() => cacheServer.close());

  it("caches unchanged manifest and bundle without sync fs calls or re-parsing", async () => {
    // Warm the cache
    const initial = await fetch(`${cacheBase}/manifest.json`);
    expect(initial.status).toBe(200);
    await fetch(`${cacheBase}/verso.js`);

    const parseSpy = vi.mocked(manifestModule.parseManifest);
    const readFileSyncSpy = vi.mocked(fs.readFileSync);
    const existsSyncSpy = vi.mocked(fs.existsSync);
    const statSyncSpy = vi.mocked(fs.statSync);
    const readFileSpy = vi.mocked(fsPromises.readFile);
    parseSpy.mockClear();
    readFileSyncSpy.mockClear();
    existsSyncSpy.mockClear();
    statSyncSpy.mockClear();
    readFileSpy.mockClear();

    const optRes = await fetch(`${cacheBase}/manifest.json`, { method: "OPTIONS" });
    expect(optRes.status).toBe(204);

    const manifestRes = await fetch(`${cacheBase}/manifest.json`);
    expect(manifestRes.status).toBe(200);
    expect((await manifestRes.json()).title).toBe("App v1");

    const bundleRes = await fetch(`${cacheBase}/verso.js`);
    expect([200, 404]).toContain(bundleRes.status);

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

  it("deduplicates concurrent reloads after a manifest edit", async () => {
    const parseSpy = vi.mocked(manifestModule.parseManifest);
    parseSpy.mockClear();

    writeFileSync(manifestFile, stringify({ ...raw, title: "App v2 concurrent" }));
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => fetch(`${cacheBase}/manifest.json`).then((r) => r.json())),
    );
    for (const data of responses) {
      expect(data.title).toBe("App v2 concurrent");
    }
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });

  it("reloads on in-place edit and atomic rename without restarting", async () => {
    const newOrigin = "http://127.0.0.1:4100";
    writeFileSync(manifestFile, stringify({ ...raw, title: "App v3 in-place", app: newOrigin }));

    const inPlace = await fetch(`${cacheBase}/manifest.json`);
    expect(inPlace.status).toBe(200);
    expect(inPlace.headers.get("access-control-allow-origin")).toBe(newOrigin);
    expect((await inPlace.json()).title).toBe("App v3 in-place");

    // Verify POST origin enforcement reflects the updated app origin
    const denied = await fetch(`${cacheBase}/run/invoices.recipients.send/setup`, {
      method: "POST",
      headers: { origin: app },
    });
    expect(denied.status).toBe(403);

    // Atomic rename (different inode)
    const tmpManifest = path.join(cacheDir, "checklist.yaml.tmp");
    writeFileSync(tmpManifest, stringify({ ...raw, title: "App v4 atomic" }));
    renameSync(tmpManifest, manifestFile);

    const atomic = await fetch(`${cacheBase}/manifest.json`);
    expect(atomic.status).toBe(200);
    expect((await atomic.json()).title).toBe("App v4 atomic");
  });

  it("invalidates stale cache on broken YAML and recovers once fixed", async () => {
    writeFileSync(manifestFile, "version: [broken\n");

    const broken1 = await fetch(`${cacheBase}/manifest.json`);
    expect(broken1.status).toBe(500);
    expect((await broken1.json()).error).toBeTypeOf("string");

    // Second request while still broken must also return 500, not stale cached state
    const broken2 = await fetch(`${cacheBase}/manifest.json`);
    expect(broken2.status).toBe(500);

    // Restore valid manifest
    writeFileSync(manifestFile, stringify({ ...raw, title: "App v5 recovered" }));
    const recovered = await fetch(`${cacheBase}/manifest.json`);
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).title).toBe("App v5 recovered");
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

    const mark = await (await fetch(`${cacheBase}/evidence/missing`)).json();
    expect(mark).toEqual({ offset: 0, entries: [] });

    const poll = await (await fetch(`${cacheBase}/evidence/missing?offset=0`)).json();
    expect(poll).toEqual({ offset: 0, entries: [] });
  });
});
