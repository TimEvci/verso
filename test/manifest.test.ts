import { describe, expect, it } from "vitest";
import { findCommand, ManifestError, parseManifest } from "../src/manifest";
import { checkEvidenceRegexSafety } from "../src/regex";
import { hash, raw } from "./fixtures";

const supportsInlineModifiers = (() => {
  const probe = "(?i:a)";
  try {
    new RegExp(probe);
    return true;
  } catch {
    return false;
  }
})();

type RawItem = (typeof raw.items)[number] & { start?: string };
type RawManifest = Omit<typeof raw, "items"> & { items: RawItem[] };

describe("parseManifest", () => {
  it("reads a valid checklist and hashes each item", () => {
    const manifest = parseManifest(raw, hash);
    expect(manifest.items.map((i) => i.id)).toEqual(["invoices.recipients.send", "campaigns.unarchive.reconcile"]);
    expect(manifest.items[0]?.hash).toMatch(/^\d+$/);
    expect(manifest.items[1]?.evidence).toEqual([]);
  });

  it("gives an item a new hash when its text changes", () => {
    const before = parseManifest(raw, (s) => s).items[0]?.hash;
    const changed = structuredClone(raw);
    changed.items[0]!.expect = "Three emails";
    expect(parseManifest(changed, (s) => s).items[0]?.hash).not.toBe(before);
  });

  it.each([
    ["an unknown evidence source", (m: RawManifest) => (m.items[0].evidence = ["logs"]), /not declared/],
    ["a duplicate item id", (m: RawManifest) => (m.items[1].id = m.items[0].id), /appears twice/],
    ["an id without a dot", (m: RawManifest) => (m.items[1].id = "flat"), /screen\.element\.case/],
    ["an item with no steps", (m: RawManifest) => (m.items[1].steps = []), /steps/],
    ["a bad regular expression", (m: RawManifest) => (m.evidence.emails.match = "("), /regular expression/],
    [
      "a nested quantifier regular expression",
      (m: RawManifest) => (m.evidence.emails.match = "^(a+)+$"),
      /unsafe regular expression/,
    ],
    [
      "a star-in-star regular expression",
      (m: RawManifest) => (m.evidence.emails.match = "(a*)*b"),
      /unsafe regular expression/,
    ],
    [
      "a nullable repetition regular expression",
      (m: RawManifest) => (m.evidence.emails.match = "^(a?)+b$"),
      /unsafe regular expression/,
    ],
    [
      "an overlapping alternation inside repetition",
      (m: RawManifest) => (m.evidence.emails.match = "(a|aa)+"),
      /unsafe regular expression/,
    ],
    [
      "overlapping character classes inside repetition",
      (m: RawManifest) => (m.evidence.emails.match = "(\\w|\\d)+"),
      /unsafe regular expression/,
    ],
    [
      "a backreference regular expression",
      (m: RawManifest) => (m.evidence.emails.match = "([a-z]+)\\1+"),
      /unsafe regular expression/,
    ],
    [
      "adjacent overlapping unbounded quantifiers",
      (m: RawManifest) => (m.evidence.emails.match = "a+a+b"),
      /unsafe regular expression/,
    ],
    [
      "grouped adjacent overlapping unbounded quantifiers",
      (m: RawManifest) => (m.evidence.emails.match = "(a+)(a+)b"),
      /unsafe regular expression/,
    ],
    [
      "alternation-wrapped adjacent overlapping unbounded quantifiers",
      (m: RawManifest) => (m.evidence.emails.match = "(a+|b)(a+|c)(a+|d)(a+|e)$"),
      /unsafe regular expression/,
    ],
    [
      "optional-prefixed adjacent overlapping unbounded quantifiers",
      (m: RawManifest) => (m.evidence.emails.match = "(?:x?a+)(?:y?a+)"),
      /unsafe regular expression/,
    ],
    [
      "nullable-separated overlapping unbounded quantifiers (trailing star)",
      (m: RawManifest) => (m.evidence.emails.match = "a+b*b+"),
      /unsafe regular expression/,
    ],
    [
      "nullable-separated overlapping unbounded quantifiers (bridged by star)",
      (m: RawManifest) => (m.evidence.emails.match = "a+b*a+"),
      /unsafe regular expression/,
    ],
    [
      "optional-wrapped adjacent overlapping unbounded quantifiers",
      (m: RawManifest) => (m.evidence.emails.match = "(a+|b)?(a+|c)"),
      /unsafe regular expression/,
    ],
    [
      "an inline modifier regular expression",
      (m: RawManifest) => (m.evidence.emails.match = "(?i:(a|A)+)$"),
      supportsInlineModifiers ? /unsafe regular expression/ : /regular expression/,
    ],
    [
      "an overly long regular expression",
      (m: RawManifest) => (m.evidence.emails.match = "a".repeat(513)),
      /maximum length/,
    ],
    ["another version", (m: RawManifest) => (m.version = 2), /version/],
    ["a repo with quotes", (m: RawManifest) => (m.repo = 'Owner/app" onclick="alert(1)'), /owner\/repo/],
    ["a repo without a slash", (m: RawManifest) => (m.repo = "OwnerOnly"), /owner\/repo/],
    ["a repo with extra path segments", (m: RawManifest) => (m.repo = "Owner/app/extra"), /owner\/repo/],
    [
      "a setup id with quotes",
      (m: RawManifest) => {
        const setup = m.items[0].setup;
        if (setup) setup.id = 'setup" onclick="alert(1)';
      },
      /letters, digits, hyphens, or underscores/,
    ],
    [
      "an action id with quotes",
      (m: RawManifest) => {
        const action = m.items[0].actions?.[0];
        if (action) action.id = 'resend" autofocus onfocus="alert(1)';
      },
      /letters, digits, hyphens, or underscores/,
    ],
    ["a javascript: start URL", (m: RawManifest) => (m.items[1].start = "javascript:alert(1)"), /start/],
    [
      "a mixed-case padded javascript: start URL",
      (m: RawManifest) => (m.items[1].start = "   JaVaScRiPt:alert(1) "),
      /start/,
    ],
    ["a data: start URL", (m: RawManifest) => (m.items[1].start = "data:text/html,<script>alert(1)</script>"), /start/],
    ["a protocol-relative start URL", (m: RawManifest) => (m.items[1].start = "//evil.example/phish"), /start/],
    [
      "a backslash protocol-relative start URL",
      (m: RawManifest) => (m.items[1].start = "/\\evil.example/phish"),
      /start/,
    ],
    ["a cross-origin start URL", (m: RawManifest) => (m.items[1].start = "https://evil.example/orders"), /start/],
    ["a relative start path without leading slash", (m: RawManifest) => (m.items[1].start = "orders/42"), /start/],
    ["a parent traversal manifest id", (m: RawManifest) => (m.id = "../escaped-canary"), /single-segment identifier/],
    ["a manifest id with a forward slash", (m: RawManifest) => (m.id = "a/b"), /single-segment identifier/],
    ["a manifest id with a backslash", (m: RawManifest) => (m.id = "a\\b"), /single-segment identifier/],
    ["a manifest id with a leading dot", (m: RawManifest) => (m.id = ".hidden"), /single-segment identifier/],
    ["a manifest id containing ..", (m: RawManifest) => (m.id = "app..v1"), /single-segment identifier/],
    ["a manifest id with whitespace", (m: RawManifest) => (m.id = "app v1"), /single-segment identifier/],
    ["a manifest id with a null byte", (m: RawManifest) => (m.id = "app\0v1"), /single-segment identifier/],
  ])("refuses %s", (_name, change, message) => {
    const broken = structuredClone(raw);
    change(broken);
    expect(() => parseManifest(broken, hash)).toThrow(ManifestError);
    expect(() => parseManifest(broken, hash)).toThrow(message);
  });

  it("accepts safe relative and same-origin start URLs", () => {
    const withRelative = structuredClone(raw);
    (withRelative as RawManifest).items[1].start = "/orders?status=refunded";
    expect(parseManifest(withRelative, hash).items[1]?.start).toBe("/orders?status=refunded");

    const withOrigin = structuredClone(raw);
    (withOrigin as RawManifest).items[1].start = "http://127.0.0.1:3000/orders/42";
    expect(parseManifest(withOrigin, hash).items[1]?.start).toBe("http://127.0.0.1:3000/orders/42");
  });

  it("rejects inline modifier groups during AST safety analysis", () => {
    for (const pattern of ["(?i:(a|A)+)$", "(?-i:a+)", "(?s:.+)"]) {
      const result = checkEvidenceRegexSafety(pattern);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toMatch(/unsafe regular expression.*inline modifiers/);
      }
    }
  });

  it("accepts safe evidence regular expressions including disjoint alternations and quantifiers", () => {
    for (const pattern of [
      "order placed: (?<order>\\d+) total=(?<total>\\S+)",
      "webhook (?<event>payment\\.[a-z_]+) for order (?<order>\\d+)",
      "(?:foo|bar)+ \\S+\\s+\\S+",
      "(a+b)(a+c)",
      "a".repeat(512),
    ]) {
      const valid = structuredClone(raw);
      valid.evidence.emails.match = pattern;
      expect(() => parseManifest(valid, hash)).not.toThrow();
    }
  });

  it.each(["app-v1", "example-v1", "release_2.0"])("accepts valid manifest id %s", (id) => {
    const valid = structuredClone(raw);
    valid.id = id;
    expect(parseManifest(valid, hash).id).toBe(id);
  });

  it("finds only commands the manifest declares", () => {
    const manifest = parseManifest(raw, hash);
    expect(findCommand(manifest, "invoices.recipients.send", "resend")?.run).toBe("echo resent");
    expect(findCommand(manifest, "invoices.recipients.send", "setup")?.label).toBe("Create the start state");
    expect(findCommand(manifest, "invoices.recipients.send", "rm")).toBeUndefined();
    expect(findCommand(manifest, "nope.item", "resend")).toBeUndefined();
  });
});
