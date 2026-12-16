import { validateEvidenceRegex } from "./regex";

export type Vote = "pass" | "fail" | "skip";

export interface Command {
  id: string;
  label: string;
  run: string;
}

export interface Evidence {
  file: string;
  match: string;
  label: string;
}

export interface Item {
  id: string;
  title: string;
  pr?: number;
  tags: string[];
  start?: string;
  setup?: Command;
  steps: string[];
  expect: string;
  evidence: string[];
  actions: Command[];
  hash: string;
}

export interface Manifest {
  version: 1;
  id: string;
  title: string;
  repo?: string;
  app: string;
  cwd?: string;
  evidence: Record<string, Evidence>;
  items: Item[];
}

export class ManifestError extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(source: Record<string, unknown>, key: string, where: string): string {
  const value = source[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ManifestError(`${where}: "${key}" must be a non-empty string`);
  }
  return value;
}

function optionalText(source: Record<string, unknown>, key: string, where: string) {
  return source[key] === undefined ? undefined : text(source, key, where);
}

function command(value: unknown, where: string): Command {
  if (!isObject(value)) throw new ManifestError(`${where} must be an object`);
  return {
    id: optionalText(value, "id", where) ?? "setup",
    label: text(value, "label", where),
    run: text(value, "run", where),
  };
}

function item(value: unknown, index: number, evidence: Record<string, Evidence>): Omit<Item, "hash"> {
  const where = `items[${index}]`;
  if (!isObject(value)) throw new ManifestError(`${where} must be an object`);
  const id = text(value, "id", where);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(id)) {
    throw new ManifestError(`${where}: id "${id}" must look like screen.element.case`);
  }
  const steps = value.steps;
  if (!Array.isArray(steps) || steps.length === 0 || steps.some((s) => typeof s !== "string")) {
    throw new ManifestError(`${where}: "steps" must be a non-empty list of strings`);
  }
  const evidenceKeys = value.evidence ?? [];
  if (!Array.isArray(evidenceKeys)) throw new ManifestError(`${where}: "evidence" must be a list`);
  for (const key of evidenceKeys) {
    if (!evidence[key]) throw new ManifestError(`${where}: evidence "${key}" is not declared`);
  }
  const pr = value.pr;
  if (pr !== undefined && (typeof pr !== "number" || !Number.isInteger(pr))) {
    throw new ManifestError(`${where}: "pr" must be an integer`);
  }
  const actions = value.actions ?? [];
  if (!Array.isArray(actions)) throw new ManifestError(`${where}: "actions" must be a list`);
  return {
    id,
    title: text(value, "title", where),
    pr,
    tags: Array.isArray(value.tags) ? value.tags.map(String) : [],
    start: optionalText(value, "start", where),
    setup: value.setup === undefined ? undefined : command(value.setup, `${where}.setup`),
    steps,
    expect: text(value, "expect", where),
    evidence: evidenceKeys.map(String),
    actions: actions.map((a, i) => command(a, `${where}.actions[${i}]`)),
  };
}

export function parseManifest(value: unknown, hash: (input: string) => string): Manifest {
  if (!isObject(value)) throw new ManifestError("manifest must be an object");
  if (value.version !== 1) throw new ManifestError('manifest: "version" must be 1');
  const evidence: Record<string, Evidence> = {};
  if (value.evidence !== undefined) {
    if (!isObject(value.evidence)) throw new ManifestError('manifest: "evidence" must be an object');
    for (const [key, source] of Object.entries(value.evidence)) {
      if (!isObject(source)) throw new ManifestError(`evidence.${key} must be an object`);
      const match = text(source, "match", `evidence.${key}`);
      const check = validateEvidenceRegex(match);
      if (!check.ok) {
        throw new ManifestError(`evidence.${key}: ${check.reason}`);
      }
      evidence[key] = {
        file: text(source, "file", `evidence.${key}`),
        match,
        label: optionalText(source, "label", `evidence.${key}`) ?? key,
      };
    }
  }
  if (!Array.isArray(value.items) || value.items.length === 0) {
    throw new ManifestError('manifest: "items" must be a non-empty list');
  }
  const items = value.items.map((raw, index) => {
    const parsed = item(raw, index, evidence);
    return { ...parsed, hash: hash(JSON.stringify(parsed)) };
  });
  const ids = new Set<string>();
  for (const { id } of items) {
    if (ids.has(id)) throw new ManifestError(`manifest: item id "${id}" appears twice`);
    ids.add(id);
  }
  const id = text(value, "id", "manifest");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id) || id.includes("..")) {
    throw new ManifestError(
      `manifest: id "${id}" must be a single-segment identifier (letters, digits, ".", "_", "-") without ".."`,
    );
  }
  return {
    version: 1,
    id,
    title: text(value, "title", "manifest"),
    repo: optionalText(value, "repo", "manifest"),
    app: text(value, "app", "manifest"),
    cwd: optionalText(value, "cwd", "manifest"),
    evidence,
    items,
  };
}

export function findCommand(manifest: Manifest, itemId: string, commandId: string): Command | undefined {
  const found = manifest.items.find((i) => i.id === itemId);
  if (!found) return undefined;
  if (found.setup && found.setup.id === commandId) return found.setup;
  return found.actions.find((a) => a.id === commandId);
}
