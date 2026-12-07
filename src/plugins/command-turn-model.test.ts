import { describe, expect, it } from "vitest";

import type { ResolvedLlmConfig } from "../llm/provider/registry/provider-types.js";
import { resolveCommandTurnModel } from "./command-turn-model.js";

const resolved: ResolvedLlmConfig = {
  activeTextProvider: "openrouter",
  activeEmbeddingProvider: "local-llama",
  toolTransport: "auto",
  providers: [
    { id: "local-llama", kind: "llama-server", url: "http://127.0.0.1:19091" },
    { id: "openrouter", kind: "openrouter", defaultChatModel: "z-ai/glm-5" },
    { id: "groq", kind: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", defaultChatModel: "llama-3.3-70b" },
    { id: "vllm", kind: "openai-compatible", baseUrl: "https://llm.example.com/v1", defaultChatModel: "big",
      userModels: [{ id: "small", kind: "chat" }] },
    { id: "claude-sub", kind: "subscription-cli", subscriptionCli: { cli: "claude" } } as ResolvedLlmConfig["providers"][number],
  ],
};

describe("an own command's model: field (ATO-2285)", () => {
  it("keeps the current model with no field or inherit, as Claude Code does", () => {
    expect(resolveCommandTurnModel(undefined, resolved, "openrouter")).toEqual({ kind: "current" });
    expect(resolveCommandTurnModel("  ", resolved, "openrouter")).toEqual({ kind: "current" });
    expect(resolveCommandTurnModel("Inherit", resolved, "openrouter")).toEqual({ kind: "current" });
  });

  it("reads a bare id as a model on the active provider, vendor slashes included", () => {
    expect(resolveCommandTurnModel("anthropic/claude-haiku-4.5", resolved, "openrouter"))
      .toEqual({ kind: "pinned", providerId: "openrouter", model: "anthropic/claude-haiku-4.5" });
  });

  it("reads <provider>/<model> when the first part names a configured provider", () => {
    expect(resolveCommandTurnModel("Groq/llama-3.1-8b-instant", resolved, "openrouter"))
      .toEqual({ kind: "pinned", providerId: "groq", model: "llama-3.1-8b-instant" });
  });

  it("refuses a model on a local llama.cpp link, which serves the one model it loaded", () => {
    const pick = resolveCommandTurnModel("qwen-3.5-4b", resolved, "local-llama");
    expect(pick.kind).toBe("refused");
    expect(pick.kind === "refused" && pick.reason).toContain("local model");
    expect(resolveCommandTurnModel("local-llama/qwen-3.5-4b", resolved, "openrouter").kind).toBe("refused");
  });

  it("refuses a provider prefix with no model after it", () => {
    expect(resolveCommandTurnModel("groq/", resolved, "openrouter").kind).toBe("refused");
  });

  // Review G3-2181-1: a pinned turn never falls over, so a model the
  // provider does not serve must not pin it.
  it("refuses a bare Claude Code alias on a provider that does not serve it", () => {
    const pick = resolveCommandTurnModel("haiku", resolved, "openrouter");
    expect(pick.kind).toBe("refused");
    expect(pick.kind === "refused" && pick.reason).toBe('"openrouter" does not list a model "haiku"');
    expect(resolveCommandTurnModel("sonnet", resolved, "groq").kind).toBe("refused");
    expect(resolveCommandTurnModel("claude-haiku-4-5", resolved, "groq").kind).toBe("refused");
    expect(resolveCommandTurnModel("groq/claude-haiku-4-5", resolved, "openrouter").kind).toBe("refused");
  });

  it("refuses an id an endpoint with no catalog does not list, and pins one it lists", () => {
    expect(resolveCommandTurnModel("other", resolved, "vllm").kind).toBe("refused");
    expect(resolveCommandTurnModel("small", resolved, "vllm"))
      .toEqual({ kind: "pinned", providerId: "vllm", model: "small" });
    expect(resolveCommandTurnModel("big", resolved, "vllm"))
      .toEqual({ kind: "pinned", providerId: "vllm", model: "big" });
  });

  it("pins a Claude alias on a Claude CLI entry, which resolves it itself", () => {
    expect(resolveCommandTurnModel("haiku", resolved, "claude-sub"))
      .toEqual({ kind: "pinned", providerId: "claude-sub", model: "haiku" });
    expect(resolveCommandTurnModel("claude-haiku-4-5", resolved, "claude-sub").kind).toBe("pinned");
  });
});
