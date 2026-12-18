import { describe, expect, it, vi } from "vitest";

import type { LlamaServerClient } from "../../llama-server-client.js";
import { PLAIN_INSTRUCT_PROFILE } from "../../model-profile.js";
import type { CompletionRequest, CompletionResult } from "../completion-types.js";
import { LlamaServerProvider } from "./llama-server-provider.js";

/**
 * ATO-3451: a `llama-server` entry on another llama.cpp server is handed
 * the main local server's profile and model id. Neither describes the
 * model that server runs, so neither may shape what is sent to it.
 */

const MAIN_SAMPLING = { temperature: 0.6, topK: 20, minP: 0 };

function build(foreignServer: boolean, modelId: { current: string }) {
  const sent: CompletionRequest[] = [];
  const complete = vi.fn(async (request: CompletionRequest) => {
    sent.push(request);
    return { text: "x" } as unknown as CompletionResult;
  });
  const applyTemplate = vi.fn(
    async (messages: ReadonlyArray<{ role: string; content: string }>) =>
      messages.map((m) => `[${m.role}]${m.content}`).join(""),
  );
  const client = { complete, applyTemplate } as unknown as LlamaServerClient;
  const provider = new LlamaServerProvider(client, {
    id: foreignServer ? "box2" : "local-llama",
    getProfile: () => ({
      ...PLAIN_INSTRUCT_PROFILE,
      sampling: MAIN_SAMPLING,
      modelPath: "/data/models/qwen-3.5-4b/Qwen3.5-4B-Q4_K_M.gguf",
    }),
    getModelId: () => modelId.current,
    visionEnabledByConfig: false,
    visionAutoDetect: false,
    maxImageBytes: 1024,
    maxImagesPerCall: 1,
    requestTimeoutMs: 30_000,
    foreignServer,
  });
  return { provider, sent, applyTemplate };
}

describe("LlamaServerProvider on another llama.cpp server (ATO-3451)", () => {
  it("does not send the main model's recommended sampling", async () => {
    const { provider, sent } = build(true, { current: "qwen-3.5-4b" });
    await provider.complete({ prompt: "p" });
    expect(sent[0]).not.toHaveProperty("modelSampling");
    expect(sent[0]).not.toHaveProperty("userSampling");
  });

  it("still sends it on the main server", async () => {
    const { provider, sent } = build(false, { current: "qwen-3.5-4b" });
    await provider.complete({ prompt: "p" });
    expect(sent[0]?.modelSampling).toBeDefined();
  });

  it("keeps a sampling set the caller put on the request", async () => {
    const { provider, sent } = build(true, { current: "qwen-3.5-4b" });
    await provider.complete({ prompt: "p", modelSampling: { temperature: 1 } });
    expect(sent[0]?.modelSampling).toEqual({ temperature: 1 });
  });

  it("keys its template cache by the entry, not by the main server's model", async () => {
    const modelId = { current: "qwen-3.5-4b" };
    const { provider, applyTemplate } = build(true, modelId);
    const chat = { system: "SYS", user: "TAIL", prefixHash: "h" };
    await provider.complete({ prompt: "raw", chat });
    // The main server swapping its model says nothing about this server.
    modelId.current = "gemma-4-e4b";
    await provider.complete({ prompt: "raw", chat: { ...chat, user: "TAIL2" } });
    expect(applyTemplate).toHaveBeenCalledTimes(1);
  });

  it("re-renders on the main server when its model changes", async () => {
    const modelId = { current: "qwen-3.5-4b" };
    const { provider, applyTemplate } = build(false, modelId);
    const chat = { system: "SYS", user: "TAIL", prefixHash: "h" };
    await provider.complete({ prompt: "raw", chat });
    modelId.current = "gemma-4-e4b";
    await provider.complete({ prompt: "raw", chat: { ...chat, user: "TAIL2" } });
    expect(applyTemplate).toHaveBeenCalledTimes(2);
  });

  it("sends no slot of the main server's pool to another server", async () => {
    const { provider, sent } = build(true, { current: "qwen-3.5-4b" });
    // A side call takes slot 3 of the main pool (`sideCallSlotId`).
    await provider.complete({ prompt: "p", slotId: 3, cachePrompt: true });
    expect(sent[0]?.slotId).toBe(-1);
    expect(sent[0]?.cachePrompt).toBe(true);
  });

  it("keeps the slot id on the main server", async () => {
    const { provider, sent } = build(false, { current: "qwen-3.5-4b" });
    await provider.complete({ prompt: "p", slotId: 3, cachePrompt: true });
    expect(sent[0]?.slotId).toBe(3);
  });
});
