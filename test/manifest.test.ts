import { describe, expect, it } from "vitest";
import { findCommand, ManifestError, parseManifest } from "../src/manifest";
import { hash, raw } from "./fixtures";

type RawManifest = typeof raw;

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
    const first = changed.items[0];
    if (!first) throw new Error("expected first item");
    first.expect = "Three emails";
    expect(parseManifest(changed, (s) => s).items[0]?.hash).not.toBe(before);
  });

  it.each<[string, (m: RawManifest) => void, RegExp]>([
    [
      "an unknown evidence source",
      (m) => {
        m.items[0].evidence = ["logs"];
      },
      /not declared/,
    ],
    [
      "a duplicate item id",
      (m) => {
        m.items[1].id = m.items[0].id;
      },
      /appears twice/,
    ],
    [
      "an id without a dot",
      (m) => {
        m.items[1].id = "flat";
      },
      /screen\.element\.case/,
    ],
    [
      "an item with no steps",
      (m) => {
        m.items[1].steps = [];
      },
      /steps/,
    ],
    [
      "a bad regular expression",
      (m) => {
        m.evidence.emails.match = "(";
      },
      /regular expression/,
    ],
    [
      "another version",
      (m) => {
        m.version = 2;
      },
      /version/,
    ],
    [
      "a parent traversal manifest id",
      (m) => {
        m.id = "../escaped-canary";
      },
      /single-segment identifier/,
    ],
    [
      "a manifest id with a forward slash",
      (m) => {
        m.id = "a/b";
      },
      /single-segment identifier/,
    ],
    [
      "a manifest id with a backslash",
      (m) => {
        m.id = "a\\b";
      },
      /single-segment identifier/,
    ],
    [
      "a manifest id with a leading dot",
      (m) => {
        m.id = ".hidden";
      },
      /single-segment identifier/,
    ],
    [
      "a manifest id containing ..",
      (m) => {
        m.id = "app..v1";
      },
      /single-segment identifier/,
    ],
    [
      "a manifest id with whitespace",
      (m) => {
        m.id = "app v1";
      },
      /single-segment identifier/,
    ],
    [
      "a manifest id with a null byte",
      (m) => {
        m.id = "app\0v1";
      },
      /single-segment identifier/,
    ],
  ])("refuses %s", (_name, change, message) => {
    const broken = structuredClone(raw);
    change(broken);
    expect(() => parseManifest(broken, hash)).toThrow(ManifestError);
    expect(() => parseManifest(broken, hash)).toThrow(message);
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
