import { afterEach, describe, expect, it, vi } from "vitest";

import type { AtomicAgentConfig } from "../../../config/index.js";
import { getConfig } from "../../../config/index.js";
import type { LlamaServerClient } from "../../llama-server-client.js";
import { PLAIN_INSTRUCT_PROFILE } from "../../model-profile.js";
import type { CompletionResult } from "../completion-types.js";
import { createLlamaServerProvider } from "./llama-server-provider-factory.js";
import type { LlmProviderConfigEntry } from "./provider-types.js";

/**
 * ATO-3450: a `llama-server` entry with its own `url` completes on that
 * server. Before the fix every entry used the shared client built for
 * `localModels.url`, so the reply came from the main server.
 */

const OTHER = "http://127.0.0.1:8081";

const LOGGER = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as never;

function sharedClient() {
  const complete = vi.fn(async () => ({ text: "main" }) as unknown as CompletionResult);
  return { client: { complete } as unknown as LlamaServerClient, complete };
}

function build(entry: LlmProviderConfigEntry, llamaClient: LlamaServerClient) {
  return createLlamaServerProvider({
    config: {} as AtomicAgentConfig,
    entry,
    llamaClient,
    getProfile: () => PLAIN_INSTRUCT_PROFILE,
    logger: LOGGER,
  });
}

function recordFetches(): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      urls.push(String(url));
      if (new Headers(init?.headers).get("accept") !== "text/event-stream") {
        return new Response(JSON.stringify({ content: "other", stop: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        'data: {"content":"other","stop":false}\n\n' +
          'data: {"content":"","stop":true}\n\n',
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }),
  );
  return urls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the llama-server factory with a second server (ATO-3450)", () => {
  it("sends a complete() of an entry on another server to that server", async () => {
    const urls = recordFetches();
    const shared = sharedClient();
    const provider = build({ id: "box2", kind: "llama-server", url: OTHER }, shared.client);
    await provider.complete({ prompt: "hi" });
    expect(shared.complete).not.toHaveBeenCalled();
    expect(urls.some((u) => u === `${OTHER}/completion`)).toBe(true);
    expect(urls.every((u) => u.startsWith(OTHER))).toBe(true);
  });

  it("sends a completeStream() of an entry on another server to that server", async () => {
    const urls = recordFetches();
    const shared = sharedClient();
    const provider = build({ id: "box2", kind: "llama-server", url: `${OTHER}/` }, shared.client);
    const stream = provider.completeStream({ prompt: "hi" });
    for (let next = await stream.next(); next.done !== true; next = await stream.next()) {
      // drain
    }
    expect(urls.some((u) => u === `${OTHER}/completion`)).toBe(true);
    expect(urls.every((u) => u.startsWith(OTHER))).toBe(true);
  });

  it("keeps the shared client for the main server's own entry", async () => {
    const urls = recordFetches();
    const shared = sharedClient();
    const provider = build(
      { id: "local-llama", kind: "llama-server", url: getConfig().localModels.url },
      shared.client,
    );
    await provider.complete({ prompt: "hi" });
    expect(shared.complete).toHaveBeenCalledTimes(1);
    expect(urls).toEqual([]);
  });

  it("keeps the shared client for an entry with no url of its own", async () => {
    recordFetches();
    const shared = sharedClient();
    const provider = build({ id: "local-llama", kind: "llama-server" }, shared.client);
    await provider.complete({ prompt: "hi" });
    expect(shared.complete).toHaveBeenCalledTimes(1);
  });

  it("does not send the main server's key to another server", async () => {
    const seen: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get("authorization"));
        return new Response(JSON.stringify({ content: "x", stop: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    // The main server has a key, by config and by the operator's env
    // variable: neither may reach box2 (#582). Without the stubs the
    // test passed whether or not the fix was there, and failed on a
    // machine that exports the variable.
    vi.stubEnv("ATOMIC_AGENT_LLAMA_API_KEY", "");
    const localModels = getConfig().localModels;
    const before = localModels.apiKey;
    localModels.apiKey = "main-key";
    try {
      const provider = build(
        { id: "box2", kind: "llama-server", url: OTHER },
        sharedClient().client,
      );
      await provider.complete({ prompt: "hi" });
    } finally {
      localModels.apiKey = before;
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeNull();
  });

  it("sends the entry's own key to its server", async () => {
    const seen: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get("authorization"));
        return new Response(JSON.stringify({ content: "x", stop: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const provider = build(
      { id: "box2", kind: "llama-server", url: OTHER, apiKey: "box2-key" },
      sharedClient().client,
    );
    await provider.complete({ prompt: "hi" });
    expect(seen[0]).toBe("Bearer box2-key");
  });
});
