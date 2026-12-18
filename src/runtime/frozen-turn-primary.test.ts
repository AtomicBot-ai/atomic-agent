import { describe, expect, it, vi } from "vitest";

import type { ResolvedLlmConfig } from "../llm/provider/registry/provider-types.js";
import { OpenAiHttpError } from "../llm/provider/openai/openai-http.js";
import { ProviderFallbackChain } from "../llm/fallback/index.js";
import { createFallbackChainResolver } from "./fallback-chain-resolver.js";

/**
 * ATO-3920: a running turn's partition is frozen on the active provider
 * it started on. A switch of the active provider mid-turn moves the
 * partition's head only once the turn ends, and the frozen primary still
 * falls over to its links.
 */
function harness() {
  let active = "cloud-a";
  const read = (): ResolvedLlmConfig => ({
    activeTextProvider: active,
    activeEmbeddingProvider: "local-llama",
    toolTransport: "auto",
    providers: [
      { id: "cloud-a", kind: "openrouter", apiKey: "k-a" },
      { id: "cloud-b", kind: "openrouter", apiKey: "k-b" },
      { id: "local-llama", kind: "llama-server" },
    ],
    fallback: { chain: ["cloud-a", "cloud-b"], appendLocal: true },
  });
  const chain = new ProviderFallbackChain({
    resolve: createFallbackChainResolver({
      readLlmConfig: read,
      builtProviderIds: () => null,
      logger: { warn: vi.fn() },
    }),
  });
  return { chain, switchTo: (id: string) => { active = id; } };
}

function http(status: number): OpenAiHttpError {
  return new OpenAiHttpError("boom", status, "http://x/y", false, null, "p");
}

describe("ProviderFallbackChain.freezeTurnPrimary (ATO-3920)", () => {
  it("keeps a running turn on the primary it started on after a switch", () => {
    const { chain, switchTo } = harness();
    chain.freezeTurnPrimary("s1", "cloud-a");
    switchTo("cloud-b");

    expect(chain.pickProvider("s1").providerId).toBe("cloud-a");
    expect(chain.isPrimary("cloud-a", "s1")).toBe(true);
    // Another session, and the turn's own next turn, follow the switch.
    expect(chain.pickProvider("s2").providerId).toBe("cloud-b");
    chain.freezeTurnPrimary("s1", null);
    expect(chain.pickProvider("s1").providerId).toBe("cloud-b");
  });

  it("still falls over from the frozen primary to its next link", () => {
    const { chain, switchTo } = harness();
    chain.freezeTurnPrimary("s1", "cloud-a");
    switchTo("cloud-b");

    // The chain is the one the turn started with (cloud-a, cloud-b, then
    // the local link), not the live one (cloud-b, cloud-a, local), where
    // the next link after cloud-a would be the local one.
    expect(chain.advanceFrom("cloud-a", http(503), "s1")).toBe("cloud-b");
    expect(chain.pickProvider("s1").providerId).toBe("cloud-b");
  });

  it("leaves memory sub-call partitions on the live active provider", () => {
    const { chain, switchTo } = harness();
    chain.freezeTurnPrimary("s1", "cloud-a");
    switchTo("cloud-b");
    expect(chain.pickProvider("reflection:s1").providerId).toBe("cloud-b");
  });

  it("ignores a frozen primary the config no longer has", () => {
    const { chain } = harness();
    chain.freezeTurnPrimary("s1", "removed");
    expect(chain.pickProvider("s1").providerId).toBe("cloud-a");
  });
});
