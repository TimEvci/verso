import { describe, expect, it } from "vitest";
import { overlayCss } from "../src/styles";

const rule = (selector: string) => overlayCss.match(new RegExp(`\\n${selector.replace(/[.[\]]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
const coarseBlock = () => overlayCss.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/)?.[1] ?? "";

describe("the overlay styles", () => {
  it("never fills a button with an inverted colour, so light and dark keep the same emphasis", () => {
    expect(overlayCss).not.toMatch(/--accent|--on-accent/);
    expect(rule(".btn.primary")).not.toMatch(/background/);
    expect(rule(".btn")).toMatch(/background: var\(--control\)/);
    expect(rule(".vote")).toMatch(/background: var\(--control\)/);
  });

  it("scopes coarse-pointer hiding to keyboard hints and expands .back and .link to 44px targets", () => {
    const coarse = coarseBlock();
    expect(coarse).not.toMatch(/\.foot\s*>\s*span:first-child/);
    expect(coarse).toMatch(/\.foot-hint\s*\{\s*display:\s*none;/);
    expect(coarse).toMatch(/\.back[^{]*\{[^}]*min-height:\s*44px/);
    expect(coarse).toMatch(/\.link[^{]*\{[^}]*min-height:\s*44px/);
    expect(coarse).toMatch(/\.back[^{]*\{[^}]*min-width:\s*44px/);
    expect(coarse).toMatch(/\.link[^{]*\{[^}]*min-width:\s*44px/);
    expect(coarse).not.toMatch(/\.icon-glyph/);
  });

  it("preserves compact desktop sizing for .back and .link", () => {
    expect(rule(".back")).toMatch(/height:\s*22px/);
    expect(rule(".link")).toMatch(/padding:\s*0/);
  });
});
