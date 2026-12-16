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

  it("insets the help panel focus ring so the drawer does not clip it", () => {
    expect(rule(".help:focus-visible")).toMatch(/outline-offset:\s*-2px/);
  });
});
