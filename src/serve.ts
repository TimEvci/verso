import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, type FSWatcher, readFileSync, watch } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { findCommand, type Manifest, parseManifest } from "./manifest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND_TIMEOUT_MS = 180_000;
const MAX_EVIDENCE_BYTES = 256 * 1024;
const WATCH_DEBOUNCE_MS = 50;

const hash = (input: string) => createHash("sha256").update(input).digest("hex").slice(0, 16);

export function loadManifest(file: string): Manifest {
  return parseManifest(parseYaml(readFileSync(file, "utf8")), hash);
}

async function fileSize(file: string): Promise<number | null> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export interface EvidenceEntry {
  line: number;
  text: string;
  groups: Record<string, string>;
}

export async function readEvidence(
  file: string,
  match: string,
  offset: number,
): Promise<{ offset: number; entries: EvidenceEntry[] }> {
  const size = await fileSize(file);
  if (size === null) return { offset: 0, entries: [] };
  const start = offset > size ? 0 : Math.max(offset, size - MAX_EVIDENCE_BYTES);
  if (start >= size) return { offset: size, entries: [] };
  const chunks: Buffer[] = [];
  for await (const chunk of createReadStream(file, { start, end: size - 1 })) {
    chunks.push(chunk as Buffer);
  }
  const pattern = new RegExp(match);
  const entries: EvidenceEntry[] = [];
  Buffer.concat(chunks)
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
  return { offset: size, entries };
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

function sanitizeManifestJson(manifest: Manifest): Buffer {
  const { cwd: _cwd, ...rest } = manifest;
  return Buffer.from(
    JSON.stringify({
      ...rest,
      items: rest.items.map(({ setup, actions, ...item }) => ({
        ...item,
        setup: setup && { id: setup.id, label: setup.label },
        actions: actions.map(({ id, label }) => ({ id, label })),
      })),
    }),
    "utf8",
  );
}

async function loadManifestSnapshot(file: string): Promise<ManifestSnapshot> {
  try {
    const manifest = parseManifest(parseYaml(await readFile(file, "utf8")), hash);
    const appOrigin = new URL(manifest.app).origin;
    const cors = {
      "access-control-allow-origin": appOrigin,
      "access-control-allow-methods": "GET, POST",
      "access-control-allow-headers": "content-type",
      vary: "origin",
    };
    return { ok: true, manifest, appOrigin, cors, manifestJson: sanitizeManifestJson(manifest) };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

export function createVersoServer({ manifestFile, resultsDir }: Omit<ServeOptions, "port">) {
  const resolvedManifest = path.resolve(manifestFile);
  const baseDir = path.dirname(resolvedManifest);
  const manifestBasename = path.basename(resolvedManifest);
  const bundleFile = path.join(ROOT, "dist", "verso.js");
  const distDir = path.dirname(bundleFile);
  const bundleBasename = path.basename(bundleFile);

  let closed = false;

  let manifestSnapshot: ManifestSnapshot | null = null;
  let manifestReloadInFlight: Promise<ManifestSnapshot> | null = null;
  let manifestReloadQueued = false;
  let manifestWatcher: FSWatcher | null = null;
  let manifestWatchFailed = false;
  let manifestDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  function reloadManifest(): Promise<ManifestSnapshot> {
    if (manifestReloadInFlight) {
      manifestReloadQueued = true;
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
      if (!closed) void reloadManifest();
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
      const next = await reloadManifest();
      if (next.ok && !manifestWatcher && !closed) startManifestWatcher();
      return next;
    }
    if (manifestSnapshot !== null) return manifestSnapshot;
    return reloadManifest();
  }

  let bundleContent: Buffer | null = null;
  let bundleLoaded = false;
  let bundleMtimeMs: number | null = null;
  let bundleReloadInFlight: Promise<Buffer | null> | null = null;
  let bundleReloadQueued = false;
  let bundleWatcher: FSWatcher | null = null;
  let bundleWatchFailed = false;
  let bundleDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  async function readBundleFile(): Promise<Buffer | null> {
    try {
      return await readFile(bundleFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  function reloadBundle(): Promise<Buffer | null> {
    if (bundleReloadInFlight) {
      bundleReloadQueued = true;
      return bundleReloadInFlight;
    }
    bundleReloadInFlight = (async () => {
      try {
        while (true) {
          bundleReloadQueued = false;
          const content = await readBundleFile();
          bundleContent = content;
          bundleLoaded = true;
          if (!bundleReloadQueued || closed) return content;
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
      if (!closed) void reloadBundle();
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

  async function getBundle(): Promise<Buffer | null> {
    if (!bundleWatcher && !bundleWatchFailed && !closed) {
      startBundleWatcher();
    }
    if (bundleWatchFailed) {
      try {
        const info = await stat(bundleFile);
        if (!bundleLoaded || bundleMtimeMs !== info.mtimeMs || bundleContent === null) {
          bundleContent = await readFile(bundleFile);
          bundleMtimeMs = info.mtimeMs;
          bundleLoaded = true;
        }
        if (!bundleWatcher && !closed) startBundleWatcher();
        return bundleContent;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          bundleContent = null;
          bundleMtimeMs = null;
          bundleLoaded = true;
          return null;
        }
        throw error;
      }
    }
    if (bundleLoaded) return bundleContent;
    return reloadBundle();
  }

  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const snapshot = await getManifestSnapshot();
    if (!snapshot.ok) {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: snapshot.error }));
      return;
    }
    const { manifest, appOrigin, cors, manifestJson } = snapshot;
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
      const content = await getBundle();
      if (content === null) return send(404, "Run npm run build first", "text/plain");
      response.writeHead(200, { "content-type": "text/javascript", "content-length": content.byteLength, ...cors });
      response.end(content);
      return;
    }
    if (request.method === "GET" && url.pathname === "/manifest.json") {
      response.writeHead(200, { "content-type": "application/json", "content-length": manifestJson.byteLength, ...cors });
      response.end(manifestJson);
      return;
    }
    const evidence = url.pathname.match(/^\/evidence\/([\w-]+)$/);
    if (request.method === "GET" && evidence) {
      const source = manifest.evidence[evidence[1]];
      if (!source) return send(404, { error: "No such evidence source" });
      const offset = Number(url.searchParams.get("offset") ?? "-1");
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
      const markdown = await body(request);
      await mkdir(path.resolve(resultsDir), { recursive: true });
      await writeFile(file, markdown);
      return send(200, { file });
    }
    send(404, { error: "Not found" });
  });

  server.on("listening", () => {
    startManifestWatcher();
    startBundleWatcher();
  });

  server.on("close", () => {
    closed = true;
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
