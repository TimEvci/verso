import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { parse as parseYaml } from "yaml";
import { findCommand, type Manifest, parseManifest } from "./manifest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND_TIMEOUT_MS = 180_000;
const MAX_EVIDENCE_BYTES = 256 * 1024;

const hash = (input: string) => createHash("sha256").update(input).digest("hex").slice(0, 16);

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
  if (!existsSync(file)) return { offset: 0, entries: [] };
  const size = statSync(file).size;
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
  const baseDir = path.dirname(path.resolve(manifestFile));
  let cachedBundle: { mtimeMs: number; size: number; ino: number; raw: Buffer; gzip: Buffer; etag: string } | undefined;
  const readBundle = () => {
    const { mtimeMs, size, ino } = statSync(bundleFile);
    if (cachedBundle && cachedBundle.mtimeMs === mtimeMs && cachedBundle.size === size && cachedBundle.ino === ino) {
      return cachedBundle;
    }
    const raw = readFileSync(bundleFile);
    const etag = `"${createHash("sha256").update(raw).digest("hex").slice(0, 16)}"`;
    cachedBundle = { mtimeMs, size, ino, raw, gzip: gzipSync(raw), etag };
    return cachedBundle;
  };
  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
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
      if (!existsSync(bundleFile)) return send(404, "Run npm run build first", "text/plain");
      const bundle = readBundle();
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
      const payload = gzip ? bundle.gzip : bundle.raw;
      headers["content-type"] = "text/javascript";
      headers["content-length"] = String(payload.length);
      if (gzip) headers["content-encoding"] = "gzip";
      response.writeHead(200, headers);
      response.end(payload);
      return;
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
    const evidence = url.pathname.match(/^\/evidence\/([\w-]+)$/);
    if (request.method === "GET" && evidence) {
      const source = manifest.evidence[evidence[1]];
      if (!source) return send(404, { error: "No such evidence source" });
      const offset = Number(url.searchParams.get("offset") ?? "-1");
      const file = path.resolve(baseDir, source.file);
      if (offset < 0) return send(200, { offset: existsSync(file) ? statSync(file).size : 0, entries: [] });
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
