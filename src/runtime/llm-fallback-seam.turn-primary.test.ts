import { describe, expect, it, vi } from "vitest";

import { ProviderFallbackChain } from "../llm/fallback/index.js";
import type { LlmProvider } from "../llm/provider/llm-provider.js";
import { OpenAiHttpError } from "../llm/provider/openai/openai-http.js";
import type { ResolvedLlmConfig } from "../llm/provider/registry/provider-types.js";
import { fakeAnswer, fakeProvider } from "../llm/provider/fake-provider.fixture.js";
import { createFallbackChainResolver } from "./fallback-chain-resolver.js";
import { createFallbackCompleter } from "./llm-fallback-seam.js";
import { TurnPrimaryPins } from "./turn-primary-pins.js";

/**
 * ATO-3920 through the real seam, chain and resolver: a turn keeps the
 * primary and the model it started on when the active provider or its
 * model is switched mid-turn, its fallback links still answer for it,
 * and usage is folded against the link that served.
 */
function rig(failing: ReadonlySet<string> = new Set()) {
  const state = { active: "cloud-a", models: { "cloud-a": "model-a1", "cloud-b": "model-b1" } as Record<string, string> };
  const read = (): ResolvedLlmConfig => ({
    activeTextProvider: state.active,
    activeEmbeddingProvider: "local-llama",
    toolTransport: "auto",
    providers: [
      { id: "cloud-a", kind: "openrouter", apiKey: "k", defaultChatModel: state.models["cloud-a"]! },
      { id: "cloud-b", kind: "openrouter", apiKey: "k", defaultChatModel: state.models["cloud-b"]! },
      { id: "local-llama", kind: "llama-server" },
    ],
    fallback: { chain: ["cloud-a", "cloud-b"], appendLocal: true },
  });
  const chain = new ProviderFallbackChain({
    resolve: createFallbackChainResolver({ readLlmConfig: read, builtProviderIds: () => null, logger: { warn: vi.fn() } }),
  });
  const served: Array<{ link: string; model: string | undefined }> = [];
  const providerFor = (id: string, model?: string): LlmProvider =>
    fakeProvider(id, id === "local-llama" ? "grammar" : "native_tools", async () => {
      served.push({ link: id, model });
      if (failing.has(id)) throw new OpenAiHttpError("down", 503, `http://${id}`, false, null, id);
      return fakeAnswer(id);
    });
  const pins = new TurnPrimaryPins({
    registry: { holdForTurn: () => () => undefined, get activeTextProviderId() { return state.active; } },
    chain,
    liveChatModel: (id) => state.models[id] ?? null,
  });
  const usage: string[] = [];
  const complete = createFallbackCompleter({
    fallbackChain: chain,
    // The shape of the runtime's resolver: the turn's starting model,
    // once the live entry names another one.
    resolveSlice: (providerId, pinnedModel, sessionId) => {
      const model = pinnedModel ?? pins.divergedModelFor(sessionId, providerId) ?? state.models[providerId];
      const provider = providerFor(providerId, model);
      return { provider, transport: provider.capabilities.toolTransport };
    },
    recordUnaryUsage: (_params, _result, providerId) => usage.push(providerId),
    recordStreamUsage: () => {},
  });
  const ask = (sessionId: string) =>
    complete({ prompt: "hi", grammar: 'root ::= "ok"', slotId: 0, sessionId, tools: [] });
  return { state, pins, served, usage, ask };
}

describe("a turn keeps the primary it started on (ATO-3920)", () => {
  it("serves the rest of the turn on the old provider and the next turn on the new one", async () => {
    const r = rig();
    const end = r.pins.begin("s1", { providerId: "cloud-a", chatModel: "model-a1" });
    await r.ask("s1");
    r.state.active = "cloud-b";

    await r.ask("s1");
    await r.ask("s2");
    end();
    await r.ask("s1");

    expect(r.served.map((s) => s.link)).toEqual(["cloud-a", "cloud-a", "cloud-b", "cloud-b"]);
    // Priced against the link that served.
    expect(r.usage).toEqual(["cloud-a", "cloud-a", "cloud-b", "cloud-b"]);
  });

  it("keeps the old model when the model is switched on the same provider", async () => {
    const r = rig();
    const end = r.pins.begin("s1", { providerId: "cloud-a", chatModel: "model-a1" });
    r.state.models["cloud-a"] = "model-a2";

    await r.ask("s1");
    end();
    await r.ask("s1");

    expect(r.served).toEqual([
      { link: "cloud-a", model: "model-a1" },
      { link: "cloud-a", model: "model-a2" },
    ]);
  });

  it("still falls over from the frozen primary along the chain it started with", async () => {
    const r = rig(new Set(["cloud-a"]));
    r.pins.begin("s1", { providerId: "cloud-a", chatModel: "model-a1" });
    r.state.active = "local-llama";

    const result = await r.ask("s1");

    expect(r.served.map((s) => s.link)).toEqual(["cloud-a", "cloud-b"]);
    expect(result.modelId).toBe("cloud-b-model");
  });
});
