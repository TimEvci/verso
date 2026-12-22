import { describe, expect, it } from "vitest";
import { createClient } from "../src/client";

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init));
}

describe("the companion client", () => {
  it("parses manifest responses and surfaces HTTP 500 error payloads", async () => {
    const okClient = createClient(
      "http://127.0.0.1:4870",
      mockFetch(
        () =>
          new Response(
            JSON.stringify({ version: 1, id: "a", title: "A", app: "http://127.0.0.1:3000", evidence: {}, items: [] }),
            { status: 200 },
          ),
      ),
    );
    const ok = await okClient.fetchManifest();
    expect(ok.ok).toBe(true);

    const errClient = createClient(
      "http://127.0.0.1:4870",
      mockFetch(() => new Response(JSON.stringify({ error: "manifest: version must be 1" }), { status: 500 })),
    );
    const err = await errClient.fetchManifest();
    expect(err).toEqual({ ok: false, status: 500, error: "manifest: version must be 1" });
  });

  it("handles network failures and non-JSON error responses safely", async () => {
    const netClient = createClient("http://127.0.0.1:4870", () => Promise.reject(new Error("Failed to fetch")));
    expect(await netClient.fetchManifest()).toEqual({ ok: false, error: "Failed to fetch" });

    const htmlClient = createClient(
      "http://127.0.0.1:4870",
      mockFetch(() => new Response("Bad Gateway", { status: 502, statusText: "Bad Gateway" })),
    );
    expect(await htmlClient.fetchEvidence("emails", 0)).toEqual({ ok: false, status: 502, error: "Bad Gateway" });
  });

  it("handles HTTP 403/404 { error } payloads and timeouts in runCommand without TypeError", async () => {
    const forbidden = createClient(
      "http://127.0.0.1:4870",
      mockFetch(
        () => new Response(JSON.stringify({ error: "Only http://127.0.0.1:3000 may run commands" }), { status: 403 }),
      ),
    );
    expect(await forbidden.runCommand("a.b", "setup")).toEqual({
      ok: false,
      status: 403,
      error: "Only http://127.0.0.1:3000 may run commands",
    });

    const missing = createClient(
      "http://127.0.0.1:4870",
      mockFetch(() => new Response(JSON.stringify({ error: "No such command in the manifest" }), { status: 404 })),
    );
    expect(await missing.runCommand("a.b", "rm")).toEqual({
      ok: false,
      status: 404,
      error: "No such command in the manifest",
    });

    const timedOut = createClient(
      "http://127.0.0.1:4870",
      mockFetch(
        () =>
          new Response(
            JSON.stringify({
              code: null,
              stdout: "",
              stderr: "",
              timedOut: true,
              error: "Command timed out after 180s",
            }),
            { status: 500 },
          ),
      ),
    );
    expect(await timedOut.runCommand("a.b", "slow")).toEqual({
      ok: false,
      status: 500,
      timedOut: true,
      error: "Command timed out after 180s",
    });
  });

  it("rejects /results responses that omit file or return non-OK status", async () => {
    const missingFile = createClient(
      "http://127.0.0.1:4870",
      mockFetch(() => new Response(JSON.stringify({}), { status: 200 })),
    );
    expect(await missingFile.saveResults("# Report")).toEqual({
      ok: false,
      status: 200,
      error: "Companion server did not return a saved file path",
    });

    const forbidden = createClient(
      "http://127.0.0.1:4870",
      mockFetch(
        () => new Response(JSON.stringify({ error: "Only http://127.0.0.1:3000 may run commands" }), { status: 403 }),
      ),
    );
    expect(await forbidden.saveResults("# Report")).toEqual({
      ok: false,
      status: 403,
      error: "Only http://127.0.0.1:3000 may run commands",
    });
  });
});
