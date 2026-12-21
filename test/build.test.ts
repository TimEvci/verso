import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = mkdtempSync(path.join(tmpdir(), "verso-build-"));
const outFile = path.join(tempDir, "verso.js");
const metaFile = path.join(tempDir, "meta.json");

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("the verso.js bundle build", () => {
  it("stays under the CSS and bundle size budgets without importing web.css", () => {
    execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "build.mjs"), "--outfile", outFile, "--metafile", metaFile],
      {
        cwd: ROOT,
        stdio: "pipe",
      },
    );

    const raw = readFileSync(outFile);
    const code = raw.toString("utf8");
    const gzipped = gzipSync(raw);
    const meta = JSON.parse(readFileSync(metaFile, "utf8")) as {
      outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }>;
    };
    const output = Object.values(meta.outputs)[0];
    const inputs = Object.entries(output.inputs);

    expect(inputs.some(([file]) => file.endsWith("web.css"))).toBe(false);
    expect(inputs.some(([file]) => file.includes("@ui-sdk"))).toBe(false);

    const cssBytes = inputs
      .filter(([file]) => file.endsWith(".css") || file.endsWith("src/styles.ts"))
      .reduce((sum, [, info]) => sum + info.bytesInOutput, 0);

    expect(cssBytes).toBeGreaterThan(0);
    expect(cssBytes).toBeLessThan(20_000);
    expect(raw.length).toBeLessThan(65_000);
    expect(gzipped.length).toBeLessThan(22_000);

    expect(code).not.toContain("calendar-previous");
    expect(code).not.toContain("combobox-trigger");
    expect(code).not.toContain("carousel-indicator");
    expect(code).not.toContain("ui-drawer");
    expect(code).not.toContain("@layer ui-sdk");
  });
});
