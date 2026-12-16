import type { Item, Manifest, Vote } from "./manifest";

export interface Record {
  vote: Vote;
  hash: string;
  note?: string;
  at: string;
}

export type Records = { [itemId: string]: Record };

export type Status = "pass" | "fail" | "pending";

const BLOCKING_SKIP_TAGS = ["money", "auth"];

export class NoteRequired extends Error {}

export function castVote(records: Records, item: Item, vote: Vote, note: string | undefined, now: Date): Records {
  const trimmed = note?.trim();
  if (vote === "fail" && !trimmed) {
    throw new NoteRequired("A failed check needs a note that says what is wrong.");
  }
  if (vote === "skip" && skipBlocks(item) && !trimmed) {
    throw new NoteRequired("Skipping this check blocks the release and needs a note.");
  }
  return {
    ...records,
    [item.id]: { vote, hash: item.hash, note: trimmed || undefined, at: now.toISOString() },
  };
}

export function currentVote(records: Records, item: Item): Record | undefined {
  const record = records[item.id];
  return record && record.hash === item.hash ? record : undefined;
}

export function skipBlocks(item: Item): boolean {
  return item.tags.some((tag) => BLOCKING_SKIP_TAGS.includes(tag));
}

export interface Summary {
  status: Status;
  passed: number;
  failed: number;
  skipped: number;
  blockedSkips: number;
  open: number;
  total: number;
  text: string;
}

export function summarize(manifest: Manifest, records: Records): Summary {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let blockedSkips = 0;
  let open = 0;
  for (const item of manifest.items) {
    const record = currentVote(records, item);
    if (!record) open += 1;
    else if (record.vote === "pass") passed += 1;
    else if (record.vote === "fail") failed += 1;
    else {
      skipped += 1;
      if (skipBlocks(item)) blockedSkips += 1;
    }
  }
  const total = manifest.items.length;
  const status: Status = failed > 0 || blockedSkips > 0 ? "fail" : open > 0 ? "pending" : "pass";
  return {
    status,
    passed,
    failed,
    skipped,
    blockedSkips,
    open,
    total,
    text: `verso: ${passed}/${total} passed, ${failed} failed, ${skipped} skipped`,
  };
}

const MARK: { [vote in Vote]: string } = { pass: "✅ pass", fail: "❌ fail", skip: "⏭️ skip" };

export function toMarkdown(manifest: Manifest, records: Records): string {
  const summary = summarize(manifest, records);
  const lines = [`## ${manifest.title}`, "", `**${summary.text}** (${summary.status})`, ""];
  for (const item of manifest.items) {
    const record = currentVote(records, item);
    const pr = item.pr ? ` (#${item.pr})` : "";
    const mark = record ? MARK[record.vote] : "⬜ open";
    lines.push(`- ${mark}: ${item.title}${pr}`);
    if (record?.note) lines.push(`  - Note: ${record.note}`);
    if (record?.vote === "skip" && skipBlocks(item)) {
      lines.push(`  - A skip on a ${item.tags.join("/")} item blocks the release.`);
    }
  }
  return `${lines.join("\n")}\n`;
}
