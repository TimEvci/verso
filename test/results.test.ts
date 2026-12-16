import { describe, expect, it } from "vitest";
import { parseManifest } from "../src/manifest";
import { castVote, currentVote, NoteRequired, summarize, toMarkdown } from "../src/results";
import { hash, raw } from "./fixtures";

const now = new Date("2026-12-16T10:00:00Z");
const manifest = parseManifest(raw, hash);
const [money, plain] = manifest.items as [(typeof manifest.items)[0], (typeof manifest.items)[0]];

describe("votes", () => {
  it("a failed check needs a note", () => {
    expect(() => castVote({}, plain, "fail", "  ", now)).toThrow(NoteRequired);
    expect(castVote({}, plain, "fail", " button stays grey ", now)[plain.id]?.note).toBe("button stays grey");
  });

  it("a vote counts only while the item's hash matches", () => {
    const records = castVote({}, plain, "pass", undefined, now);
    expect(currentVote(records, plain)?.vote).toBe("pass");
    expect(currentVote(records, { ...plain, hash: "changed" })).toBeUndefined();
  });

  it("is pending while an item has no vote", () => {
    const records = castVote({}, money, "pass", undefined, now);
    expect(summarize(manifest, records)).toMatchObject({ status: "pending", passed: 1, open: 1 });
  });

  it("passes when every item passed or a plain item was skipped", () => {
    let records = castVote({}, money, "pass", undefined, now);
    records = castVote(records, plain, "skip", undefined, now);
    expect(summarize(manifest, records)).toMatchObject({
      status: "pass",
      text: "verso: 1/2 passed, 0 failed, 1 skipped",
    });
  });

  it("fails on any failed item", () => {
    let records = castVote({}, money, "pass", undefined, now);
    records = castVote(records, plain, "fail", "nothing happened", now);
    expect(summarize(manifest, records).status).toBe("fail");
  });

  it("a skipped money item blocks the release", () => {
    let records = castVote({}, money, "skip", undefined, now);
    records = castVote(records, plain, "pass", undefined, now);
    expect(summarize(manifest, records).status).toBe("fail");
    expect(toMarkdown(manifest, records)).toContain("A skip on a money item blocks the release.");
  });

  it("writes the results as Markdown with notes and PR numbers", () => {
    const records = castVote({}, plain, "fail", "no payout", now);
    const markdown = toMarkdown(manifest, records);
    expect(markdown).toContain("## App v1");
    expect(markdown).toContain("- ⬜ open: Extra recipients get the invoice (#12)");
    expect(markdown).toContain("- ❌ fail: Unarchive releases payouts\n  - Note: no payout");
  });
});
