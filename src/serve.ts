import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, type FSWatcher, readFileSync, statSync, watch } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { findCommand, type Manifest, parseManifest } from "./manifest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND_TIMEOUT_MS = 180_000;
const MAX_EVIDENCE_BYTES = 256 * 1024;
const WATCH_DEBOUNCE_MS = 30;

const hash = (input: string) => createHash("sha256").update(input).digest("hex").slice(0, 16);

export function loadManifest(file: string): Manifest {
  return parseManifest(parseYaml(readFileSync(file, "utf8")), hash);
}

export interface EvidenceEntry {
  line: number;
  text: string;
  groups: Record<string, string>;
}

export interface ReadEvidenceResult {
  offset: number;
  entries: EvidenceEntry[];
  truncated: boolean;
  ino?: number;
}

export async function readEvidence(
  file: string,
  match: string | RegExp,
  offset: number,
  options?: { completeLinesOnly?: boolean },
): Promise<ReadEvidenceResult> {
  let size: number;
  let ino: number;
  try {
    const stat = statSync(file);
    size = stat.size;
    ino = stat.ino;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { offset: 0, entries: [], truncated: offset > 0 };
    }
    throw error;
  }
  const truncated = offset > size;
  const start = truncated ? 0 : Math.max(offset, size - MAX_EVIDENCE_BYTES);
  if (start >= size) return { offset: size, entries: [], truncated, ino };
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of createReadStream(file, { start, end: size - 1 })) {
      chunks.push(chunk as Buffer);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { offset: 0, entries: [], truncated: offset > 0 };
    }
    throw error;
  }
  const raw = Buffer.concat(chunks);
  let slice = raw;
  let nextOffset = size;
  if (options?.completeLinesOnly) {
    const lastNewline = raw.lastIndexOf(0x0a);
    if (lastNewline === -1) return { offset: start, entries: [], truncated, ino };
    slice = raw.subarray(0, lastNewline);
    nextOffset = start + lastNewline + 1;
  }
  const pattern = match instanceof RegExp ? match : new RegExp(match);
  const entries: EvidenceEntry[] = [];
  slice
    .toString("utf8")
    .split("\n")
    .forEach((text, line) => {
      const found = pattern.exec(text);
      if (!found) return;
      const groups = Object.fromEntries(
        Object.entries(found.groups ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
      );
      entries.push({ line, text: found[0], groups });
    });
  return { offset: nextOffset, entries, truncated, ino };
}

interface StreamSourceState {
  name: string;
  file: string;
  pattern: RegExp;
  cursor: number;
  ino?: number;
}

function nearestExistingDir(filePath: string): string {
  let dir = path.dirname(filePath);
  while (!existsSync(dir)) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dir;
}

function sendSse(response: ServerResponse, event: "snapshot" | "append" | "reset", payload: unknown) {
  if (response.writableEnded || response.destroyed) return;
  response.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function parseStreamSources(
  url: URL,
  manifest: Manifest,
  baseDir: string,
): { ok: true; sources: StreamSourceState[] } | { ok: false; status: number; error: string } {
  const rawParams = url.searchParams.getAll("source");
  if (rawParams.length === 0) {
    return { ok: false, status: 400, error: "At least one evidence source is required" };
  }
  const seen = new Set<string>();
  const sources: StreamSourceState[] = [];
  for (const param of rawParams) {
    const sep = param.indexOf(":");
    const name = sep >= 0 ? param.slice(0, sep) : param;
    const rawOffset = sep >= 0 ? param.slice(sep + 1) : "0";
    if (!name || seen.has(name)) continue;
    const def = manifest.evidence[name];
    if (!def) return { ok: false, status: 404, error: `No such evidence source: ${name}` };
    const parsedOffset = Number(rawOffset);
    const cursor = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
    seen.add(name);
    sources.push({
      name,
      file: path.resolve(baseDir, def.file),
      pattern: new RegExp(def.match),
      cursor,
    });
  }
  if (sources.length === 0) {
    return { ok: false, status: 400, error: "At least one evidence source is required" };
  }
  return { ok: true, sources };
}

function runCommand(command: string, cwd: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(command, { cwd, shell: true, env: process.env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), COMMAND_TIMEOUT_MS);
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.slice(-8000), stderr: stderr.slice(-8000) });
    });
  });
}

function lastJsonLine(output: string): unknown {
  const lines = output.trim().split("\n").reverse();
  for (const line of lines) {
    try {
      return JSON.parse(line);
    } catch {}
  }
  return undefined;
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export interface ServeOptions {
  manifestFile: string;
  port: number;
  resultsDir: string;
}

export function resolveResultsFile(resultsDir: string, manifestId: string): string | null {
  if (!manifestId || manifestId.includes("\0")) return null;
  const resolvedResultsDir = path.resolve(resultsDir);
  const file = path.resolve(resolvedResultsDir, `${manifestId}.md`);
  const relative = path.relative(resolvedResultsDir, file);
  if (
    relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    relative.includes("/") ||
    relative.includes("\\") ||
    relative.includes(path.sep)
  ) {
    return null;
  }
  return file;
}

export function createVersoServer({ manifestFile, resultsDir }: Omit<ServeOptions, "port">) {
  const baseDir = path.dirname(path.resolve(manifestFile));
  const activeStreams = new Set<() => void>();
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const send = (status: number, payload: unknown, type = "application/json") => {
      response.writeHead(status, { "content-type": type, ...cors });
      response.end(type === "application/json" ? JSON.stringify(payload) : String(payload));
    };
    let manifest: Manifest;
    try {
      manifest = loadManifest(manifestFile);
    } catch (error) {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: (error as Error).message }));
      return;
    }
    const appOrigin = new URL(manifest.app).origin;
    const cors = {
      "access-control-allow-origin": appOrigin,
      "access-control-allow-methods": "GET, POST",
      "access-control-allow-headers": "content-type",
      vary: "origin",
    };
    const url = new URL(request.url ?? "/", "http://verso.local");
    if (request.method === "OPTIONS") return send(204, "", "text/plain");
    if (request.method === "POST" && request.headers.origin !== appOrigin) {
      return send(403, { error: `Only ${appOrigin} may run commands` });
    }

    if (request.method === "GET" && url.pathname === "/verso.js") {
      const file = path.join(ROOT, "dist", "verso.js");
      if (!existsSync(file)) return send(404, "Run npm run build first", "text/plain");
      return send(200, readFileSync(file, "utf8"), "text/javascript");
    }
    if (request.method === "GET" && url.pathname === "/manifest.json") {
      const { cwd: _cwd, ...rest } = manifest;
      return send(200, {
        ...rest,
        items: rest.items.map(({ setup, actions, ...item }) => ({
          ...item,
          setup: setup && { id: setup.id, label: setup.label },
          actions: actions.map(({ id, label }) => ({ id, label })),
        })),
      });
    }
    if (request.method === "GET" && url.pathname === "/evidence/stream") {
      const parsed = parseStreamSources(url, manifest, baseDir);
      if (!parsed.ok) return send(parsed.status, { error: parsed.error });
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        ...cors,
      });
      response.flushHeaders?.();

      let closed = false;
      const watchers = new Map<string, { watcher?: FSWatcher; timer?: ReturnType<typeof setTimeout>; reading: boolean; pending: boolean }>();

      const cleanup = () => {
        if (closed) return;
        closed = true;
        activeStreams.delete(cleanup);
        for (const entry of watchers.values()) {
          if (entry.timer) clearTimeout(entry.timer);
          entry.watcher?.close();
          entry.watcher = undefined;
        }
        watchers.clear();
        if (!response.writableEnded) response.end();
      };

      activeStreams.add(cleanup);
      request.on("close", cleanup);
      response.on("close", cleanup);
      response.on("error", cleanup);

      const byFile = new Map<string, StreamSourceState[]>();
      for (const source of parsed.sources) {
        const list = byFile.get(source.file) ?? [];
        list.push(source);
        byFile.set(source.file, list);
      }

      const processFile = async (filePath: string, sources: StreamSourceState[], isSnapshot: boolean) => {
        const state = watchers.get(filePath);
        if (!state || closed) return;
        if (state.reading) {
          state.pending = true;
          return;
        }
        state.reading = true;
        try {
          for (const source of sources) {
            if (closed) return;
            const prevIno = source.ino;
            let result = await readEvidence(source.file, source.pattern, source.cursor, { completeLinesOnly: true });
            if (closed) return;
            if (isSnapshot) {
              source.cursor = result.offset;
              source.ino = result.ino;
              sendSse(response, "snapshot", { source: source.name, offset: result.offset, entries: result.entries });
              continue;
            }
            const replaced = prevIno !== undefined && result.ino !== undefined && result.ino !== prevIno;
            if (replaced && !result.truncated && source.cursor > 0) {
              result = await readEvidence(source.file, source.pattern, 0, { completeLinesOnly: true });
              if (closed) return;
            }
            if (replaced || result.truncated) {
              source.cursor = result.offset;
              source.ino = result.ino;
              sendSse(response, "reset", { source: source.name, offset: result.offset, entries: result.entries });
            } else {
              source.cursor = result.offset;
              source.ino = result.ino;
              if (result.entries.length > 0) {
                sendSse(response, "append", { source: source.name, offset: result.offset, entries: result.entries });
              }
            }
          }
        } finally {
          state.reading = false;
          if (state.pending && !closed) {
            state.pending = false;
            void processFile(filePath, sources, false);
          }
        }
      };

      const schedule = (filePath: string, sources: StreamSourceState[]) => {
        const state = watchers.get(filePath);
        if (!state || closed) return;
        if (state.timer) clearTimeout(state.timer);
        state.timer = setTimeout(() => {
          state.timer = undefined;
          void processFile(filePath, sources, false);
        }, WATCH_DEBOUNCE_MS);
      };

      const attachWatcher = (filePath: string, sources: StreamSourceState[]) => {
        const state = watchers.get(filePath);
        if (!state || closed) return;
        state.watcher?.close();
        state.watcher = undefined;

        const targetExists = existsSync(filePath);
        const watchTarget = targetExists ? filePath : nearestExistingDir(filePath);
        const watchingFile = targetExists;
        try {
          const watcher = watch(watchTarget, (eventType) => {
            if (closed) return;
            if (watchingFile) {
              if (eventType === "rename") {
                attachWatcher(filePath, sources);
              }
              schedule(filePath, sources);
            } else {
              if (existsSync(filePath)) {
                attachWatcher(filePath, sources);
                schedule(filePath, sources);
              } else if (nearestExistingDir(filePath) !== watchTarget) {
                attachWatcher(filePath, sources);
              }
            }
          });
          watcher.on("error", () => {
            if (closed) return;
            attachWatcher(filePath, sources);
            schedule(filePath, sources);
          });
          state.watcher = watcher;
        } catch {
          if (!closed && watchingFile) {
            attachWatcher(filePath, sources);
          }
        }
      };

      for (const [filePath, sources] of byFile) {
        watchers.set(filePath, { reading: false, pending: false });
        attachWatcher(filePath, sources);
      }
      await Promise.all([...byFile.entries()].map(([filePath, sources]) => processFile(filePath, sources, true)));
      return;
    }
    const evidence = url.pathname.match(/^\/evidence\/([\w-]+)$/);
    if (request.method === "GET" && evidence) {
      const source = manifest.evidence[evidence[1]];
      if (!source) return send(404, { error: "No such evidence source" });
      const offset = Number(url.searchParams.get("offset") ?? "-1");
      const file = path.resolve(baseDir, source.file);
      if (offset < 0) return send(200, { offset: existsSync(file) ? statSync(file).size : 0, entries: [] });
      const { offset: nextOffset, entries } = await readEvidence(file, source.match, offset);
      return send(200, { offset: nextOffset, entries });
    }
    const run = url.pathname.match(/^\/run\/([\w.-]+)\/([\w-]+)$/);
    if (request.method === "POST" && run) {
      const command = findCommand(manifest, run[1], run[2]);
      if (!command) return send(404, { error: "No such command in the manifest" });
      const result = await runCommand(command.run, path.resolve(baseDir, manifest.cwd ?? "."));
      return send(result.code === 0 ? 200 : 500, { ...result, json: lastJsonLine(result.stdout) });
    }
    if (request.method === "POST" && url.pathname === "/results") {
      const file = resolveResultsFile(resultsDir, manifest.id);
      if (!file) return send(400, { error: "Invalid results file path" });
      const markdown = await body(request);
      await mkdir(path.resolve(resultsDir), { recursive: true });
      await writeFile(file, markdown);
      return send(200, { file });
    }
    send(404, { error: "Not found" });
  });
  server.on("close", () => {
    for (const cleanup of [...activeStreams]) cleanup();
  });
  return server;
}

function arg(name: string, fallback?: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : fallback;
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifestFile = arg("manifest");
  const port = Number(arg("port", "4870"));
  const manifest = loadManifest(manifestFile);
  const server = createVersoServer({
    manifestFile,
    resultsDir: arg("results", path.join(ROOT, "results")),
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`verso: ${manifest.title}, ${manifest.items.length} items`);
    console.log(`verso: serving http://127.0.0.1:${port}/verso.js for ${manifest.app}`);
  });
}
