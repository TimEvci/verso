import { appendFileSync, existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

async function waitFor(check: () => Promise<boolean>, timeoutMs = 500, intervalMs = 15): Promise<number> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return Date.now() - start;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs} ms`);
}

describe("manifest watching and async reload", () => {
  it("reloads edited manifest (including atomic rename) with updated origin, items, and evidence", async () => {
    const watchDir = mkdtempSync(path.join(tmpdir(), "verso-watch-"));
    const manifestPath = path.join(watchDir, "checklist.yaml");
    const watchServer = createVersoServer({ manifestFile: manifestPath, resultsDir: path.join(watchDir, "results") });
    try {
      writeFileSync(manifestPath, stringify(raw));
      await new Promise<void>((resolve) => watchServer.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(watchServer.address() as AddressInfo).port}`;

      const initial = await fetch(`${url}/manifest.json`);
      expect(initial.status).toBe(200);
      expect(initial.headers.get("access-control-allow-origin")).toBe(app);

      // Direct edit: change app origin, add an item and a new evidence source
      const newApp = "http://127.0.0.1:4000";
      const updated = {
        ...raw,
        app: newApp,
        cwd: ".",
        evidence: {
          ...raw.evidence,
          audit: { file: "audit.log", match: "audit:(?<event>[a-z]+)", label: "Audit" },
        },
        items: [
          ...raw.items,
          { id: "billing.tax.calculate", title: "Tax calculated", steps: ["Open billing"], expect: "Tax shown" },
        ],
      };
      writeFileSync(manifestPath, stringify(updated));

      const elapsedDirect = await waitFor(async () => {
        const res = await fetch(`${url}/manifest.json`);
        if (res.status !== 200) return false;
        const data = await res.json();
        return data.app === newApp && data.items.length === 3;
      }, 250);
      expect(elapsedDirect).toBeLessThan(200);

      // Verify CORS, POST origin enforcement, sanitized manifest, and new evidence rule
      const optRes = await fetch(`${url}/manifest.json`, { method: "OPTIONS" });
      expect(optRes.status).toBe(204);
      expect(optRes.headers.get("access-control-allow-origin")).toBe(newApp);

      const oldOriginPost = await fetch(`${url}/run/invoices.recipients.send/setup`, {
        method: "POST",
        headers: { origin: app },
      });
      expect(oldOriginPost.status).toBe(403);

      const newOriginPost = await fetch(`${url}/run/invoices.recipients.send/setup`, {
        method: "POST",
        headers: { origin: newApp },
      });
      expect(newOriginPost.status).toBe(200);

      const manifestRes = await (await fetch(`${url}/manifest.json`)).json();
      expect(manifestRes.cwd).toBeUndefined();
      expect(JSON.stringify(manifestRes)).not.toContain("echo");

      // Missing evidence log file returns offset 0 via async stat
      const emptyEvidence = await (await fetch(`${url}/evidence/audit`)).json();
      expect(emptyEvidence).toEqual({ offset: 0, entries: [] });
      writeFileSync(path.join(watchDir, "audit.log"), "audit:created\n");
      const populatedEvidence = await (await fetch(`${url}/evidence/audit?offset=0`)).json();
      expect(populatedEvidence.entries.map((e: { groups: { event: string } }) => e.groups.event)).toEqual(["created"]);

      // Atomic save-and-rename edit
      const renamed = { ...updated, title: "App v2 Renamed" };
      const tmpFile = path.join(watchDir, ".checklist.yaml.tmp");
      writeFileSync(tmpFile, stringify(renamed));
      renameSync(tmpFile, manifestPath);

      await waitFor(async () => {
        const res = await fetch(`${url}/manifest.json`);
        if (res.status !== 200) return false;
        return (await res.json()).title === "App v2 Renamed";
      }, 250);
    } finally {
      await new Promise<void>((resolve) => watchServer.close(() => resolve()));
      rmSync(watchDir, { recursive: true, force: true });
    }
  });

  it("returns HTTP 500 on invalid YAML and recovers when valid YAML is restored", async () => {
    const watchDir = mkdtempSync(path.join(tmpdir(), "verso-err-"));
    const manifestPath = path.join(watchDir, "checklist.yaml");
    const watchServer = createVersoServer({ manifestFile: manifestPath, resultsDir: path.join(watchDir, "results") });
    try {
      writeFileSync(manifestPath, stringify(raw));
      await new Promise<void>((resolve) => watchServer.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(watchServer.address() as AddressInfo).port}`;

      expect((await fetch(`${url}/manifest.json`)).status).toBe(200);

      // Save invalid YAML
      writeFileSync(manifestPath, "version: 2\nitems: []\n");
      await waitFor(async () => (await fetch(`${url}/manifest.json`)).status === 500, 250);

      const errRes = await fetch(`${url}/manifest.json`);
      expect(errRes.status).toBe(500);
      const errBody = await errRes.json();
      expect(typeof errBody.error).toBe("string");
      expect(errBody.error.length).toBeGreaterThan(0);

      // Restore valid YAML
      writeFileSync(manifestPath, stringify(raw));
      await waitFor(async () => (await fetch(`${url}/manifest.json`)).status === 200, 250);
      const recovered = await (await fetch(`${url}/manifest.json`)).json();
      expect(recovered.id).toBe(raw.id);
    } finally {
      await new Promise<void>((resolve) => watchServer.close(() => resolve()));
      rmSync(watchDir, { recursive: true, force: true });
    }
  });

  it("serves dist/verso.js from memory when built and cleans up pending timers on close", async () => {
    const watchDir = mkdtempSync(path.join(tmpdir(), "verso-close-"));
    const manifestPath = path.join(watchDir, "checklist.yaml");
    const watchServer = createVersoServer({ manifestFile: manifestPath, resultsDir: path.join(watchDir, "results") });
    try {
      writeFileSync(manifestPath, stringify(raw));
      await new Promise<void>((resolve) => watchServer.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(watchServer.address() as AddressInfo).port}`;

      const versoRes = await fetch(`${url}/verso.js`);
      if (existsSync(path.resolve("dist", "verso.js"))) {
        expect(versoRes.status).toBe(200);
        expect(versoRes.headers.get("content-type")).toBe("text/javascript");
      } else {
        expect(versoRes.status).toBe(404);
      }

      // Trigger a debounced reload right before closing to verify timer cleanup
      writeFileSync(manifestPath, stringify({ ...raw, title: "Pending" }));
    } finally {
      await new Promise<void>((resolve) => watchServer.close(() => resolve()));
      rmSync(watchDir, { recursive: true, force: true });
    }
  });
});
