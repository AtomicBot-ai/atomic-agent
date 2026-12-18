import { describe, expect, it } from "vitest";

import { getConfig, type AtomicAgentConfig } from "../../config/index.js";
import { privacyNamesStatus } from "./runtime-privacy-names-status.js";

function withNames(
  localNames: boolean,
  llm: AtomicAgentConfig["llm"],
  localModelsUrl = "http://127.0.0.1:9931",
): AtomicAgentConfig {
  const base = getConfig();
  return {
    ...base,
    localModels: { ...base.localModels, url: localModelsUrl },
    llm,
    privacy: { shield: { enabled: true, localNames } },
  } as AtomicAgentConfig;
}

const cloudOnly = {
  activeTextProvider: "cloud",
  activeEmbeddingProvider: "embed",
  providers: [{ id: "cloud", kind: "openai-compatible", baseUrl: "https://api.example.invalid/v1", model: "big" }],
  toolTransport: "auto",
} as unknown as AtomicAgentConfig["llm"];

const withLocal = {
  activeTextProvider: "cloud",
  activeEmbeddingProvider: "embed",
  providers: [
    { id: "cloud", kind: "openai-compatible", baseUrl: "https://api.example.invalid/v1", model: "big" },
    { id: "lmstudio", kind: "openai-compatible", baseUrl: "http://localhost:1234/v1", model: "qwen3-4b" },
  ],
  toolTransport: "auto",
} as unknown as AtomicAgentConfig["llm"];

describe("privacyNamesStatus (ATO-2527)", () => {
  it("is off when the switch is off, and still names the model it would use", () => {
    expect(privacyNamesStatus(withNames(false, withLocal))).toEqual({
      enabled: false,
      state: "off",
      model: { provider: "lmstudio", model: "qwen3-4b" },
    });
  });

  it("is ready with a model on this machine", () => {
    expect(privacyNamesStatus(withNames(true, withLocal))).toEqual({
      enabled: true,
      state: "ready",
      model: { provider: "lmstudio", model: "qwen3-4b" },
    });
  });

  it("says there is no local model when only cloud providers are set", () => {
    expect(privacyNamesStatus(withNames(true, cloudOnly))).toEqual({
      enabled: true,
      state: "no-local-model",
      model: null,
    });
  });

  it("does not promise masking when the chat runs on a vendor CLI", () => {
    for (const kind of ["subscription-cli"]) {
      const llm = {
        ...withLocal,
        activeTextProvider: "sub",
        providers: [...(withLocal as unknown as { providers: unknown[] }).providers, { id: "sub", kind }],
      } as unknown as AtomicAgentConfig["llm"];
      expect(privacyNamesStatus(withNames(true, llm))).toEqual({
        enabled: true,
        state: "provider-not-shielded",
        model: { provider: "lmstudio", model: "qwen3-4b" },
      });
      expect(privacyNamesStatus(withNames(false, llm)).state).toBe("off");
    }
  });

  it("treats a ChatGPT sign-in as covered: its Responses body is masked (ATO-3034)", () => {
    const llm = {
      ...withLocal,
      activeTextProvider: "sub",
      providers: [
        ...(withLocal as unknown as { providers: unknown[] }).providers,
        { id: "sub", kind: "subscription-oauth", subscriptionOauth: { service: "chatgpt" } },
      ],
    } as unknown as AtomicAgentConfig["llm"];
    expect(privacyNamesStatus(withNames(true, llm)).state).toBe("ready");
  });

  it("treats a Copilot sign-in as covered: it is an OpenAI-compatible client (ATO-3029)", () => {
    const llm = {
      ...withLocal,
      activeTextProvider: "copilot",
      providers: [
        ...(withLocal as unknown as { providers: unknown[] }).providers,
        { id: "copilot", kind: "subscription-oauth", subscriptionOauth: { service: "copilot" } },
      ],
    } as unknown as AtomicAgentConfig["llm"];
    expect(privacyNamesStatus(withNames(true, llm)).state).toBe("ready");
  });

  it("does not count a llama-server on another computer, and does not cover it when it is the chat model", () => {
    expect(privacyNamesStatus(withNames(true, withLocal, "http://192.168.1.20:9931")).state).toBe("ready");
    expect(privacyNamesStatus(withNames(true, undefined, "http://192.168.1.20:9931")).state).toBe(
      "provider-not-shielded",
    );
    expect(privacyNamesStatus(withNames(true, undefined)).state).toBe("ready");
  });
});
