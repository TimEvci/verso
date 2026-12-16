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

  it("enforces 24px default and 44px coarse-pointer minimum target sizes via --target-min", () => {
    expect(rule(":host")).toMatch(/--target-min:\s*24px/);

    const coarse = overlayCss.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(coarse).toMatch(/:host\s*\{\s*--target-min:\s*44px;\s*\}/);
    expect(coarse).toMatch(/\.row\s*\{[^}]*min-height:\s*var\(--target-min\)/);
    expect(coarse).toMatch(/\.btn,\s*\.vote,\s*\.icon\s*\{[^}]*min-height:\s*var\(--target-min\)/);
    expect(coarse).toMatch(/\.icon\s*\{[^}]*width:\s*var\(--target-min\)/);
    expect(coarse).toMatch(/\.note textarea\s*\{[^}]*min-height:\s*var\(--target-min\)/);

    for (const selector of [".back", ".pr", ".link", "ui-drawer-handle button"]) {
      const body = rule(selector);
      expect(body, `${selector} should set min-height`).toMatch(/min-height:\s*var\(--target-min\)/);
      expect(body, `${selector} should set min-width`).toMatch(/min-width:\s*var\(--target-min\)/);
    }

    expect(rule("ui-drawer-handle button")).not.toMatch(/(?:^|[\s;])height:\s*20px/);
    expect(rule(".back")).not.toMatch(/(?:^|[\s;])height:\s*22px/);

    const handlePill = rule("ui-drawer-handle button::after");
    expect(handlePill).toMatch(/height:\s*4px/);
    expect(handlePill).toMatch(/top:\s*50%/);
    expect(handlePill).toMatch(/transform:\s*translateY\(-50%\)/);

    for (const selector of [".pr", ".link"]) {
      const body = rule(selector);
      expect(body, `${selector} should set border-radius: 6px`).toMatch(/border-radius:\s*6px/);
      expect(body, `${selector} should have horizontal padding`).toMatch(/padding:\s*0\s+[1-9]\d*px/);
    }
  });
});
