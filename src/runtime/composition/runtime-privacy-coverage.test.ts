import { describe, expect, it } from "vitest";

import { getConfig, type AtomicAgentConfig } from "../../config/index.js";
import { isShieldedProviderEntry, privacyShieldCoverage } from "./runtime-privacy-coverage.js";
import { createPrivacyShieldControl } from "./runtime-privacy-shield.js";

function activeIs(entry: Record<string, unknown>): AtomicAgentConfig {
  const base = getConfig();
  return {
    ...base,
    llm: {
      activeTextProvider: entry.id,
      activeEmbeddingProvider: "embed",
      providers: [entry],
      toolTransport: "auto",
    },
  } as unknown as AtomicAgentConfig;
}

const openai = { id: "openai", kind: "openai-compatible", baseUrl: "https://api.example.invalid/v1", model: "m" };
const claudeCli = { id: "claude-code", kind: "subscription-cli", subscriptionCli: { cli: "claude" } };
const chatgpt = { id: "chatgpt-sub", kind: "subscription-oauth", subscriptionOauth: { service: "chatgpt" } };
const copilot = { id: "copilot", kind: "subscription-oauth", subscriptionOauth: { service: "copilot" } };

describe("Privacy Shield coverage of the active provider (ATO-2808, ATO-3029)", () => {
  it("does not cover a vendor CLI", () => {
    expect(privacyShieldCoverage(activeIs(claudeCli))).toEqual({
      shielded: false,
      provider: "claude-code",
      kind: "subscription-cli",
      uncovered: ["claude-code"],
    });
  });

  it("covers a ChatGPT sign-in, which masks its Responses body (ATO-3034)", () => {
    expect(privacyShieldCoverage(activeIs(chatgpt))).toEqual({
      shielded: true,
      provider: "chatgpt-sub",
      kind: "subscription-oauth",
      uncovered: [],
    });
    expect(isShieldedProviderEntry({ id: "c", kind: "subscription-oauth" }, undefined)).toBe(true);
  });

  it("covers an OpenAI-compatible provider and a Copilot sign-in (an OpenAiProvider)", () => {
    expect(privacyShieldCoverage(activeIs(openai)).shielded).toBe(true);
    expect(privacyShieldCoverage(activeIs(copilot))).toEqual({
      shielded: true,
      provider: "copilot",
      kind: "subscription-oauth",
      uncovered: [],
    });
  });

  it("is on the runtime control, whatever the names switch says", () => {
    const control = createPrivacyShieldControl({
      persist: () => {},
      coverage: () => privacyShieldCoverage(activeIs(claudeCli)),
    });
    expect(control.coverage?.()).toEqual({
      shielded: false,
      provider: "claude-code",
      kind: "subscription-cli",
      uncovered: ["claude-code"],
    });
  });
});

describe("Privacy Shield coverage of the fallback chain (ATO-3947)", () => {
  function withFallback(fallback?: Record<string, unknown>): AtomicAgentConfig {
    const config = activeIs(openai);
    return {
      ...config,
      llm: { ...config.llm, providers: [openai, claudeCli], ...(fallback ? { fallback } : {}) },
    } as unknown as AtomicAgentConfig;
  }

  it("names a vendor CLI fallback behind a covered active provider", () => {
    expect(privacyShieldCoverage(withFallback({ chain: ["openai", "claude-code"] }))).toEqual({
      shielded: false,
      provider: "openai",
      kind: "openai-compatible",
      uncovered: ["claude-code"],
    });
  });

  it("is shielded when the CLI is configured but not in the chain", () => {
    expect(privacyShieldCoverage(withFallback())).toEqual({
      shielded: true,
      provider: "openai",
      kind: "openai-compatible",
      uncovered: [],
    });
  });
});

describe("Privacy Shield coverage of a llama-server off this machine (review round 1, F7)", () => {
  const llama = { id: "local-llama", kind: "llama-server" };
  function withLlama(localModelsUrl: string, entry: Record<string, unknown> = llama): AtomicAgentConfig {
    const config = activeIs(openai);
    return {
      ...config,
      localModels: { ...config.localModels, url: localModelsUrl },
      llm: { ...config.llm, providers: [openai, entry], fallback: { chain: ["openai", "local-llama"] } },
    } as unknown as AtomicAgentConfig;
  }

  it("covers a llama-server on this machine (the shield has nothing to mask for it)", () => {
    expect(privacyShieldCoverage(withLlama("http://127.0.0.1:19091")).uncovered).toEqual([]);
  });

  it("names a llama-server on a rented GPU: it is never masked and the prompt leaves the machine", () => {
    expect(privacyShieldCoverage(withLlama("http://203.0.113.7:8080"))).toEqual({
      shielded: false,
      provider: "openai",
      kind: "openai-compatible",
      uncovered: ["local-llama"],
    });
  });

  it("names a llama-server on the local network, and one whose own URL is remote", () => {
    expect(privacyShieldCoverage(withLlama("http://192.168.1.20:8080")).uncovered).toEqual(["local-llama"]);
    expect(
      privacyShieldCoverage(withLlama("http://127.0.0.1:19091", { ...llama, url: "http://gpu-box:8080" })).uncovered,
    ).toEqual(["local-llama"]);
  });

  it("names an OpenAI-compatible server on the local network, which the shield treats as local", () => {
    const lan = { id: "lan", kind: "openai-compatible", baseUrl: "http://192.168.1.20:1234/v1", model: "m" };
    expect(isShieldedProviderEntry(lan, undefined)).toBe(false);
    expect(isShieldedProviderEntry({ ...lan, baseUrl: "http://localhost:1234/v1" }, undefined)).toBe(true);
    expect(isShieldedProviderEntry(openai, undefined)).toBe(true);
  });
});
