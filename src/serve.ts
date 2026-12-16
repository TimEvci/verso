import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { findCommand, type Manifest, parseManifest } from "./manifest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND_TIMEOUT_MS = 180_000;
const MAX_EVIDENCE_BYTES = 256 * 1024;

const hash = (input: string) => createHash("sha256").update(input).digest("hex").slice(0, 16);

interface FileStatKey {
  mtimeMs: number;
  size: number;
  ino: number;
}

interface ManifestSnapshot {
  stat: FileStatKey;
  manifest: Manifest;
  appOrigin: string;
  cors: Record<string, string>;
  sanitizedJson: string;
}

interface BundleSnapshot {
  stat: FileStatKey;
  content: Buffer;
}

const sameStat = (a: FileStatKey, b: FileStatKey) =>
  a.mtimeMs === b.mtimeMs && a.size === b.size && a.ino === b.ino;

const isEnoent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function fileSize(file: string): Promise<number | undefined> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if (isEnoent(error)) return undefined;
    throw error;
  }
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

export function loadManifest(file: string): Manifest {
  return parseManifest(parseYaml(readFileSync(file, "utf8")), hash);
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
  if (size === undefined) return { offset: 0, entries: [] };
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

export function createVersoServer({ manifestFile, resultsDir }: Omit<ServeOptions, "port">) {
  const baseDir = path.dirname(path.resolve(manifestFile));
  const bundleFile = path.join(ROOT, "dist", "verso.js");

  let cachedManifest: ManifestSnapshot | undefined;
  let inFlightManifest: { token: object; stat: FileStatKey; promise: Promise<ManifestSnapshot> } | undefined;

  let cachedBundle: BundleSnapshot | undefined;
  let inFlightBundle: { token: object; stat: FileStatKey; promise: Promise<Buffer | undefined> } | undefined;

  async function getManifestSnapshot(): Promise<ManifestSnapshot> {
    let info: FileStatKey;
    try {
      const stats = await stat(manifestFile);
      info = { mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino };
    } catch (error) {
      cachedManifest = undefined;
      throw error;
    }
    if (cachedManifest && sameStat(cachedManifest.stat, info)) return cachedManifest;
    if (inFlightManifest && sameStat(inFlightManifest.stat, info)) return inFlightManifest.promise;

    const token = {};
    const promise = (async () => {
      try {
        const raw = await readFile(manifestFile, "utf8");
        const manifest = parseManifest(parseYaml(raw), hash);
        const appOrigin = new URL(manifest.app).origin;
        const cors = {
          "access-control-allow-origin": appOrigin,
          "access-control-allow-methods": "GET, POST",
          "access-control-allow-headers": "content-type",
          vary: "origin",
        };
        const snapshot: ManifestSnapshot = {
          stat: info,
          manifest,
          appOrigin,
          cors,
          sanitizedJson: JSON.stringify(sanitizeManifest(manifest)),
        };
        if (inFlightManifest?.token === token) {
          cachedManifest = snapshot;
        }
        return snapshot;
      } catch (error) {
        cachedManifest = undefined;
        throw error;
      } finally {
        if (inFlightManifest?.token === token) {
          inFlightManifest = undefined;
        }
      }
    })();

    inFlightManifest = { token, stat: info, promise };
    return promise;
  }

  async function getBundle(): Promise<Buffer | undefined> {
    let info: FileStatKey;
    try {
      const stats = await stat(bundleFile);
      info = { mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino };
    } catch (error) {
      if (isEnoent(error)) {
        cachedBundle = undefined;
        return undefined;
      }
      throw error;
    }
    if (cachedBundle && sameStat(cachedBundle.stat, info)) return cachedBundle.content;
    if (inFlightBundle && sameStat(inFlightBundle.stat, info)) return inFlightBundle.promise;

    const token = {};
    const promise = (async () => {
      try {
        const content = await readFile(bundleFile);
        if (inFlightBundle?.token === token) {
          cachedBundle = { stat: info, content };
        }
        return content;
      } catch (error) {
        if (isEnoent(error)) {
          cachedBundle = undefined;
          return undefined;
        }
        throw error;
      } finally {
        if (inFlightBundle?.token === token) {
          inFlightBundle = undefined;
        }
      }
    })();

    inFlightBundle = { token, stat: info, promise };
    return promise;
  }

  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
    let snapshot: ManifestSnapshot;
    try {
      snapshot = await getManifestSnapshot();
    } catch (error) {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: (error as Error).message }));
      return;
    }
    const { manifest, appOrigin, cors } = snapshot;
    const send = (status: number, payload: unknown, type = "application/json") => {
      response.writeHead(status, { "content-type": type, ...cors });
      response.end(type === "application/json" ? JSON.stringify(payload) : String(payload));
    };
    const url = new URL(request.url ?? "/", "http://verso.local");
    if (request.method === "OPTIONS") return send(204, "", "text/plain");
    if (request.method === "POST" && request.headers.origin !== appOrigin) {
      return send(403, { error: `Only ${appOrigin} may run commands` });
    }

    if (request.method === "GET" && url.pathname === "/verso.js") {
      const bundle = await getBundle();
      if (bundle === undefined) return send(404, "Run npm run build first", "text/plain");
      response.writeHead(200, { "content-type": "text/javascript", "content-length": String(bundle.byteLength), ...cors });
      response.end(bundle);
      return;
    }
    if (request.method === "GET" && url.pathname === "/manifest.json") {
      response.writeHead(200, { "content-type": "application/json", ...cors });
      response.end(snapshot.sanitizedJson);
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
