import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { getConfig, resetConfigCache } from "../../config/index.js";
import { setModelModeInConfig } from "../../config/model-mode-commands.js";
import { LOCAL_EMBEDDING_CHOICE_ID } from "./providers-model-options.js";
import { resolveLlmProviderApiKey } from "../../config/resolve-llm-api-key.js";
import {
  networkComputerKeyEnvVar,
  saveProviderWizardToConfig,
} from "./save-provider-wizard.js";
import { createProvidersWizardState } from "./providers-wizard-state.js";
import { resetSecretRefCache, type SecretSpawner } from "../../config/secret-ref-resolver.js";
import { EMPTY_SECRET_SOURCES, SECRET_KEY_ENV } from "../../config/secret-refs.js";
import { verifyWizardBeforeSave } from "./verify-wizard-before-save.js";

const ENV_KEYS = [
  "OPENROUTER_API_KEY",
  "AIMLAPI_API_KEY",
  "GEMINI_API_KEY",
  "OPENAI_COMPAT_API_KEY",
  "OPENAI_API_KEY",
  "GROQ_API_KEY",
  "LMSTUDIO_API_KEY",
  "NOUS_API_KEY",
] as const;

describe("saveProviderWizardToConfig", () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "provider-wizard-"));
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    for (const key of ENV_KEYS) delete process.env[key];
    resetConfigCache();
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
    delete process.env.ATOMIC_AGENT_STATE_DIR;
    for (const key of ENV_KEYS) delete process.env[key];
    resetConfigCache();
  });

  it("persists and activates an aimlapi text provider from onboarding", () => {
    const wizard = {
      ...createProvidersWizardState("add"),
      kind: "aimlapi" as const,
      phase: "pick_embedding" as const,
      apiKeyBuffer: "ai-test",
      selectedChatModelId: "openai/gpt-5-2",
      selectedEmbeddingChoiceId: LOCAL_EMBEDDING_CHOICE_ID,
    };

    const built = saveProviderWizardToConfig(wizard);
    const cfg = getConfig();

    expect(built.entry.id).toBe("aimlapi");
    expect(built.entry.modelMode).toBe("cloud");
    expect(process.env.AIMLAPI_API_KEY).toBe("ai-test");
    expect(cfg.llm?.activeTextProvider).toBe("aimlapi");
    expect(cfg.llm?.activeEmbeddingProvider).toBe("local-llama");
    expect(cfg.llm?.providers.find((p) => p.id === "aimlapi")).toMatchObject({
      kind: "aimlapi",
      modelMode: "cloud",
      defaultChatModel: "openai/gpt-5-2",
    });
  });

  it("persists and activates an OpenRouter text provider from onboarding", () => {
    const wizard = {
      ...createProvidersWizardState("add"),
      kind: "openrouter" as const,
      phase: "pick_embedding" as const,
      apiKeyBuffer: "sk-or-test",
      selectedChatModelId: "openai/gpt-5.5",
      selectedEmbeddingChoiceId: LOCAL_EMBEDDING_CHOICE_ID,
    };

    const built = saveProviderWizardToConfig(wizard);
    const cfg = getConfig();

    expect(built.entry.id).toBe("openrouter");
    expect(built.entry.modelMode).toBe("cloud");
    expect(process.env.OPENROUTER_API_KEY).toBe("sk-or-test");
    expect(cfg.llm?.activeTextProvider).toBe("openrouter");
    expect(cfg.llm?.activeEmbeddingProvider).toBe("local-llama");
    expect(cfg.llm?.providers.find((p) => p.id === "openrouter")).toMatchObject(
      {
        kind: "openrouter",
        modelMode: "cloud",
        defaultChatModel: "openai/gpt-5.5",
      },
    );
    expect(cfg.llm?.providers.some((p) => p.id === "local-llama")).toBe(true);
    setModelModeInConfig({ providerId: "openrouter", mode: "local" });
    setModelModeInConfig({ providerId: "openrouter", modelId: "small", mode: "local" });
    saveProviderWizardToConfig({ ...wizard, mode: "configure", providerId: "openrouter" });
    expect(getConfig().llm?.providers.find(p => p.id === "openrouter")).toMatchObject({ modelMode: "local", modelModes: { small: "local" } });
  });

  it("accepts an existing environment API key when the wizard key is empty", () => {
    process.env.OPENROUTER_API_KEY = "env-key";
    const wizard = {
      ...createProvidersWizardState("add"),
      kind: "openrouter" as const,
      phase: "pick_embedding" as const,
      selectedChatModelId: "openrouter/auto",
      selectedEmbeddingChoiceId: LOCAL_EMBEDDING_CHOICE_ID,
    };

    saveProviderWizardToConfig(wizard);

    expect(getConfig().llm?.activeTextProvider).toBe("openrouter");
  });

  it("stores OpenAI-compatible wizard keys under a neutral env name", () => {
    const wizard = {
      ...createProvidersWizardState("add"),
      kind: "openai-compatible" as const,
      phase: "chat_model_line" as const,
      apiKeyBuffer: "venice-key",
      baseUrlLine: "https://api.venice.ai/api/",
      chatModelLine: "venice-uncensored",
    };

    saveProviderWizardToConfig(wizard);

    expect(process.env.OPENAI_COMPAT_API_KEY).toBe("venice-key");
    expect(process.env.OPENAI_API_KEY).toBeUndefined();
    expect(
      getConfig().llm?.providers.find((p) => p.id === "openai-compatible"),
    ).toMatchObject({
      kind: "openai-compatible",
      // trailing slash normalized away — callers append `/v1/...`
      baseUrl: "https://api.venice.ai/api",
      modelMode: "local",
      defaultChatModel: "venice-uncensored",
    });
  });

  function lanWizard(apiKey: string) {
    return {
      ...createProvidersWizardState("add"),
      kind: "openai-compatible" as const,
      phase: "chat_model_line" as const,
      apiKeyBuffer: apiKey,
      baseUrlLine: "http://192.168.1.20:8080",
      chatModelLine: "qwen3.6-27b",
    };
  }

  it("keeps a key for another computer out of the shared compat variable (ATO-1066)", () => {
    process.env.OPENAI_COMPAT_API_KEY = "sk-real-cloud-key";
    const built = saveProviderWizardToConfig(lanWizard("lan-key"));
    const envVar = networkComputerKeyEnvVar(built.entry.id);
    onTestFinished(() => {
      delete process.env[envVar];
    });

    expect(envVar).toMatch(/^ATOMIC_AGENT_KEY_[A-Z0-9_]+$/);
    expect(built.entry.apiKeyEnvVar).toBe(envVar);
    expect(process.env[envVar]).toBe("lan-key");
    expect(process.env.OPENAI_COMPAT_API_KEY).toBe("sk-real-cloud-key");
    expect(resolveLlmProviderApiKey(built.entry)).toBe("lan-key");
  });

  // G3-2172-1: a bare `cmd://` asks the helper for the variable's own name.
  // The key gate reads it before the save, so it must ask under the name the
  // save writes; under the shared compat name this session would hold a
  // different key than the next start reads.
  it("reads a bare cmd:// for another computer under the variable the save writes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    resetSecretRefCache();
    onTestFinished(() => {
      vi.unstubAllGlobals();
      resetSecretRefCache();
    });
    const helper: SecretSpawner = async (_argv, options) => ({
      stdout: `key-for-${options.env[SECRET_KEY_ENV] ?? "nothing"}\n`,
      stderr: "",
      exitCode: 0,
      failure: null,
    });
    const wizard = lanWizard("cmd://");

    const gate = await verifyWizardBeforeSave(wizard, {
      secretRefs: { sources: { ...EMPTY_SECRET_SOURCES, command: ["helper"] }, spawn: helper },
    });
    if (!gate.proceed) throw new Error(gate.error);
    const built = saveProviderWizardToConfig(
      wizard,
      gate.resolvedKey === undefined ? {} : { resolvedKey: gate.resolvedKey },
    );
    const envVar = networkComputerKeyEnvVar(built.entry.id);
    onTestFinished(() => {
      delete process.env[envVar];
    });

    expect(built.entry.apiKeyEnvVar).toBe(envVar);
    expect(gate.resolvedKey).toBe(`key-for-${envVar}`);
    expect(process.env[envVar]).toBe(`key-for-${envVar}`);
  });

  it("saves another computer with a blank key and never hands it the shared key (ATO-1066)", () => {
    process.env.OPENAI_COMPAT_API_KEY = "sk-real-cloud-key";
    const built = saveProviderWizardToConfig(lanWizard(""));

    expect(built.entry.apiKeyEnvVar).toBeUndefined();
    expect(resolveLlmProviderApiKey(built.entry)).toBeUndefined();
  });

  function groqWizard(apiKey: string) {
    return {
      ...createProvidersWizardState("add"),
      kind: "openai-compatible" as const,
      presetId: "groq",
      phase: "chat_model_line" as const,
      apiKeyBuffer: apiKey,
      baseUrlLine: "https://api.groq.com/openai",
      chatModelLine: "llama-3.3-70b-versatile",
    };
  }

  it("stores a preset key under the service's own env var", () => {
    const built = saveProviderWizardToConfig(groqWizard("gsk-groq"));

    expect(built.entry.id).toBe("groq");
    expect(built.entry.modelMode).toBe("cloud");
    expect(built.entry.apiKeyEnvVar).toBe("GROQ_API_KEY");
    expect(process.env.GROQ_API_KEY).toBe("gsk-groq");
    // The shared compat variable stays free for hand-added endpoints.
    expect(process.env.OPENAI_COMPAT_API_KEY).toBeUndefined();
  });

  it("keeps two services' keys apart", () => {
    saveProviderWizardToConfig(groqWizard("gsk-groq"));
    saveProviderWizardToConfig({
      ...createProvidersWizardState("add"),
      kind: "openai-compatible" as const,
      presetId: "nous",
      phase: "chat_model_line" as const,
      apiKeyBuffer: "nous-key",
      baseUrlLine: "https://inference-api.nousresearch.com",
      chatModelLine: "hermes-4-405b",
    });

    // Adding Nous must not overwrite the Groq key (#69's failure mode).
    expect(process.env.GROQ_API_KEY).toBe("gsk-groq");
    expect(process.env.NOUS_API_KEY).toBe("nous-key");
  });

  it("updates the live environment when a key is replaced mid-session", () => {
    saveProviderWizardToConfig(groqWizard("gsk-old"));
    saveProviderWizardToConfig({
      ...groqWizard("gsk-new"),
      mode: "configure" as const,
      providerId: "groq",
    });

    // Not only .env: the running session must resolve the new key too.
    expect(process.env.GROQ_API_KEY).toBe("gsk-new");
  });

  // ATO-3133: the key gate already read the reference; the save stores that
  // value instead of reading the reference a second time (a second Touch ID
  // prompt for op://). A cmd:// reference with no helper configured stands
  // in for op here: read again, it fails and the variable stays unset.
  it("stores the value the key gate already read instead of reading the reference again", () => {
    const wizard = {
      ...createProvidersWizardState("add"),
      kind: "openrouter" as const,
      phase: "pick_embedding" as const,
      apiKeyBuffer: "cmd://openrouter",
      selectedChatModelId: "openai/gpt-5.5",
      selectedEmbeddingChoiceId: LOCAL_EMBEDDING_CHOICE_ID,
    };

    saveProviderWizardToConfig(wizard, { resolvedKey: "sk-or-read-once" });

    expect(process.env.OPENROUTER_API_KEY).toBe("sk-or-read-once");
    // .env keeps the reference, never the value.
    expect(readFileSync(join(stateDir, ".env"), "utf8")).toContain(
      "OPENROUTER_API_KEY=cmd://openrouter",
    );
  });

  it("refuses an empty key for a service that requires one", () => {
    expect(() => saveProviderWizardToConfig(groqWizard(""))).toThrow(
      /API key is empty/,
    );
  });

  it("saves LM Studio without any key", () => {
    const built = saveProviderWizardToConfig({
      ...createProvidersWizardState("add"),
      kind: "openai-compatible" as const,
      presetId: "lmstudio",
      phase: "chat_model_line" as const,
      apiKeyBuffer: "",
      baseUrlLine: "http://localhost:1234",
      chatModelLine: "qwen3-30b",
    });

    expect(built.entry.id).toBe("lmstudio");
    expect(built.entry.modelMode).toBe("local");
    // Empty key is the valid state for a local server: nothing lands in
    // the environment and the entry stores no key either.
    expect(process.env.LMSTUDIO_API_KEY).toBeUndefined();
    expect(built.entry.apiKey).toBeUndefined();
    expect(getConfig().llm?.activeTextProvider).toBe("lmstudio");
  });

  it("saves a hand-added loopback endpoint with no key", () => {
    // A raw llama-server on the operator's own machine: no preset, no key,
    // just a loopback base URL. An empty key is valid here.
    const built = saveProviderWizardToConfig({
      ...createProvidersWizardState("add"),
      kind: "openai-compatible" as const,
      phase: "chat_model_line" as const,
      apiKeyBuffer: "",
      baseUrlLine: "http://127.0.0.1:9931",
      chatModelLine: "qwen3-30b",
    });

    expect(built.entry.id).toBe("openai-compatible");
    expect(built.entry.modelMode).toBe("local");
    expect(built.entry.apiKey).toBeUndefined();
    expect(process.env.OPENAI_COMPAT_API_KEY).toBeUndefined();
    expect(getConfig().llm?.activeTextProvider).toBe("openai-compatible");
  });

  it("still refuses an empty key for a non-loopback custom URL", () => {
    // A remote OpenAI-compatible host with no preset needs a key: the
    // loopback exception must not weaken the check for real endpoints.
    expect(() =>
      saveProviderWizardToConfig({
        ...createProvidersWizardState("add"),
        kind: "openai-compatible" as const,
        phase: "chat_model_line" as const,
        apiKeyBuffer: "",
        baseUrlLine: "https://api.example.com",
        chatModelLine: "some-model",
      }),
    ).toThrow(/API key is empty/);
  });

  it("accepts a key whose only non-ASCII is a trimmable paste artifact", () => {
    // U+00A0 from a web-page copy is non-ASCII, but the persisted value
    // is trimmed — the save judges what it stores, not the raw buffer,
    // so the key screen and the save agree.
    saveProviderWizardToConfig({
      ...createProvidersWizardState("add"),
      kind: "openai-compatible" as const,
      phase: "chat_model_line" as const,
      apiKeyBuffer: "sk-clean\u00a0",
      baseUrlLine: "https://api.example.com",
      chatModelLine: "some-model",
    });
    expect(process.env.OPENAI_COMPAT_API_KEY).toBe("sk-clean");
  });

  it("refuses a non-ASCII key before it can reach a header", () => {
    // A stray Cyrillic character would otherwise crash the first request
    // with an opaque ByteString error; catch it at save time instead.
    expect(() =>
      saveProviderWizardToConfig({
        ...createProvidersWizardState("add"),
        kind: "openai-compatible" as const,
        phase: "chat_model_line" as const,
        apiKeyBuffer: "sk-т", // Cyrillic "т", code point 1090
        baseUrlLine: "https://api.example.com",
        chatModelLine: "some-model",
      }),
    ).toThrow(/non-ASCII/);
    // Nothing was written to .env for a rejected key.
    expect(process.env.OPENAI_COMPAT_API_KEY).toBeUndefined();
  });

  it("gives a second entry for the same service a numbered id", () => {
    saveProviderWizardToConfig(groqWizard("gsk-groq"));
    const second = saveProviderWizardToConfig({
      ...groqWizard(""),
      chatModelLine: "qwen-qwq-32b",
    });

    // The service key is already in the environment, so the second
    // entry saves without retyping it — and lands next to the first
    // entry instead of on top of it.
    expect(second.entry.id).toBe("groq-2");
    expect(second.entry.modelMode).toBe("cloud");
    const providers = getConfig().llm?.providers ?? [];
    expect(providers.find((p) => p.id === "groq")).toMatchObject({
      defaultChatModel: "llama-3.3-70b-versatile",
    });
    expect(providers.find((p) => p.id === "groq-2")).toMatchObject({
      defaultChatModel: "qwen-qwq-32b",
      apiKeyEnvVar: "GROQ_API_KEY",
    });
  });

  it("reconfigure keeps the entry id instead of minting a duplicate", () => {
    saveProviderWizardToConfig(groqWizard("gsk-groq"));

    const built = saveProviderWizardToConfig({
      ...createProvidersWizardState("configure", {
        providerId: "groq",
        kind: "openai-compatible",
        baseUrl: "https://api.groq.com/openai",
      }),
      phase: "chat_model_line" as const,
      chatModelLine: "qwen-qwq-32b",
    });

    expect(built.entry.id).toBe("groq");
    const providers = getConfig().llm?.providers ?? [];
    expect(
      providers.filter((p) => p.kind === "openai-compatible"),
    ).toHaveLength(1);
    expect(providers.find((p) => p.id === "groq")).toMatchObject({
      defaultChatModel: "qwen-qwq-32b",
      apiKeyEnvVar: "GROQ_API_KEY",
    });
    // The active provider still points at the same id — no duplicate
    // stole the selection.
    expect(getConfig().llm?.activeTextProvider).toBe("groq");
  });

  it("saves a claude-cli provider with an empty key and writes no .env", () => {
    const wizard = {
      ...createProvidersWizardState("add"),
      kind: "claude-cli" as const,
      phase: "chat_model_line" as const,
      apiKeyBuffer: "",
      chatModelLine: "opus",
      selectedEmbeddingChoiceId: LOCAL_EMBEDDING_CHOICE_ID,
    };

    // Would throw "API key is empty" for any key-based kind.
    const built = saveProviderWizardToConfig(wizard);

    expect(built.entry.kind).toBe("subscription-cli");
    expect(built.entry.modelMode).toBe("cloud");
    expect(built.entry.subscriptionCli).toEqual({ cli: "claude" });
    expect(built.entry.defaultChatModel).toBe("opus");

    const cfg = getConfig();
    expect(cfg.llm?.activeTextProvider).toBe("claude-cli");
    expect(cfg.llm?.activeEmbeddingProvider).toBe("local-llama");
    expect(existsSync(join(stateDir, ".env"))).toBe(false);
  });
});
