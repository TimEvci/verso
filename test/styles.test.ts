import { describe, expect, it } from "vitest";
import { overlayCss } from "../src/styles";

const rule = (selector: string) =>
  overlayCss.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
const coarseBlock = () => overlayCss.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/)?.[1] ?? "";

const parseTokens = (block: string) => {
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/gi)) {
    tokens[match[1]!] = match[2]!.trim();
  }
  return tokens;
};

const lightBlock = overlayCss.match(/:host \{([^}]*)\}/)?.[1] ?? "";
const darkBlock = overlayCss.match(/@media \(prefers-color-scheme: dark\) \{\s*:host \{([^}]*)\}/)?.[1] ?? "";

const hexToRgb = (hex: string): [number, number, number] => {
  const normalized = hex.replace(/^#/, "");
  const value = Number.parseInt(normalized, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};

const relativeLuminance = (hex: string) => {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

const rgbToHex = ([r, g, b]: [number, number, number]) =>
  `#${[r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;

const mixSrgb = (foreground: string, background: string, foregroundWeight: number) => {
  const [fr, fg, fb] = hexToRgb(foreground);
  const [br, bg, bb] = hexToRgb(background);
  const bgWeight = 1 - foregroundWeight;
  return rgbToHex([
    fr * foregroundWeight + br * bgWeight,
    fg * foregroundWeight + bg * bgWeight,
    fb * foregroundWeight + bb * bgWeight,
  ]);
};

const contrastRatio = (foreground: string, background: string) => {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

describe("the overlay styles", () => {
  it("never fills a button with an inverted colour, so light and dark keep the same emphasis", () => {
    expect(overlayCss).not.toMatch(/--accent|--on-accent/);
    expect(rule(".btn.primary")).not.toMatch(/background/);
    expect(rule(".btn")).toMatch(/background: var\(--control\)/);
    expect(rule(".vote")).toMatch(/background: var\(--control\)/);
  });

  it("keeps .icon-glyph visible and wraps footer controls on coarse pointers", () => {
    const coarse = coarseBlock();
    expect(coarse).not.toMatch(/\.icon-glyph/);
    expect(coarse).toMatch(/\.foot\s*\{\s*flex-wrap:\s*wrap;/);
  });

  it("insets the help panel focus ring so the drawer does not clip it", () => {
    expect(rule(".help:focus-visible")).toMatch(/outline-offset:\s*-2px/);
  });

  it("keeps shared text and failure tokens at or above WCAG 2.2 AA 4.5:1 contrast across surfaces", () => {
    expect(lightBlock, "light :host block").toBeTruthy();
    expect(darkBlock, "dark :host block").toBeTruthy();

    const foregrounds = ["--text", "--text-2", "--text-3", "--fail"] as const;
    const surfaces = ["--bg", "--bg-2", "--bg-3", "--control", "--hover"] as const;

    for (const [theme, block] of [
      ["light", lightBlock],
      ["dark", darkBlock],
    ] as const) {
      const tokens = parseTokens(block);
      for (const fg of foregrounds) {
        expect(tokens[fg], `${theme} ${fg}`).toMatch(/^#[0-9a-f]{6}$/i);
        for (const bg of surfaces) {
          expect(tokens[bg], `${theme} ${bg}`).toMatch(/^#[0-9a-f]{6}$/i);
          const ratio = contrastRatio(tokens[fg]!, tokens[bg]!);
          expect(ratio, `${theme} ${fg} (${tokens[fg]}) on ${bg} (${tokens[bg]})`).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(tokens["--on-status"], `${theme} --on-status`).toMatch(/^#[0-9a-f]{6}$/i);
      expect(
        contrastRatio(tokens["--fail"]!, tokens["--on-status"]!),
        `${theme} --fail (${tokens["--fail"]}) against --on-status (${tokens["--on-status"]})`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("enforces 24px default and 44px coarse-pointer minimum target sizes via --target-min", () => {
    expect(rule(":host")).toMatch(/--target-min:\s*24px/);

    const coarse = overlayCss.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(coarse).toMatch(/:host\s*\{\s*--target-min:\s*44px;\s*\}/);
    expect(coarse).toMatch(/\.row\s*\{[^}]*min-height:\s*var\(--target-min\)/);
    expect(coarse).toMatch(/\.btn,\s*\.vote,\s*\.icon\s*\{[^}]*min-height:\s*var\(--target-min\)/);
    expect(coarse).toMatch(/\.icon\s*\{[^}]*width:\s*var\(--target-min\)/);
    expect(coarse).toMatch(/\.switch::before\s*\{[^}]*width:\s*var\(--target-min\)[^}]*height:\s*var\(--target-min\)/);
    expect(coarse).toMatch(/\.note textarea\s*\{[^}]*min-height:\s*var\(--target-min\)/);
    expect(rule(".help ul + .help-setting")).toMatch(/margin-top:\s*12px/);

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

  it("hides only keyboard hints on coarse pointers, keeping blocking skip warnings visible", () => {
    const coarse = overlayCss.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(coarse).toContain(".foot-hint { visibility: hidden; }");
    expect(coarse).not.toContain(".foot > span:first-child");
    expect(coarse).not.toContain(".foot-warn");
  });

  it("gives control edges, strong edges, and focus rings at least 3:1 contrast against all surfaces in light and dark modes", () => {
    const themes = [
      { name: "light", tokens: parseTokens(lightBlock) },
      { name: "dark", tokens: parseTokens(darkBlock) },
    ];
    const foregrounds = ["--control-edge", "--control-strong", "--focus"] as const;
    const surfaces = ["--bg", "--bg-2", "--bg-3", "--control"] as const;

    for (const { name, tokens } of themes) {
      for (const fg of foregrounds) {
        const fgColor = tokens[fg];
        expect(fgColor, `${name} ${fg} should be defined as a hex color`).toMatch(/^#[0-9a-f]{6}$/i);
        for (const bg of surfaces) {
          const bgColor = tokens[bg];
          expect(bgColor, `${name} ${bg} should be defined as a hex color`).toMatch(/^#[0-9a-f]{6}$/i);
          expect(
            contrastRatio(fgColor!, bgColor!),
            `${name} ${fg} (${fgColor}) on ${bg} (${bgColor}) must be >= 3:1`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it("binds interactive component boundaries to --control-edge or --control-strong", () => {
    expect(rule(".btn")).toMatch(/border: 1px solid var\(--control-edge\)/);
    expect(rule(".btn.primary")).toMatch(/border-color: var\(--control-strong\)/);
    expect(rule(".vote")).toMatch(/border: 1px solid var\(--control-edge\)/);
    expect(rule(".back")).toMatch(/border: 1px solid var\(--control-edge\)/);
    expect(rule(".launcher")).toMatch(/border: 1px solid var\(--control-edge\)/);
    expect(rule(".note textarea")).toMatch(/border: 1px solid var\(--control-edge\)/);
    expect(rule("ui-drawer-handle button::after")).toMatch(/background: var\(--control-edge\)/);
  });

  it("keeps keyboard focus visible without bare outline: none on detail or textarea", () => {
    expect(rule(":focus-visible")).toMatch(/outline: 2px solid var\(--focus\)/);
    expect(overlayCss).not.toMatch(/\.detail:focus\s*\{[^}]*outline:\s*none/);
    expect(rule(".detail:focus:not(:focus-visible)")).toMatch(/outline:\s*none/);
    expect(rule(".detail:focus-visible")).toMatch(/outline:\s*2px solid var\(--focus\)/);
    expect(rule(".detail:focus-visible")).toMatch(/outline-offset:\s*-2px/);
    expect(rule(".note textarea:focus")).not.toMatch(/outline:\s*none/);
    expect(rule(".note textarea:focus")).not.toMatch(/box-shadow/);
    expect(rule(".note textarea:focus")).toMatch(/border-color:\s*var\(--control-strong\)/);
  });

  it("steps up control edges and focus outlines cleanly in prefers-contrast: more", () => {
    const highContrast = overlayCss.match(/@media \(prefers-contrast: more\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(highContrast).toMatch(/--control-edge:\s*var\(--text-2\)/);
    expect(highContrast).toMatch(/--control-strong:\s*var\(--text\)/);
    expect(highContrast).toMatch(/outline-width:\s*3px/);
    expect(highContrast).toMatch(/outline-color:\s*var\(--text\)/);
  });

  it("uses rem typography and unitless line-heights so overlay text scales with browser font preferences", () => {
    expect(rule(":host")).toMatch(/font:\s*0\.8125rem\/1\.5\s/);
    expect(overlayCss).not.toMatch(/font-size:\s*[\d.]+px/);
    expect(overlayCss).not.toMatch(/font:\s*(?:[a-z]+\s+|\d+\s+)*[\d.]+px/);
    expect(overlayCss).not.toMatch(/line-height:\s*[\d.]+px/);
    expect(overlayCss).not.toMatch(/font:\s*[^;]*\/[\d.]+px/);

    expect(rule(".title")).toMatch(/line-height:\s*1\.[3-5]/);
    expect(rule(".sub")).toMatch(/line-height:\s*1\.[3-5]/);
    expect(rule(".count")).toMatch(/font:\s*600\s+0\.6875rem\/1\.[3-5]/);
  });

  it("uses fluid min-height controls, wrapping layouts, and rem-scaled drawer dimensions for 200% text resize", () => {
    for (const selector of ["kbd", ".icon", ".btn", ".vote"]) {
      const body = rule(selector);
      expect(body, `${selector} should use min-height`).toMatch(/min-height:/);
      expect(body, `${selector} should not hardcode px height`).not.toMatch(/(?:^|[\s;])height:\s*[\d.]+px/);
    }

    for (const selector of [".title", ".row-title", ".row-note", ".start-sub"]) {
      const body = rule(selector);
      expect(body, `${selector} should allow wrapping with overflow-wrap: anywhere`).toMatch(
        /overflow-wrap:\s*anywhere/,
      );
      expect(body, `${selector} should not clip single-line text with white-space: nowrap`).not.toMatch(
        /white-space:\s*nowrap/,
      );
      expect(body, `${selector} should not hide overflow`).not.toMatch(/overflow:\s*hidden/);
    }

    expect(rule(".btn")).not.toMatch(/white-space:\s*nowrap/);
    for (const selector of [".btn", ".start", ".foot", ".finished", ".meta", ".help li"]) {
      expect(rule(selector), `${selector} should enable flex-wrap`).toMatch(/flex-wrap:\s*wrap/);
    }
    expect(rule(".votes")).toMatch(/repeat\(auto-fit,\s*minmax\(/);

    const sideDrawer = rule('[data-slot="drawer-content"].side');
    expect(sideDrawer).toMatch(/width:\s*min\(28rem,\s*calc\(100vw - 2rem\)\)/);
    expect(sideDrawer).toMatch(/max-height:\s*min\(40rem,\s*calc\(100vh - 2rem\),\s*85vh\)/);

    expect(rule(".steps li")).toMatch(/grid-template-columns:\s*[\d.]+(?:rem|em)\s+1fr/);
    expect(rule(".note textarea")).toMatch(/max-height:\s*[\d.]+(?:rem|em)/);
  });

  it("keeps --pass and --skip icons and chosen borders at or above 3:1 across surfaces and color-mix tints", () => {
    const lightTokens = parseTokens(lightBlock);
    const darkTokens = parseTokens(darkBlock);

    expect(lightTokens["--pass"]).toBe("#218758");
    expect(lightTokens["--skip"]).toBe("#6b7382");
    expect(darkTokens["--pass"]).toBe("#4cb782");
    expect(darkTokens["--skip"]).toBe("#8b93a1");

    const surfaces = ["--bg", "--bg-2", "--bg-3", "--hover", "--control"] as const;
    const statusTokens = ["--pass", "--skip"] as const;

    for (const [theme, tokens] of [
      ["light", lightTokens],
      ["dark", darkTokens],
    ] as const) {
      const bg = tokens["--bg"] ?? "";
      const control = tokens["--control"] ?? "";
      for (const token of statusTokens) {
        const fg = tokens[token] ?? "";
        expect(fg, `${theme} ${token}`).toMatch(/^#[0-9a-f]{6}$/i);

        for (const surface of surfaces) {
          const surfaceColor = tokens[surface] ?? "";
          expect(surfaceColor, `${theme} ${surface}`).toMatch(/^#[0-9a-f]{6}$/i);
          expect(
            contrastRatio(fg, surfaceColor),
            `${theme} ${token} (${fg}) on ${surface} (${surfaceColor})`,
          ).toBeGreaterThanOrEqual(3);
        }

        const verdictTint = mixSrgb(fg, bg, 0.08);
        expect(
          contrastRatio(fg, verdictTint),
          `${theme} ${token} (${fg}) on 8% .verdict tint (${verdictTint})`,
        ).toBeGreaterThanOrEqual(3);

        const chosenVoteTint = mixSrgb(fg, control, 0.12);
        expect(
          contrastRatio(fg, chosenVoteTint),
          `${theme} ${token} (${fg}) on 12% .vote.chosen tint (${chosenVoteTint})`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("binds switch states to accessible tokens with at least 3:1 non-text contrast in light and dark modes", () => {
    expect(rule(".switch")).toMatch(/background:\s*var\(--bg-3\)/);
    expect(rule(".switch-thumb")).toMatch(/background:\s*var\(--control-strong\)/);
    expect(rule('.switch[aria-checked="true"]')).toMatch(/background:\s*var\(--pass\)/);
    expect(rule('.switch[aria-checked="true"] .switch-thumb')).toMatch(/background:\s*var\(--on-status\)/);

    for (const [theme, block] of [
      ["light", lightBlock],
      ["dark", darkBlock],
    ] as const) {
      const tokens = parseTokens(block);
      const controlStrong = tokens["--control-strong"] ?? "";
      const bg3 = tokens["--bg-3"] ?? "";
      const bg2 = tokens["--bg-2"] ?? "";
      const pass = tokens["--pass"] ?? "";
      const onStatus = tokens["--on-status"] ?? "";

      expect(
        contrastRatio(controlStrong, bg3),
        `${theme} unchecked .switch-thumb (${controlStrong}) on .switch (${bg3})`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(onStatus, pass),
        `${theme} checked .switch-thumb (${onStatus}) on .switch[aria-checked="true"] (${pass})`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(pass, bg2),
        `${theme} checked .switch track (${pass}) on .help-setting (${bg2})`,
      ).toBeGreaterThanOrEqual(3);
    }
  });
});
