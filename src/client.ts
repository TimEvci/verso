import type { Manifest } from "./manifest";

export type Vars = { [key: string]: string };

export interface EvidenceEntry {
  line?: number;
  text: string;
  groups: { [key: string]: string };
}

export interface EvidenceResponse {
  offset: number;
  entries: EvidenceEntry[];
  reset?: boolean;
}

export interface CommandJson {
  vars?: Vars;
  start?: string;
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  error?: string;
  json?: CommandJson;
}

export interface SaveResultsResponse {
  file: string;
}

export type ClientResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number; timedOut?: boolean };

export interface CompanionClient {
  fetchManifest(): Promise<ClientResult<Manifest>>;
  fetchEvidence(source: string, offset?: number): Promise<ClientResult<EvidenceResponse>>;
  runCommand(itemId: string, commandId: string): Promise<ClientResult<CommandResult>>;
  saveResults(markdown: string): Promise<ClientResult<SaveResultsResponse>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error || "Request failed");
}

function formatHttpError(status: number, statusText: string, payload: unknown, rawText: string): string {
  if (isRecord(payload) && typeof payload.error === "string" && payload.error.trim()) {
    return payload.error.trim();
  }
  const text = rawText.trim();
  if (text && !text.startsWith("{")) return text;
  return statusText ? `HTTP ${status} ${statusText}` : `HTTP ${status}`;
}

async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<
  { ok: true; status: number; statusText: string; payload: unknown; rawText: string } | { ok: false; error: string }
> {
  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  let rawText = "";
  try {
    rawText = await response.text();
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  let payload: unknown;
  if (rawText.trim() !== "") {
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = undefined;
    }
  }
  return { ok: true, status: response.status, statusText: response.statusText, payload, rawText };
}

export function createClient(
  server: string,
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
): CompanionClient {
  const base = server.replace(/\/+$/, "");

  return {
    async fetchManifest(): Promise<ClientResult<Manifest>> {
      const res = await requestJson(fetchImpl, `${base}/manifest.json`);
      if (!res.ok) return res;
      if (res.status < 200 || res.status >= 300) {
        return {
          ok: false,
          status: res.status,
          error: formatHttpError(res.status, res.statusText, res.payload, res.rawText),
        };
      }
      if (!isRecord(res.payload) || !Array.isArray(res.payload.items) || typeof res.payload.app !== "string") {
        return { ok: false, status: res.status, error: "Invalid manifest response from companion server" };
      }
      return { ok: true, data: res.payload as unknown as Manifest };
    },

    async fetchEvidence(source: string, offset?: number): Promise<ClientResult<EvidenceResponse>> {
      const query = offset === undefined ? "" : `?offset=${encodeURIComponent(String(offset))}`;
      const res = await requestJson(fetchImpl, `${base}/evidence/${encodeURIComponent(source)}${query}`);
      if (!res.ok) return res;
      if (res.status < 200 || res.status >= 300) {
        return {
          ok: false,
          status: res.status,
          error: formatHttpError(res.status, res.statusText, res.payload, res.rawText),
        };
      }
      if (
        !isRecord(res.payload) ||
        typeof res.payload.offset !== "number" ||
        (res.payload.entries !== undefined ? !Array.isArray(res.payload.entries) : offset !== undefined)
      ) {
        return { ok: false, status: res.status, error: "Invalid evidence response from companion server" };
      }
      return {
        ok: true,
        data: {
          offset: res.payload.offset,
          entries: (res.payload.entries as EvidenceEntry[] | undefined) ?? [],
          ...(typeof res.payload.reset === "boolean" ? { reset: res.payload.reset } : {}),
        },
      };
    },

    async runCommand(itemId: string, commandId: string): Promise<ClientResult<CommandResult>> {
      const res = await requestJson(
        fetchImpl,
        `${base}/run/${encodeURIComponent(itemId)}/${encodeURIComponent(commandId)}`,
        { method: "POST" },
      );
      if (!res.ok) return res;

      const payload = isRecord(res.payload) ? res.payload : undefined;
      const timedOut = payload?.timedOut === true;
      const explicitError = typeof payload?.error === "string" && payload.error.trim() ? payload.error.trim() : "";

      if (timedOut) {
        return {
          ok: false,
          status: res.status,
          timedOut: true,
          error: explicitError || `${commandId} timed out`,
        };
      }

      if (res.status < 200 || res.status >= 300) {
        if (explicitError) {
          return { ok: false, status: res.status, error: explicitError };
        }
        const stderr = typeof payload?.stderr === "string" ? payload.stderr : "";
        const stdout = typeof payload?.stdout === "string" ? payload.stdout : "";
        const tail = (stderr || stdout).trim().split("\n").slice(-6).join("\n");
        if (tail) {
          return { ok: false, status: res.status, error: `${commandId} failed:\n${tail}` };
        }
        if (payload && "code" in payload) {
          return { ok: false, status: res.status, error: `${commandId} failed (exit ${payload.code ?? "unknown"})` };
        }
        return {
          ok: false,
          status: res.status,
          error: formatHttpError(res.status, res.statusText, res.payload, res.rawText),
        };
      }

      if (!payload) {
        return { ok: false, status: res.status, error: "Invalid command response from companion server" };
      }

      const code = typeof payload.code === "number" || payload.code === null ? payload.code : null;
      const stdout = typeof payload.stdout === "string" ? payload.stdout : "";
      const stderr = typeof payload.stderr === "string" ? payload.stderr : "";
      const json = isRecord(payload.json) ? (payload.json as CommandJson) : undefined;

      if (code !== 0) {
        if (explicitError) return { ok: false, status: res.status, error: explicitError };
        const tail = (stderr || stdout).trim().split("\n").slice(-6).join("\n");
        return {
          ok: false,
          status: res.status,
          error: tail ? `${commandId} failed:\n${tail}` : `${commandId} failed (exit ${code ?? "unknown"})`,
        };
      }

      return { ok: true, data: { code, stdout, stderr, timedOut: false, json } };
    },

    async saveResults(markdown: string): Promise<ClientResult<SaveResultsResponse>> {
      const res = await requestJson(fetchImpl, `${base}/results`, { method: "POST", body: markdown });
      if (!res.ok) return res;
      if (res.status < 200 || res.status >= 300) {
        return {
          ok: false,
          status: res.status,
          error: formatHttpError(res.status, res.statusText, res.payload, res.rawText),
        };
      }
      if (!isRecord(res.payload) || typeof res.payload.file !== "string" || !res.payload.file.trim()) {
        return { ok: false, status: res.status, error: "Companion server did not return a saved file path" };
      }
      return { ok: true, data: { file: res.payload.file } };
    },
  };
}
