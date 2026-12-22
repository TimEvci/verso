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
      blockedSkips: 0,
      text: "verso: 1/2 passed, 0 failed, 1 skipped",
    });
  });

  it("fails on any failed item", () => {
    let records = castVote({}, money, "pass", undefined, now);
    records = castVote(records, plain, "fail", "nothing happened", now);
    expect(summarize(manifest, records)).toMatchObject({ status: "fail", failed: 1, blockedSkips: 0 });
  });

  it("skipping a money or auth item requires a note", () => {
    const auth = { ...plain, id: "auth.login", tags: ["auth"] };
    expect(() => castVote({}, money, "skip", undefined, now)).toThrow(NoteRequired);
    expect(() => castVote({}, money, "skip", "   ", now)).toThrow(NoteRequired);
    expect(() => castVote({}, auth, "skip", "", now)).toThrow(NoteRequired);
    expect(castVote({}, money, "skip", " sandbox down ", now)[money.id]?.note).toBe("sandbox down");
    expect(castVote({}, auth, "skip", "SSO maintenance", now)[auth.id]?.note).toBe("SSO maintenance");
  });

  it("a skipped money item blocks the release", () => {
    let records = castVote({}, money, "skip", "sandbox down", now);
    records = castVote(records, plain, "pass", undefined, now);
    expect(summarize(manifest, records)).toMatchObject({
      status: "fail",
      passed: 1,
      failed: 0,
      skipped: 1,
      blockedSkips: 1,
    });
    expect(toMarkdown(manifest, records)).toContain("A skip on a money item blocks the release.");
  });

  it("counts multiple blocking skips across money and auth tags", () => {
    const authManifest = parseManifest(
      {
        ...raw,
        items: [
          ...raw.items,
          {
            id: "auth.session.revoke",
            title: "Revoked session logs out",
            tags: ["auth"],
            steps: ["Revoke"],
            expect: "Logged out",
          },
        ],
      },
      hash,
    );
    const [moneyItem, plainItem, authItem] = authManifest.items as [
      (typeof authManifest.items)[0],
      (typeof authManifest.items)[0],
      (typeof authManifest.items)[0],
    ];
    let records = castVote({}, moneyItem, "skip", "sandbox down", now);
    records = castVote(records, plainItem, "skip", undefined, now);
    records = castVote(records, authItem, "skip", "SSO maintenance", now);
    expect(summarize(authManifest, records)).toMatchObject({
      status: "fail",
      passed: 0,
      failed: 0,
      skipped: 3,
      blockedSkips: 2,
    });
  });

  it("writes the results as Markdown with notes and PR numbers", () => {
    const records = castVote({}, plain, "fail", "no payout", now);
    const markdown = toMarkdown(manifest, records);
    expect(markdown).toContain("## App v1");
    expect(markdown).toContain("- ⬜ open: Extra recipients get the invoice (#12)");
    expect(markdown).toContain("- ❌ fail: Unarchive releases payouts\n  - Note: no payout");
  });
});
