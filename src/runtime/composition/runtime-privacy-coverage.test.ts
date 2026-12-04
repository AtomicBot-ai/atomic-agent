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
    expect(isShieldedProviderEntry({ kind: "subscription-oauth" })).toBe(true);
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
