import { describe, expect, it } from "vitest";
import { overlayCss } from "../src/styles";

const rule = (selector: string) => overlayCss.match(new RegExp(`\\n${selector.replace(/[.[\]]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

describe("the overlay styles", () => {
  it("never fills a button with an inverted colour, so light and dark keep the same emphasis", () => {
    expect(overlayCss).not.toMatch(/--accent|--on-accent/);
    expect(rule(".btn.primary")).not.toMatch(/background/);
    expect(rule(".btn")).toMatch(/background: var\(--control\)/);
    expect(rule(".vote")).toMatch(/background: var\(--control\)/);
  });

  it("keeps shared text and failure tokens at or above WCAG 2.2 AA 4.5:1 contrast across surfaces", () => {
    const parseTokens = (block: string) => {
      const tokens: Record<string, string> = {};
      for (const [, name, value] of block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/gi)) {
        tokens[name] = value.toLowerCase();
      }
      return tokens;
    };

    const relativeLuminance = (hex: string) => {
      const channels = [1, 3, 5].map((i) => {
        const srgb = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
        return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };

    const contrastRatio = (a: string, b: string) => {
      const l1 = relativeLuminance(a);
      const l2 = relativeLuminance(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const lightBlock = overlayCss.match(/\n:host \{([^}]*)\}/)?.[1];
    const darkBlock = overlayCss.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:host \{([^}]*)\}/)?.[1];
    expect(lightBlock, "light :host block").toBeTruthy();
    expect(darkBlock, "dark :host block").toBeTruthy();

    const foregrounds = ["--text", "--text-2", "--text-3", "--fail"] as const;
    const surfaces = ["--bg", "--bg-2", "--bg-3", "--control", "--hover"] as const;

    for (const [theme, block] of [
      ["light", lightBlock!],
      ["dark", darkBlock!],
    ] as const) {
      const tokens = parseTokens(block);
      for (const fg of foregrounds) {
        expect(tokens[fg], `${theme} ${fg}`).toMatch(/^#[0-9a-f]{6}$/);
        for (const bg of surfaces) {
          expect(tokens[bg], `${theme} ${bg}`).toMatch(/^#[0-9a-f]{6}$/);
          const ratio = contrastRatio(tokens[fg], tokens[bg]);
          expect(ratio, `${theme} ${fg} (${tokens[fg]}) on ${bg} (${tokens[bg]})`).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(
        contrastRatio(tokens["--fail"], tokens["--on-status"]),
        `${theme} --fail (${tokens["--fail"]}) against --on-status (${tokens["--on-status"]})`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
