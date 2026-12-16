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

  it("keeps blocking skip warnings visible on coarse-pointer screens while hiding keyboard hints", () => {
    const coarse = overlayCss.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(coarse).toContain(".foot-hint { visibility: hidden; }");
    expect(coarse).not.toContain(".foot > span:first-child");
    expect(coarse).not.toContain(".foot-warn");
  });
});
