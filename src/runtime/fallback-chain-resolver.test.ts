import { describe, expect, it, vi } from "vitest";

import type { ResolvedLlmConfig } from "../llm/provider/registry/provider-types.js";
import { isPrivacyShieldEnabled, setPrivacyShieldEnabled } from "../privacy/index.js";
import { createFallbackChainResolver } from "./fallback-chain-resolver.js";

function llm(providers: ResolvedLlmConfig["providers"]): ResolvedLlmConfig {
  return {
    activeTextProvider: providers[0]!.id,
    activeEmbeddingProvider: providers[0]!.id,
    providers,
    toolTransport: "auto",
    fallback: { chain: providers.map((p) => p.id), appendLocal: true },
  };
}

describe("createFallbackChainResolver", () => {
  const config = llm([
    { id: "openrouter", kind: "openrouter", apiKey: "sk-or" },
    { id: "ollama", kind: "openai-compatible" },
    { id: "local-llama", kind: "llama-server" },
  ]);

  it("takes the configured chain as is until the registry exists", () => {
    const resolve = createFallbackChainResolver({
      readLlmConfig: () => config,
      builtProviderIds: () => null,
      logger: { warn: vi.fn() },
    });
    expect(resolve().chain).toEqual(["openrouter", "ollama", "local-llama"]);
  });

  it("drops a link the registry did not build, and says so once", () => {
    const warn = vi.fn();
    const resolve = createFallbackChainResolver({
      readLlmConfig: () => config,
      builtProviderIds: () => ["openrouter", "local-llama"],
      logger: { warn },
    });
    expect(resolve().chain).toEqual(["openrouter", "local-llama"]);
    expect(resolve().chain).toEqual(["openrouter", "local-llama"]);
    expect(warn.mock.calls).toEqual([
      ["llm: fallback link skipped (provider not built)", { id: "ollama" }],
    ]);
  });

  describe("a fallback link with no key", () => {
    const field = (dashscopeKey?: string): ResolvedLlmConfig => ({
      activeTextProvider: "aimlapi",
      activeEmbeddingProvider: "local-llama",
      toolTransport: "auto",
      providers: [
        { id: "aimlapi", kind: "aimlapi", apiKey: "sk-aiml" },
        {
          id: "dashscope",
          kind: "openai-compatible",
          baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode",
          defaultChatModel: "qwen-plus",
          ...(dashscopeKey ? { apiKey: dashscopeKey } : {}),
        },
        { id: "local-llama", kind: "llama-server" },
      ],
      fallback: { chain: ["dashscope"], appendLocal: true },
    });

    it("is skipped and logged as skipped, once", () => {
      const warn = vi.fn();
      const resolve = createFallbackChainResolver({
        readLlmConfig: () => field(),
        builtProviderIds: () => ["aimlapi", "dashscope", "local-llama"],
        logger: { warn },
      });
      expect(resolve().chain).toEqual(["aimlapi", "local-llama"]);
      expect(resolve().chain).toEqual(["aimlapi", "local-llama"]);
      expect(warn.mock.calls).toEqual([
        ["llm: fallback link skipped (no key)", { id: "dashscope" }],
      ]);
    });

    it("comes back the moment a key is saved, and is reported again if it loses it", () => {
      const warn = vi.fn();
      let config = field();
      const resolve = createFallbackChainResolver({
        readLlmConfig: () => config,
        builtProviderIds: () => null,
        logger: { warn },
      });
      expect(resolve().chain).toEqual(["aimlapi", "local-llama"]);
      config = field("sk-dash");
      expect(resolve().chain).toEqual(["aimlapi", "dashscope", "local-llama"]);
      config = field();
      expect(resolve().chain).toEqual(["aimlapi", "local-llama"]);
      expect(warn).toHaveBeenCalledTimes(2);
    });

    it("is never the primary: a keyless active provider is still asked", () => {
      const warn = vi.fn();
      const resolve = createFallbackChainResolver({
        readLlmConfig: () => ({ ...field(), activeTextProvider: "dashscope" }),
        builtProviderIds: () => null,
        logger: { warn },
      });
      expect(resolve().chain[0]).toBe("dashscope");
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe("a local link with no model downloaded", () => {
    const field: ResolvedLlmConfig = {
      activeTextProvider: "claude-cli",
      activeEmbeddingProvider: "local-llama",
      toolTransport: "auto",
      providers: [
        { id: "claude-cli", kind: "subscription-cli" },
        { id: "local-llama", kind: "llama-server" },
      ],
      fallback: { appendLocal: true },
    };

    it("is skipped, logged once, and back the moment the model is pulled", () => {
      // ATO-117: the auto-appended local link stood behind a `claude`
      // that was not installed, and the turn parked on it.
      const warn = vi.fn();
      let pulled = false;
      const resolve = createFallbackChainResolver({
        readLlmConfig: () => field,
        builtProviderIds: () => null,
        linkUnavailable: (_llm, id) => id === "local-llama" && !pulled,
        logger: { warn },
      });
      expect(resolve().chain).toEqual(["claude-cli"]);
      expect(resolve().chain).toEqual(["claude-cli"]);
      expect(warn.mock.calls).toEqual([
        [
          "llm: fallback link skipped (local model not downloaded)",
          { id: "local-llama" },
        ],
      ]);
      pulled = true;
      expect(resolve().chain).toEqual(["claude-cli", "local-llama"]);
    });
  });

  describe("a fallback link Privacy Shield does not cover (ATO-3947)", () => {
    const field: ResolvedLlmConfig = {
      activeTextProvider: "openrouter",
      activeEmbeddingProvider: "local-llama",
      toolTransport: "auto",
      providers: [
        { id: "openrouter", kind: "openrouter", apiKey: "sk-or" },
        { id: "claude-code", kind: "subscription-cli", subscriptionCli: { cli: "claude" } },
        { id: "local-llama", kind: "llama-server" },
      ],
      fallback: { chain: ["openrouter", "claude-code"], appendLocal: true },
    } as unknown as ResolvedLlmConfig;
    const built = () => ["openrouter", "claude-code", "local-llama"];

    it("is skipped while the shield is on, and logged once", () => {
      const warn = vi.fn();
      const resolve = createFallbackChainResolver({
        readLlmConfig: () => field,
        builtProviderIds: built,
        shieldEnabled: () => true,
        logger: { warn },
      });
      expect(resolve().chain).toEqual(["openrouter", "local-llama"]);
      expect(resolve().chain).toEqual(["openrouter", "local-llama"]);
      expect(warn.mock.calls).toEqual([
        ["llm: fallback link skipped (Privacy Shield does not cover it)", { id: "claude-code" }],
      ]);
    });

    it("stays in the chain while the shield is off", () => {
      const resolve = createFallbackChainResolver({
        readLlmConfig: () => field,
        builtProviderIds: built,
        shieldEnabled: () => false,
        logger: { warn: vi.fn() },
      });
      expect(resolve().chain).toEqual(["openrouter", "claude-code", "local-llama"]);
    });

    it("never drops an unshielded primary: the user picked it", () => {
      const resolve = createFallbackChainResolver({
        readLlmConfig: () => ({ ...field, activeTextProvider: "claude-code" }),
        builtProviderIds: built,
        shieldEnabled: () => true,
        logger: { warn: vi.fn() },
      });
      expect(resolve().chain[0]).toBe("claude-code");
      expect(resolve().chain).not.toContain(undefined);
    });

    it("reads the process switch the providers mask on when none is injected", () => {
      const before = isPrivacyShieldEnabled();
      try {
        setPrivacyShieldEnabled(true);
        const resolve = createFallbackChainResolver({
          readLlmConfig: () => field,
          builtProviderIds: built,
          logger: { warn: vi.fn() },
        });
        expect(resolve().chain).toEqual(["openrouter", "local-llama"]);
      } finally {
        setPrivacyShieldEnabled(before);
      }
    });

    it("follows the shield switch live", () => {
      let on = false;
      const resolve = createFallbackChainResolver({
        readLlmConfig: () => field,
        builtProviderIds: built,
        shieldEnabled: () => on,
        logger: { warn: vi.fn() },
      });
      expect(resolve().chain).toContain("claude-code");
      on = true;
      expect(resolve().chain).not.toContain("claude-code");
    });
  });
});
