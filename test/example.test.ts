import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVersoServer, loadManifest } from "../src/serve";

const manifestFile = path.resolve(__dirname, "../checklists/example.yaml");
const server = createVersoServer({ manifestFile, resultsDir: mkdtempSync(path.join(tmpdir(), "verso-example-")) });
let base = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("the example checklist", () => {
  it("uses every manifest feature", () => {
    const manifest = loadManifest(manifestFile);
    expect(Object.keys(manifest.evidence)).toEqual(["orders", "webhooks"]);
    expect(manifest.items.some((i) => i.setup && i.actions.length && i.tags.length && i.pr && i.evidence.length)).toBe(
      true,
    );
    expect(manifest.items.some((i) => i.start)).toBe(true);
    expect(manifest.items.some((i) => i.steps.some((s) => s.includes("{{")))).toBe(true);
  });

  it("loads in the server and runs its setup", async () => {
    const manifest = await (await fetch(`${base}/manifest.json`)).json();
    expect(manifest.items).toHaveLength(3);
    const response = await fetch(`${base}/run/checkout.coupon.applied/setup`, {
      method: "POST",
      headers: { origin: "http://127.0.0.1:3000" },
    });
    expect((await response.json()).json.vars.coupon).toBe("WELCOME10");
  });
});
