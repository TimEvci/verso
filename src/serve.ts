import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { findCommand, type Manifest, parseManifest } from "./manifest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const COMMAND_TIMEOUT_MS = 180_000;
const MAX_EVIDENCE_BYTES = 256 * 1024;
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

function isLocalOrigin(origin: string | undefined): origin is string {
  if (!origin) return false;
  try {
    const { hostname } = new URL(origin);
    return LOCAL_HOSTS.includes(hostname) || hostname.endsWith(".local");
  } catch {
    return false;
  }
}

function corsHeaders(origin: string) {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST",
    "access-control-allow-headers": "content-type",
    vary: "origin",
  };
}

function formatDuration(ms: number): string {
  return ms >= 1000 ? `${Math.round(ms / 1000)}s` : `${ms}ms`;
}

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

function runCommand(command: string, cwd: string, timeoutMs = COMMAND_TIMEOUT_MS) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; error?: string }>((resolve) => {
    const child = spawn(command, { cwd, shell: true, env: process.env, detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGTERM");
        else child.kill("SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }, timeoutMs);
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const base = { code, stdout: stdout.slice(-8000), stderr: stderr.slice(-8000), timedOut };
      if (timedOut) {
        resolve({ ...base, error: `Command timed out after ${formatDuration(timeoutMs)}` });
      } else {
        resolve(base);
      }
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
  commandTimeoutMs?: number;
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
  commandTimeoutMs = COMMAND_TIMEOUT_MS,
}: Omit<ServeOptions, "port">) {
  const baseDir = path.dirname(path.resolve(manifestFile));
  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
    let cors: Record<string, string> = isLocalOrigin(request.headers.origin) ? corsHeaders(request.headers.origin) : {};
    const send = (status: number, payload: unknown, type = "application/json") => {
      response.writeHead(status, { "content-type": type, ...cors });
      response.end(type === "application/json" ? JSON.stringify(payload) : String(payload));
    };
    let manifest: Manifest;
    try {
      manifest = loadManifest(manifestFile);
    } catch (error) {
      return send(500, { error: (error as Error).message });
    }
    const appOrigin = new URL(manifest.app).origin;
    cors = corsHeaders(appOrigin);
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
      const result = await runCommand(command.run, path.resolve(baseDir, manifest.cwd ?? "."), commandTimeoutMs);
      return send(result.code === 0 && !result.timedOut ? 200 : 500, { ...result, json: lastJsonLine(result.stdout) });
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
