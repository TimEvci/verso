import { describe, expect, it } from "vitest";
import { findCommand, ManifestError, parseManifest } from "../src/manifest";
import { hash, raw } from "./fixtures";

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
    ["an unknown evidence source", (m: any) => (m.items[0].evidence = ["logs"]), /not declared/],
    ["a duplicate item id", (m: any) => (m.items[1].id = m.items[0].id), /appears twice/],
    ["an id without a dot", (m: any) => (m.items[1].id = "flat"), /screen\.element\.case/],
    ["an item with no steps", (m: any) => (m.items[1].steps = []), /steps/],
    ["a bad regular expression", (m: any) => (m.evidence.emails.match = "("), /regular expression/],
    ["a nested quantifier regular expression", (m: any) => (m.evidence.emails.match = "^(a+)+$"), /unsafe regular expression/],
    ["a star-in-star regular expression", (m: any) => (m.evidence.emails.match = "(a*)*b"), /unsafe regular expression/],
    ["a nullable repetition regular expression", (m: any) => (m.evidence.emails.match = "^(a?)+b$"), /unsafe regular expression/],
    ["an overlapping alternation inside repetition", (m: any) => (m.evidence.emails.match = "(a|aa)+"), /unsafe regular expression/],
    ["overlapping character classes inside repetition", (m: any) => (m.evidence.emails.match = "(\\w|\\d)+"), /unsafe regular expression/],
    ["a backreference regular expression", (m: any) => (m.evidence.emails.match = "([a-z]+)\\1+"), /unsafe regular expression/],
    ["adjacent overlapping unbounded quantifiers", (m: any) => (m.evidence.emails.match = "a+a+b"), /unsafe regular expression/],
    ["grouped adjacent overlapping unbounded quantifiers", (m: any) => (m.evidence.emails.match = "(a+)(a+)b"), /unsafe regular expression/],
    ["an overly long regular expression", (m: any) => (m.evidence.emails.match = "a".repeat(513)), /maximum length/],
    ["another version", (m: any) => (m.version = 2), /version/],
  ])("refuses %s", (_name, change, message) => {
    const broken = structuredClone(raw);
    change(broken);
    expect(() => parseManifest(broken, hash)).toThrow(ManifestError);
    expect(() => parseManifest(broken, hash)).toThrow(message);
  });

  it("accepts safe evidence regular expressions including disjoint alternations and quantifiers", () => {
    for (const pattern of [
      "order placed: (?<order>\\d+) total=(?<total>\\S+)",
      "webhook (?<event>payment\\.[a-z_]+) for order (?<order>\\d+)",
      "(?:foo|bar)+ \\S+\\s+\\S+",
      "a".repeat(512),
    ]) {
      const valid = structuredClone(raw);
      valid.evidence.emails.match = pattern;
      expect(() => parseManifest(valid, hash)).not.toThrow();
    }
  });

  it("finds only commands the manifest declares", () => {
    const manifest = parseManifest(raw, hash);
    expect(findCommand(manifest, "invoices.recipients.send", "resend")?.run).toBe("echo resent");
    expect(findCommand(manifest, "invoices.recipients.send", "setup")?.label).toBe("Create the start state");
    expect(findCommand(manifest, "invoices.recipients.send", "rm")).toBeUndefined();
    expect(findCommand(manifest, "nope.item", "resend")).toBeUndefined();
  });
});
