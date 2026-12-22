import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, type FSWatcher, readFileSync, watch } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { parse as parseYaml } from "yaml";
import { findCommand, type Manifest, parseManifest } from "./manifest";
import { validateEvidenceRegex } from "./regex";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND_TIMEOUT_MS = 180_000;
const WATCH_DEBOUNCE_MS = 50;
const EVIDENCE_WATCH_DEBOUNCE_MS = 30;
export const MAX_EVIDENCE_BYTES = 256 * 1024;
export const MAX_EVIDENCE_LINE_LENGTH = 16 * 1024;
export const MAX_EVIDENCE_TIME_MS = 200;
export const MAX_RESULTS_BYTES = 1024 * 1024;

export class PayloadTooLargeError extends Error {}

const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export function isAllowedHost(hostHeader: string | undefined): boolean {
  if (!hostHeader || /[\s@/?#\\]/.test(hostHeader)) return false;
  try {
    const parsed = new URL(`http://${hostHeader}`);
    if (
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return false;
    }
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return ALLOWED_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

const hash = (input: string) => createHash("sha256").update(input).digest("hex").slice(0, 16);

interface FileStatKey {
  mtimeMs: number;
  size: number;
  ino: number;
}

type ManifestSnapshot =
  | {
      ok: true;
      manifest: Manifest;
      appOrigin: string;
      cors: Record<string, string>;
      manifestJson: Buffer;
    }
  | {
      ok: false;
      error: string;
    };

interface BundleSnapshot {
  content: Buffer;
  gzip: Buffer;
  etag: string;
}

function makeBundleSnapshot(content: Buffer): BundleSnapshot {
  return {
    content,
    gzip: gzipSync(content),
    etag: `"${createHash("sha256").update(content).digest("hex").slice(0, 16)}"`,
  };
}

const sameStat = (a: FileStatKey, b: FileStatKey) => a.mtimeMs === b.mtimeMs && a.size === b.size && a.ino === b.ino;

const isEnoent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function fileStat(file: string): Promise<{ size: number; ino: number } | undefined> {
  try {
    const stats = await stat(file);
    return { size: stats.size, ino: stats.ino };
  } catch (error) {
    if (isEnoent(error)) return undefined;
    throw error;
  }
}

async function fileSize(file: string): Promise<number | undefined> {
  return (await fileStat(file))?.size;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function nearestExistingDir(filePath: string): Promise<string> {
  let dir = path.dirname(filePath);
  while (!(await pathExists(dir))) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dir;
}

function sanitizeManifest(manifest: Manifest) {
  const { cwd: _cwd, ...rest } = manifest;
  return {
    ...rest,
    items: rest.items.map(({ setup, actions, ...item }) => ({
      ...item,
      setup: setup && { id: setup.id, label: setup.label },
      actions: actions.map(({ id, label }) => ({ id, label })),
    })),
  };
}

async function loadManifestSnapshot(file: string): Promise<ManifestSnapshot> {
  try {
    const raw = await readFile(file, "utf8");
    const manifest = parseManifest(parseYaml(raw), hash);
    const appOrigin = new URL(manifest.app).origin;
    const cors = {
      "access-control-allow-origin": appOrigin,
      "access-control-allow-methods": "GET, POST",
      "access-control-allow-headers": "content-type",
      vary: "origin",
    };
    return {
      ok: true,
      manifest,
      appOrigin,
      cors,
      manifestJson: Buffer.from(JSON.stringify(sanitizeManifest(manifest)), "utf8"),
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

export function loadManifest(file: string): Manifest {
  return parseManifest(parseYaml(readFileSync(file, "utf8")), hash);
}

export interface EvidenceEntry {
  line: number;
  text: string;
  groups: Record<string, string>;
}

export function parseEvidenceOffset(raw: string | null): number | null {
  if (raw === null) return -1;
  if (!/^-?\d+$/.test(raw)) return null;
  const offset = Number(raw);
  if (!Number.isSafeInteger(offset)) return null;
  return offset === 0 ? 0 : offset;
}

async function readEvidenceInternal(
  file: string,
  match: string | RegExp,
  offset: number,
): Promise<{ offset: number; entries: EvidenceEntry[]; reset: boolean; ino?: number }> {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError(`Invalid evidence offset: ${offset}`);
  }
  const stats = await fileStat(file);
  if (stats === undefined) return { offset: 0, entries: [], reset: true };
  const { size, ino } = stats;
  const reset = offset > size;
  const start = reset ? 0 : Math.max(offset, size - MAX_EVIDENCE_BYTES);
  if (start >= size) return { offset: size, entries: [], reset, ino };
  const chunks: Buffer[] = [];
  for await (const chunk of createReadStream(file, { start, end: size - 1 })) {
    chunks.push(chunk as Buffer);
  }
  let pattern: RegExp;
  if (typeof match === "string") {
    const check = validateEvidenceRegex(match);
    if (!check.ok) throw new Error(check.reason);
    pattern = new RegExp(match);
  } else {
    pattern = match;
  }
  const buffer = Buffer.concat(chunks);
  const lastNewline = buffer.lastIndexOf(0x0a);
  if (lastNewline === -1) return { offset: start, entries: [], reset, ino };
  const entries: EvidenceEntry[] = [];
  const lines = buffer.subarray(0, lastNewline).toString("utf8").split("\n");
  const startedAt = performance.now();
  for (let line = 0; line < lines.length; line++) {
    if (performance.now() - startedAt > MAX_EVIDENCE_TIME_MS) break;
    const rawLine = lines[line]!;
    const text = rawLine.length > MAX_EVIDENCE_LINE_LENGTH ? rawLine.slice(0, MAX_EVIDENCE_LINE_LENGTH) : rawLine;
    const found = pattern.exec(text);
    if (!found) continue;
    const groups = Object.fromEntries(
      Object.entries(found.groups ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    entries.push({ line, text: found[0], groups });
  }
  return { offset: start + lastNewline + 1, entries, reset, ino };
}

export async function readEvidence(
  file: string,
  match: string,
  offset: number,
): Promise<{ offset: number; entries: EvidenceEntry[]; reset: boolean }> {
  const { offset: nextOffset, entries, reset } = await readEvidenceInternal(file, match, offset);
  return { offset: nextOffset, entries, reset };
}

interface StreamSourceState {
  name: string;
  file: string;
  pattern: RegExp;
  cursor: number;
  ino?: number;
}

function sendSse(response: ServerResponse, event: string, payload: unknown) {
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
    const colon = param.indexOf(":");
    const name = (colon >= 0 ? param.slice(0, colon) : param).trim();
    const rawOffset = colon >= 0 ? param.slice(colon + 1) : "0";
    if (!name || seen.has(name)) continue;
    const def = manifest.evidence[name];
    if (!def) return { ok: false, status: 404, error: `No such evidence source: ${name}` };
    const check = validateEvidenceRegex(def.match);
    if (!check.ok) return { ok: false, status: 400, error: check.reason };
    const parsedOffset = Number(rawOffset);
    const cursor = Number.isSafeInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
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

async function body(request: IncomingMessage, maxBytes = MAX_RESULTS_BYTES): Promise<string> {
  const contentLength = request.headers["content-length"];
  if (contentLength !== undefined) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new PayloadTooLargeError(`Request body exceeds ${maxBytes} bytes`);
    }
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError(`Request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

export interface ServeOptions {
  manifestFile: string;
  port: number;
  resultsDir: string;
  bundleFile?: string;
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return header
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .includes(etag);
}

function acceptsGzip(header: string | string[] | undefined): boolean {
  const value = Array.isArray(header) ? header.join(",") : (header ?? "");
  return /\bgzip\b/i.test(value);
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

export function createVersoServer({
  manifestFile,
  resultsDir,
  bundleFile = path.join(ROOT, "dist", "verso.js"),
}: Omit<ServeOptions, "port">) {
  const resolvedManifest = path.resolve(manifestFile);
  const baseDir = path.dirname(resolvedManifest);
  const manifestBasename = path.basename(resolvedManifest);
  const resolvedBundle = path.resolve(bundleFile);
  const distDir = path.dirname(resolvedBundle);
  const bundleBasename = path.basename(resolvedBundle);

  let closed = false;

  let manifestSnapshot: ManifestSnapshot | null = null;
  let manifestReloadInFlight: Promise<ManifestSnapshot> | null = null;
  let manifestReloadQueued = false;
  let manifestWatcher: FSWatcher | null = null;
  let manifestWatchFailed = false;
  let manifestDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  function reloadManifest(queueIfInFlight = true): Promise<ManifestSnapshot> {
    if (manifestReloadInFlight) {
      if (queueIfInFlight) manifestReloadQueued = true;
      return manifestReloadInFlight;
    }
    manifestReloadInFlight = (async () => {
      try {
        while (true) {
          manifestReloadQueued = false;
          const next = await loadManifestSnapshot(resolvedManifest);
          manifestSnapshot = next;
          if (!manifestReloadQueued || closed) return next;
        }
      } finally {
        manifestReloadInFlight = null;
      }
    })();
    return manifestReloadInFlight;
  }

  function scheduleManifestReload() {
    if (closed) return;
    if (manifestDebounceTimer) clearTimeout(manifestDebounceTimer);
    manifestDebounceTimer = setTimeout(() => {
      manifestDebounceTimer = null;
      if (!closed) void reloadManifest(true);
    }, WATCH_DEBOUNCE_MS);
  }

  function startManifestWatcher() {
    if (closed || manifestWatcher) return;
    try {
      const watcher = watch(baseDir, (_eventType, filename) => {
        if (filename === null || filename.toString() === manifestBasename) {
          scheduleManifestReload();
        }
      });
      watcher.on("error", () => {
        manifestWatchFailed = true;
        watcher.close();
        if (manifestWatcher === watcher) manifestWatcher = null;
      });
      manifestWatcher = watcher;
      manifestWatchFailed = false;
    } catch {
      manifestWatchFailed = true;
    }
  }

  async function getManifestSnapshot(): Promise<ManifestSnapshot> {
    if (!manifestWatcher && !manifestWatchFailed && !closed) {
      startManifestWatcher();
    }
    if (manifestWatchFailed) {
      const next = await reloadManifest(true);
      if (next.ok && !manifestWatcher && !closed) startManifestWatcher();
      return next;
    }
    if (manifestSnapshot !== null) return manifestSnapshot;
    return reloadManifest(false);
  }

  let bundleSnapshot: BundleSnapshot | null = null;
  let bundleLoaded = false;
  let bundleStat: FileStatKey | null = null;
  let bundleReloadInFlight: Promise<BundleSnapshot | null> | null = null;
  let bundleReloadQueued = false;
  let bundleWatcher: FSWatcher | null = null;
  let bundleWatchFailed = false;
  let bundleDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  async function readBundleSnapshot(): Promise<BundleSnapshot | null> {
    try {
      return makeBundleSnapshot(await readFile(resolvedBundle));
    } catch (error) {
      if (isEnoent(error)) return null;
      throw error;
    }
  }

  function reloadBundle(queueIfInFlight = true): Promise<BundleSnapshot | null> {
    if (bundleReloadInFlight) {
      if (queueIfInFlight) bundleReloadQueued = true;
      return bundleReloadInFlight;
    }
    bundleReloadInFlight = (async () => {
      try {
        while (true) {
          bundleReloadQueued = false;
          const next = await readBundleSnapshot();
          bundleSnapshot = next;
          bundleLoaded = true;
          if (!bundleReloadQueued || closed) return next;
        }
      } finally {
        bundleReloadInFlight = null;
      }
    })();
    return bundleReloadInFlight;
  }

  function scheduleBundleReload() {
    if (closed) return;
    if (bundleDebounceTimer) clearTimeout(bundleDebounceTimer);
    bundleDebounceTimer = setTimeout(() => {
      bundleDebounceTimer = null;
      if (!closed) void reloadBundle(true);
    }, WATCH_DEBOUNCE_MS);
  }

  function startBundleWatcher() {
    if (closed || bundleWatcher) return;
    try {
      const watcher = watch(distDir, (_eventType, filename) => {
        if (filename === null || filename.toString() === bundleBasename) {
          scheduleBundleReload();
        }
      });
      watcher.on("error", () => {
        bundleWatchFailed = true;
        watcher.close();
        if (bundleWatcher === watcher) bundleWatcher = null;
      });
      bundleWatcher = watcher;
      bundleWatchFailed = false;
    } catch {
      bundleWatchFailed = true;
    }
  }

  async function getBundle(): Promise<BundleSnapshot | null> {
    if (!bundleWatcher && !bundleWatchFailed && !closed) {
      startBundleWatcher();
    }
    if (bundleWatchFailed) {
      try {
        const stats = await stat(resolvedBundle);
        const info: FileStatKey = { mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino };
        if (!bundleLoaded || !bundleStat || !sameStat(bundleStat, info) || bundleSnapshot === null) {
          bundleSnapshot = makeBundleSnapshot(await readFile(resolvedBundle));
          bundleStat = info;
          bundleLoaded = true;
        }
        if (!bundleWatcher && !closed) startBundleWatcher();
        return bundleSnapshot;
      } catch (error) {
        if (isEnoent(error)) {
          bundleSnapshot = null;
          bundleStat = null;
          bundleLoaded = true;
          return null;
        }
        throw error;
      }
    }
    if (bundleLoaded) return bundleSnapshot;
    return reloadBundle(false);
  }

  const activeStreams = new Set<() => void>();
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    let corsHeaders: Record<string, string> = {};
    try {
      if (!isAllowedHost(request.headers.host)) {
        response.writeHead(403, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "Forbidden host" }));
        return;
      }
      const snapshot = await getManifestSnapshot();
      if (!snapshot.ok) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: snapshot.error }));
        return;
      }
      const { manifest, appOrigin, cors, manifestJson } = snapshot;
      corsHeaders = cors;
      const send = (status: number, payload: unknown, type = "application/json") => {
        response.writeHead(status, { "content-type": type, ...cors });
        response.end(type === "application/json" ? JSON.stringify(payload) : String(payload));
      };
      const url = new URL(request.url ?? "/", "http://verso.local");
      if (request.method === "OPTIONS") {
        response.writeHead(204, { "content-type": "text/plain", "content-length": "0", ...cors });
        response.end();
        return;
      }
      if (request.method === "POST" && request.headers.origin !== appOrigin) {
        return send(403, { error: `Only ${appOrigin} may run commands` });
      }

      if (request.method === "GET" && url.pathname === "/verso.js") {
        const bundle = await getBundle();
        if (bundle === null) return send(404, "Run npm run build first", "text/plain");
        const headers: Record<string, string> = {
          ...cors,
          vary: "origin, accept-encoding",
          "cache-control": "no-cache",
          etag: bundle.etag,
        };
        if (etagMatches(request.headers["if-none-match"], bundle.etag)) {
          response.writeHead(304, headers);
          response.end();
          return;
        }
        const gzip = acceptsGzip(request.headers["accept-encoding"]);
        const payload = gzip ? bundle.gzip : bundle.content;
        headers["content-type"] = "text/javascript";
        headers["content-length"] = String(payload.length);
        if (gzip) headers["content-encoding"] = "gzip";
        response.writeHead(200, headers);
        response.end(payload);
        return;
      }
      if (request.method === "GET" && url.pathname === "/manifest.json") {
        response.writeHead(200, {
          "content-type": "application/json",
          "content-length": String(manifestJson.byteLength),
          ...cors,
        });
        response.end(manifestJson);
        return;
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
        const watchers = new Map<
          string,
          {
            watcher?: FSWatcher;
            timer?: ReturnType<typeof setTimeout>;
            attachGen: number;
            reading: boolean;
            pending: boolean;
          }
        >();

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
              let result = await readEvidenceInternal(source.file, source.pattern, source.cursor);
              if (closed) return;
              if (isSnapshot) {
                source.cursor = result.offset;
                source.ino = result.ino;
                sendSse(response, "snapshot", { source: source.name, offset: result.offset, entries: result.entries });
                continue;
              }
              const replaced = prevIno !== undefined && result.ino !== undefined && result.ino !== prevIno;
              if (replaced && !result.reset && source.cursor > 0) {
                result = await readEvidenceInternal(source.file, source.pattern, 0);
                if (closed) return;
              }
              if (replaced || result.reset) {
                const unchangedEmpty =
                  !replaced &&
                  result.entries.length === 0 &&
                  result.offset === 0 &&
                  source.cursor === 0 &&
                  prevIno === undefined;
                source.cursor = result.offset;
                source.ino = result.ino;
                if (!unchangedEmpty) {
                  sendSse(response, "reset", { source: source.name, offset: result.offset, entries: result.entries });
                }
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
          }, EVIDENCE_WATCH_DEBOUNCE_MS);
        };

        const attachWatcher = async (filePath: string, sources: StreamSourceState[]) => {
          const state = watchers.get(filePath);
          if (!state || closed) return;
          const gen = ++state.attachGen;
          state.watcher?.close();
          state.watcher = undefined;

          const targetExists = await pathExists(filePath);
          if (closed || state.attachGen !== gen) return;
          const watchTarget = targetExists ? filePath : await nearestExistingDir(filePath);
          if (closed || state.attachGen !== gen) return;
          const watchingFile = targetExists;
          try {
            const watcher = watch(watchTarget, (eventType) => {
              if (closed || state.attachGen !== gen) return;
              if (watchingFile) {
                if (eventType === "rename") {
                  void attachWatcher(filePath, sources);
                }
                schedule(filePath, sources);
              } else {
                void (async () => {
                  if (closed || state.attachGen !== gen) return;
                  if (await pathExists(filePath)) {
                    if (closed || state.attachGen !== gen) return;
                    void attachWatcher(filePath, sources);
                    schedule(filePath, sources);
                  } else if ((await nearestExistingDir(filePath)) !== watchTarget) {
                    if (closed || state.attachGen !== gen) return;
                    void attachWatcher(filePath, sources);
                  }
                })();
              }
            });
            watcher.on("error", () => {
              if (closed || state.attachGen !== gen) return;
              void attachWatcher(filePath, sources);
              schedule(filePath, sources);
            });
            if (closed || state.attachGen !== gen) {
              watcher.close();
              return;
            }
            state.watcher = watcher;
          } catch {
            if (!closed && watchingFile && state.attachGen === gen) {
              void attachWatcher(filePath, sources);
            }
          }
        };

        for (const filePath of byFile.keys()) {
          watchers.set(filePath, { attachGen: 0, reading: false, pending: false });
        }
        await Promise.all([...byFile.entries()].map(([filePath, sources]) => attachWatcher(filePath, sources)));
        if (closed) return;
        await Promise.all([...byFile.entries()].map(([filePath, sources]) => processFile(filePath, sources, true)));
        return;
      }
      const evidence = url.pathname.match(/^\/evidence\/([\w-]+)$/);
      if (request.method === "GET" && evidence) {
        const source = manifest.evidence[evidence[1]];
        if (!source) return send(404, { error: "No such evidence source" });
        const offset = parseEvidenceOffset(url.searchParams.get("offset"));
        if (offset === null) return send(400, { error: "Invalid offset" });
        const file = path.resolve(baseDir, source.file);
        if (offset < 0) return send(200, { offset: (await fileSize(file)) ?? 0, entries: [] });
        return send(200, await readEvidence(file, source.match, offset));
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
        let markdown: string;
        try {
          markdown = await body(request, MAX_RESULTS_BYTES);
        } catch (error) {
          if (error instanceof PayloadTooLargeError) {
            request.resume();
            response.writeHead(413, { "content-type": "application/json", ...cors });
            response.end(JSON.stringify({ error: "Payload too large" }));
            return;
          }
          throw error;
        }
        await mkdir(path.resolve(resultsDir), { recursive: true });
        await writeFile(file, markdown);
        return send(200, { file });
      }
      send(404, { error: "Not found" });
    } catch (error) {
      if (response.destroyed || response.writableEnded) return;
      if (!response.headersSent) {
        const message = error instanceof Error ? error.message : "Internal server error";
        response.writeHead(500, { "content-type": "application/json", ...corsHeaders });
        response.end(JSON.stringify({ error: message }));
      } else {
        response.destroy();
      }
    }
  });
  server.on("listening", () => {
    startManifestWatcher();
    startBundleWatcher();
  });

  server.on("close", () => {
    closed = true;
    for (const cleanup of [...activeStreams]) cleanup();
    if (manifestDebounceTimer) {
      clearTimeout(manifestDebounceTimer);
      manifestDebounceTimer = null;
    }
    if (bundleDebounceTimer) {
      clearTimeout(bundleDebounceTimer);
      bundleDebounceTimer = null;
    }
    if (manifestWatcher) {
      manifestWatcher.close();
      manifestWatcher = null;
    }
    if (bundleWatcher) {
      bundleWatcher.close();
      bundleWatcher = null;
    }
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
