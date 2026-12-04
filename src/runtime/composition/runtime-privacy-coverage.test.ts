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
  it("does not cover a vendor CLI or a ChatGPT sign-in", () => {
    expect(privacyShieldCoverage(activeIs(claudeCli))).toEqual({
      shielded: false,
      provider: "claude-code",
      kind: "subscription-cli",
    });
    expect(privacyShieldCoverage(activeIs(chatgpt))).toEqual({
      shielded: false,
      provider: "chatgpt-sub",
      kind: "subscription-oauth",
    });
  });

  it("covers an OpenAI-compatible provider and a Copilot sign-in (an OpenAiProvider)", () => {
    expect(privacyShieldCoverage(activeIs(openai)).shielded).toBe(true);
    expect(privacyShieldCoverage(activeIs(copilot))).toEqual({
      shielded: true,
      provider: "copilot",
      kind: "subscription-oauth",
    });
  });

  it("reads a subscription-oauth entry without a service as ChatGPT, the factory default", () => {
    expect(isShieldedProviderEntry({ kind: "subscription-oauth" })).toBe(false);
  });

  it("is on the runtime control, whatever the names switch says", () => {
    const control = createPrivacyShieldControl({
      persist: () => {},
      coverage: () => privacyShieldCoverage(activeIs(claudeCli)),
    });
    expect(control.coverage?.()).toEqual({ shielded: false, provider: "claude-code", kind: "subscription-cli" });
  });
});
