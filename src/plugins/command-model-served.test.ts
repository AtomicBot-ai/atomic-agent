import { describe, expect, it } from "vitest";

import { providerServesModel } from "./command-model-served.js";

describe("providerServesModel (ATO-2285, review G3-2181-1)", () => {
  it("knows the bundled OpenRouter catalog and not a bare Claude alias", () => {
    const openrouter = { id: "openrouter", kind: "openrouter" };
    expect(providerServesModel(openrouter, "anthropic/claude-haiku-4.5")).toBe(true);
    expect(providerServesModel(openrouter, "haiku")).toBe(false);
  });

  it("knows the entry's own default and userModels, case-insensitively", () => {
    const entry = { id: "vllm", kind: "openai-compatible", baseUrl: "https://llm.example.com/v1",
      defaultChatModel: "Big", userModels: [{ id: "small", kind: "chat" as const }] };
    expect(providerServesModel(entry, "big")).toBe(true);
    expect(providerServesModel(entry, "SMALL")).toBe(true);
    expect(providerServesModel(entry, "sonnet")).toBe(false);
  });

  it("knows a Claude CLI entry's aliases and claude-* ids", () => {
    const entry = { id: "claude-sub", kind: "subscription-cli", subscriptionCli: { cli: "claude" } } as Parameters<typeof providerServesModel>[0];
    expect(providerServesModel(entry, "haiku")).toBe(true);
    expect(providerServesModel(entry, "claude-sonnet-4-5")).toBe(true);
    expect(providerServesModel(entry, "gpt-5")).toBe(false);
  });
});
