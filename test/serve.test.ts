import { appendFileSync, existsSync, mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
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
