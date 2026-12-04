import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Key } from "ink";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "../../config/index.js";
import { fetchOpenAiCompatModels } from "../../llm/provider/openai/fetch-openai-compat-models.js";
import { upsertLlmProvider } from "../../config/llm-provider-commands.js";
import { PICK_WINDOW } from "../components/pick-list-geometry.js";
import { PROVIDER_PRESETS } from "./provider-presets.js";
import { LOCAL_EMBEDDING_CHOICE_ID } from "./providers-model-options.js";
import {
  handleProvidersWizardKey,
  listCompatChatModelPicks,
} from "./providers-wizard-key-bindings.js";
import { KIND_ROW_ORDER } from "./providers-wizard-phases.js";
import { createProvidersWizardState } from "./providers-wizard-state.js";
import type { ProvidersWizardState } from "./providers-wizard-state.js";

function emptyKey(overrides: Partial<Key> = {}): Key {
  return {
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageDown: false,
    pageUp: false,
    home: false,
    end: false,
    return: false,
    escape: false,
    ctrl: false,
    shift: false,
    tab: false,
    backspace: false,
    delete: false,
    meta: false,
    ...overrides,
  };
}

function presetRowIndex(id: string): number {
  return KIND_ROW_ORDER.findIndex(
    (row) => typeof row === "object" && row.presetId === id,
  );
}

describe("createProvidersWizardState configure prefill", () => {
  it("prefills baseUrlLine from the stored base URL", () => {
    const wizard = createProvidersWizardState("configure", {
      providerId: "my-vllm",
      kind: "openai-compatible",
      baseUrl: "http://192.168.1.50:8000",
    });
    expect(wizard.baseUrlLine).toBe("http://192.168.1.50:8000");
    expect(wizard.phase).toBe("api_key");
  });

  it("keeps baseUrlLine empty when no stored URL is passed", () => {
    const wizard = createProvidersWizardState("configure", {
      providerId: "my-vllm",
      kind: "openai-compatible",
    });
    expect(wizard.baseUrlLine).toBe("");
  });

  it("recovers the preset identity of the entry being reconfigured", () => {
    // Reconfiguring `groq` must stay Groq: the key screen names
    // GROQ_API_KEY and the save keeps the id instead of minting an
    // `openai-compatible` duplicate.
    const wizard = createProvidersWizardState("configure", {
      providerId: "groq",
      kind: "openai-compatible",
      baseUrl: "https://api.groq.com/openai",
    });
    expect(wizard.presetId).toBe("groq");
    expect(wizard.providerId).toBe("groq");
  });

  it("skips the key screen for a CLI-backed entry and prefills its model", () => {
    // No key exists for a subscription CLI, so `api_key` would be a dead
    // end; the model id is the only thing configure can change.
    const wizard = createProvidersWizardState("configure", {
      providerId: "claude-cli",
      kind: "claude-cli",
      chatModel: "opus",
    });
    expect(wizard.phase).toBe("chat_model_line");
    expect(wizard.chatModelLine).toBe("opus");
  });

  it("saves a CLI-backed model line straight from the model step", () => {
    const wizard = createProvidersWizardState("configure", {
      providerId: "claude-cli",
      kind: "claude-cli",
      chatModel: "opus",
    });
    const result = handleProvidersWizardKey(
      "",
      emptyKey({ return: true }),
      wizard,
    );
    expect(result).toMatchObject({ handled: true, submit: true });
  });

  it("recovers the preset behind a numbered entry id", () => {
    const wizard = createProvidersWizardState("configure", {
      providerId: "groq-2",
      kind: "openai-compatible",
    });
    expect(wizard.presetId).toBe("groq");
    expect(wizard.providerId).toBe("groq-2");
  });

  it("leaves presetId empty for hand-added compat entries", () => {
    const wizard = createProvidersWizardState("configure", {
      providerId: "my-vllm",
      kind: "openai-compatible",
    });
    expect(wizard.presetId).toBeNull();
  });
});

describe("KIND_ROW_ORDER", () => {
  it("lists the subscription CLI first, then catalogs, presets alphabetically by label, manual last", () => {
    // A CLI-backed provider needs no key and no endpoint, so it is the
    // shortest path from a fresh install to a working agent.
    expect(KIND_ROW_ORDER[0]).toBe("claude-cli");
    expect(KIND_ROW_ORDER[1]).toBe("codex-cli");
    expect(KIND_ROW_ORDER[2]).toBe("openrouter");
    expect(KIND_ROW_ORDER[3]).toBe("aimlapi");
    expect(KIND_ROW_ORDER[4]).toBe("gemini");
    expect(KIND_ROW_ORDER[KIND_ROW_ORDER.length - 1]).toBe("openai-compatible");

    const presetRows = KIND_ROW_ORDER.slice(5, -1);
    expect(presetRows).toEqual(
      PROVIDER_PRESETS.map((preset) => ({ presetId: preset.id })),
    );
    const labels = PROVIDER_PRESETS.map((p) => p.label);
    const sorted = [...labels].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(labels).toEqual(sorted);
  });
});

describe("handleProvidersWizardKey", () => {
  it("takes the Claude CLI row straight past the API-key screen", () => {
    let wizard = createProvidersWizardState("add");
    wizard = { ...wizard, cursor: KIND_ROW_ORDER.indexOf("claude-cli") };
    wizard = next(wizard, "", emptyKey({ return: true }));
    // There is no key to paste — the CLI authenticates from its own
    // session — so stopping on `api_key` would be a dead end.
    expect(wizard).toMatchObject({
      kind: "claude-cli",
      phase: "chat_model_line",
    });
    expect(wizard.presetId).toBeNull();
  });

  it("takes the Codex CLI row straight past the API-key screen too", () => {
    let wizard = createProvidersWizardState("add");
    wizard = { ...wizard, cursor: KIND_ROW_ORDER.indexOf("codex-cli") };
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard).toMatchObject({
      kind: "codex-cli",
      phase: "chat_model_line",
    });
  });

  it("takes Gemini from API key directly to model selection", () => {
    let wizard = createProvidersWizardState("add");
    wizard = { ...wizard, cursor: KIND_ROW_ORDER.indexOf("gemini") };
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard).toMatchObject({ kind: "gemini", phase: "api_key" });

    for (const ch of "gk") wizard = next(wizard, ch, emptyKey());
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("chat_model_line");
    expect(wizard.phase).not.toBe("base_url");
  });

  it("walks the aimlapi onboarding flow when the cursor lands on it", () => {
    let wizard = createProvidersWizardState("add");

    // Addressed by name so inserting a row above it does not silently
    // repoint this flow at a different provider.
    wizard = { ...wizard, cursor: KIND_ROW_ORDER.indexOf("aimlapi") };
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.kind).toBe("aimlapi");
    expect(wizard.phase).toBe("api_key");

    for (const ch of "ak") {
      wizard = next(wizard, ch, emptyKey());
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("pick_chat_model");

    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("pick_embedding");

    const result = handleProvidersWizardKey(
      "",
      emptyKey({ return: true }),
      wizard,
    );
    expect(result).toMatchObject({ handled: true, submit: true });
    if ("wizard" in result) {
      expect(result.wizard.selectedEmbeddingChoiceId).toBe(
        LOCAL_EMBEDDING_CHOICE_ID,
      );
    }
  });

  it("falls through to the openai-compatible flow on the last kind slot", () => {
    let wizard = createProvidersWizardState("add");
    // Manual entry is the last row, after the preset rows.
    wizard = next(wizard, "", emptyKey({ upArrow: true }));
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.kind).toBe("openai-compatible");
    // The endpoint comes before the key: the key screen consults the
    // base URL (a loopback server is keyless), so it must exist first.
    expect(wizard.phase).toBe("base_url");
  });

  describe("openai-compatible chat model step", () => {
    // The cache is keyed by base url + api key, so the priming fetch below has
    // to use the key the wizard resolves — pin it instead of reading the env.
    const ENV_KEY = "env-key";
    beforeEach(() => {
      vi.stubEnv("OPENAI_COMPAT_API_KEY", ENV_KEY);
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    async function wizardAtChatModelStep(
      baseUrl: string,
    ): Promise<ProvidersWizardState> {
      let wizard = createProvidersWizardState("add", {
        kind: "openai-compatible",
      });
      wizard = { ...wizard, phase: "base_url" };
      for (const ch of baseUrl) wizard = next(wizard, ch, emptyKey());
      // URL first, then the key screen — satisfied here by the env key.
      wizard = next(wizard, "", emptyKey({ return: true }));
      return next(wizard, "", emptyKey({ return: true }));
    }

    it("picks a discovered model with arrows + Enter", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          json: async () => ({ data: [{ id: "a-model" }, { id: "b-model" }] }),
        })),
      );
      await fetchOpenAiCompatModels("https://picks.example", ENV_KEY);

      let wizard = await wizardAtChatModelStep("https://picks.example");
      expect(wizard.phase).toBe("chat_model_line");

      wizard = next(wizard, "", emptyKey({ downArrow: true }));
      // Choosing a discovered model is the final step: it records the id
      // and submits, no embedding screen after it.
      const result = handleProvidersWizardKey(
        "",
        emptyKey({ return: true }),
        wizard,
      );
      expect(result).toMatchObject({ handled: true, submit: true });
      if ("wizard" in result) {
        expect(result.wizard.chatModelLine).toBe("b-model");
      }
    });

    it("lets typing override the discovered list", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          json: async () => ({ data: [{ id: "a-model" }] }),
        })),
      );
      await fetchOpenAiCompatModels("https://typed.example", ENV_KEY);

      let wizard = await wizardAtChatModelStep("https://typed.example");
      for (const ch of "my-own") wizard = next(wizard, ch, emptyKey());
      // A typed id is the final step now: Enter saves from the chat model
      // line, the embedding screen is gone from the flow.
      const result = handleProvidersWizardKey(
        "",
        emptyKey({ return: true }),
        wizard,
      );
      expect(result).toMatchObject({ handled: true, submit: true });
      if ("wizard" in result) {
        expect(result.wizard.chatModelLine).toBe("my-own");
      }
    });

    it("pages and jumps through a long discovered list", async () => {
      const ids = Array.from({ length: 30 }, (_, i) => ({
        id: `model-${String(i + 1).padStart(2, "0")}`,
      }));
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({ ok: true, json: async () => ({ data: ids }) })),
      );
      await fetchOpenAiCompatModels("https://paging.example", ENV_KEY);

      let wizard = await wizardAtChatModelStep("https://paging.example");
      wizard = next(wizard, "", emptyKey({ pageDown: true }));
      expect(wizard.cursor).toBe(PICK_WINDOW);
      wizard = next(wizard, "", emptyKey({ end: true }));
      expect(wizard.cursor).toBe(29);
      // PgDn at the tail clamps instead of wrapping.
      wizard = next(wizard, "", emptyKey({ pageDown: true }));
      expect(wizard.cursor).toBe(29);
      wizard = next(wizard, "", emptyKey({ pageUp: true }));
      expect(wizard.cursor).toBe(29 - PICK_WINDOW);
      wizard = next(wizard, "", emptyKey({ home: true }));
      expect(wizard.cursor).toBe(0);
      // "j" stays a printable character here, not vim navigation: this
      // list coexists with the type-an-id-by-hand editor.
      wizard = next(wizard, "j", emptyKey());
      expect(wizard.cursor).toBe(0);
      expect(wizard.chatModelLine).toBe("j");
    });

    it("hides speech, transcription and guard models from the discovered list", async () => {
      // Groq's raw `/v1/models`: chat models next to TTS, STT and a
      // prompt classifier that fail on the first chat message.
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          json: async () => ({
            data: [
              { id: "canopylabs/orpheus-v1-english" },
              { id: "playai-tts" },
              { id: "whisper-large-v3" },
              { id: "distil-whisper-large-v3-en" },
              { id: "meta-llama/llama-prompt-guard-2-22m" },
              { id: "openai/gpt-oss-120b" },
              { id: "llama-3.3-70b-versatile" },
            ],
          }),
        })),
      );
      await fetchOpenAiCompatModels("https://nonchat.example", ENV_KEY);

      const wizard = await wizardAtChatModelStep("https://nonchat.example");
      expect(listCompatChatModelPicks(wizard)).toEqual([
        "llama-3.3-70b-versatile",
        "openai/gpt-oss-120b",
      ]);
    });

    it("still saves a non-chat id the operator types by hand", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          json: async () => ({
            data: [{ id: "whisper-large-v3" }, { id: "llama-3.3-70b" }],
          }),
        })),
      );
      await fetchOpenAiCompatModels("https://typed-nonchat.example", ENV_KEY);

      let wizard = await wizardAtChatModelStep(
        "https://typed-nonchat.example",
      );
      for (const ch of "whisper-large-v3")
        wizard = next(wizard, ch, emptyKey());
      const result = handleProvidersWizardKey(
        "",
        emptyKey({ return: true }),
        wizard,
      );
      expect(result).toMatchObject({ handled: true, submit: true });
      if ("wizard" in result) {
        expect(result.wizard.chatModelLine).toBe("whisper-large-v3");
      }
    });
  });

  describe("cloud pick list navigation against a live catalog", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function stubOpenRouterCatalog(count: number): void {
      // Identical scores keep the payload order (stable sort), so
      // cursor index N is exactly `vendor/model-NNN`.
      const data = Array.from({ length: count }, (_, i) => ({
        id: `vendor/model-${String(i).padStart(3, "0")}`,
        name: `Model ${i}`,
        context_length: 128_000,
        pricing: { prompt: "0.000001", completion: "0.000002" },
        supported_parameters: ["tools"],
      }));
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({ ok: true, json: async () => ({ data }) })),
      );
    }

    /**
     * The live catalog cache lives at module scope in the fetcher; a fresh
     * module graph per test keeps one test's refresh from leaking into the
     * rest of this file (same pattern as the fetcher's own tests).
     */
    async function freshOpenRouterPickPhase(count: number) {
      vi.resetModules();
      const catalog =
        await import("../../llm/provider/openrouter/fetch-openrouter-chat-catalog.js");
      const bindings = await import("./providers-wizard-key-bindings.js");
      stubOpenRouterCatalog(count);
      await catalog.refreshOpenRouterChatCatalogFromApi();
      const wizard: ProvidersWizardState = {
        ...createProvidersWizardState("add", { kind: "openrouter" }),
        phase: "pick_chat_model",
      };
      const step = (
        w: ProvidersWizardState,
        input: string,
        key: Key,
      ): ProvidersWizardState => {
        const result = bindings.handleProvidersWizardKey(input, key, w);
        if (!result.handled || !("wizard" in result)) {
          throw new Error("wizard key was not handled");
        }
        return result.wizard;
      };
      return { catalog, wizard, step };
    }

    it("jumps by one viewport with PgUp/PgDn and hits the edges with Home/End", async () => {
      const { wizard, step } = await freshOpenRouterPickPhase(30);

      let w = step(wizard, "", emptyKey({ pageDown: true }));
      expect(w.cursor).toBe(PICK_WINDOW);
      w = step(w, "", emptyKey({ pageDown: true }));
      expect(w.cursor).toBe(2 * PICK_WINDOW);
      // The jump clamps at the tail instead of wrapping.
      w = step(w, "", emptyKey({ pageDown: true }));
      expect(w.cursor).toBe(29);
      w = step(w, "", emptyKey({ pageUp: true }));
      expect(w.cursor).toBe(29 - PICK_WINDOW);
      w = step(w, "", emptyKey({ home: true }));
      expect(w.cursor).toBe(0);
      w = step(w, "", emptyKey({ pageUp: true }));
      expect(w.cursor).toBe(0);
      w = step(w, "", emptyKey({ end: true }));
      expect(w.cursor).toBe(29);
    });

    it("selects the highlighted row when the catalog shrank under the cursor", async () => {
      const { catalog, wizard, step } = await freshOpenRouterPickPhase(30);
      const deep = { ...wizard, cursor: 25 };

      // A background TTL refresh replaces the module-level cache while the
      // wizard is open; the list now has 10 rows and the cursor is stale.
      stubOpenRouterCatalog(10);
      await catalog.refreshOpenRouterChatCatalogFromApi();

      // The render layer highlights the clamped row, the last one. Enter
      // must select exactly that row, not silently fall back to the first.
      const submitted = step(deep, "", emptyKey({ return: true }));
      expect(submitted.selectedChatModelId).toBe("vendor/model-009");
      expect(submitted.phase).toBe("pick_embedding");
    });

    it("clamps a stale cursor before arrow movement after the catalog shrank", async () => {
      const { catalog, wizard, step } = await freshOpenRouterPickPhase(30);
      const deep = { ...wizard, cursor: 25 };

      stubOpenRouterCatalog(10);
      await catalog.refreshOpenRouterChatCatalogFromApi();

      // Highlight sits on the clamped last row (9); j wraps to the top
      // instead of computing from the stale 25.
      const moved = step(deep, "j", emptyKey());
      expect(moved.cursor).toBe(0);
    });
  });

  it("walks the OpenRouter onboarding flow through model and embedding picks", () => {
    let wizard = createProvidersWizardState("add");

    wizard = { ...wizard, cursor: KIND_ROW_ORDER.indexOf("openrouter") };
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.kind).toBe("openrouter");
    expect(wizard.phase).toBe("api_key");

    for (const ch of "sk") {
      wizard = next(wizard, ch, emptyKey());
    }
    expect(wizard.apiKeyBuffer).toBe("sk");

    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("pick_chat_model");

    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("pick_embedding");
    expect(wizard.selectedChatModelId).toBeTruthy();

    const result = handleProvidersWizardKey(
      "",
      emptyKey({ return: true }),
      wizard,
    );
    expect(result).toMatchObject({ handled: true, submit: true });
    if ("wizard" in result) {
      expect(result.wizard.selectedEmbeddingChoiceId).toBe(
        LOCAL_EMBEDDING_CHOICE_ID,
      );
    }
  });

  it("picks a known service straight from the provider list", () => {
    let wizard = createProvidersWizardState("add");

    // Presets follow the two catalog kinds, alphabetically by label,
    // so the row index is computed instead of hardcoded.
    const nousIdx = presetRowIndex("nous");
    for (let i = 0; i < nousIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.kind).toBe("openai-compatible");
    expect(wizard.presetId).toBe("nous");
    expect(wizard.baseUrlLine).toBe("https://inference-api.nousresearch.com");
    // Nous lists models without credentials, so both the URL and the key
    // screens are skipped: the operator lands on the model choice.
    expect(wizard.phase).toBe("chat_model_line");
  });

  it("reaches a later preset by moving down the same list", () => {
    let wizard = createProvidersWizardState("add");
    const deepseekIdx = presetRowIndex("deepseek");
    for (let i = 0; i < deepseekIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.presetId).toBe("deepseek");
    expect(wizard.baseUrlLine).toBe("https://api.deepseek.com");
  });

  it("takes a keyed preset through the key screen to the model list", () => {
    let wizard = createProvidersWizardState("add");
    // Groq is a keyed preset; two leading kind rows precede the presets.
    const groqIdx = presetRowIndex("groq");
    for (let i = 0; i < groqIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.presetId).toBe("groq");
    expect(wizard.phase).toBe("api_key");
    // After the key, a preset skips the URL screen and lands on the model
    // choice: service, key, models, three screens, no URL to type.
    for (const ch of "gsk") wizard = next(wizard, ch, emptyKey());
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("chat_model_line");
  });

  it("skips the key screen for a local server", () => {
    let wizard = createProvidersWizardState("add");
    const lmIdx = presetRowIndex("lmstudio");
    for (let i = 0; i < lmIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.presetId).toBe("lmstudio");
    // A local server has no key at all, so the wizard goes straight to the
    // model choice.
    expect(wizard.phase).toBe("chat_model_line");
  });

  it("saves local Ollama in two screens, with its own localhost URL", () => {
    // Local Ollama is the second local preset, and its host:port differs
    // from LM Studio's. Picking it must fill in 11434 and skip both the
    // URL and the key screens: `ollama serve` has no key at all.
    let wizard = createProvidersWizardState("add");
    const ollamaIdx = presetRowIndex("ollama");
    for (let i = 0; i < ollamaIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.kind).toBe("openai-compatible");
    expect(wizard.presetId).toBe("ollama");
    // Stored without `/v1`: call sites append it, so a suffix here would
    // send requests to `/v1/v1/models`, which Ollama answers with a 404.
    expect(wizard.baseUrlLine).toBe("http://localhost:11434");
    expect(wizard.phase).toBe("chat_model_line");

    // Model ids are Ollama tags, typed as the server reports them.
    for (const ch of "llama3.2:latest") wizard = next(wizard, ch, emptyKey());
    const result = handleProvidersWizardKey(
      "",
      emptyKey({ return: true }),
      wizard,
    );
    expect(result).toMatchObject({ handled: true, submit: true });
    if ("wizard" in result) {
      expect(result.wizard.chatModelLine).toBe("llama3.2:latest");
    }
  });

  it("keeps local Ollama and Ollama Cloud on separate rows", () => {
    // The two share an id prefix and a vendor name; picking the local row
    // must not land on the hosted service (or vice versa).
    const localIdx = presetRowIndex("ollama");
    const cloudIdx = presetRowIndex("ollama-cloud");
    expect(localIdx).not.toBe(cloudIdx);

    for (const [idx, expected] of [
      [localIdx, "ollama"],
      [cloudIdx, "ollama-cloud"],
    ] as const) {
      let wizard = createProvidersWizardState("add");
      for (let i = 0; i < idx; i += 1) {
        wizard = next(wizard, "", emptyKey({ downArrow: true }));
      }
      wizard = next(wizard, "", emptyKey({ return: true }));
      expect(wizard.presetId).toBe(expected);
    }
  });

  it("recovers the local Ollama preset when reconfiguring its entry", () => {
    // `ollama` is a prefix of `ollama-cloud`, so the lookup must not
    // confuse a hosted entry for the local one.
    const local = createProvidersWizardState("configure", {
      providerId: "ollama",
      kind: "openai-compatible",
      baseUrl: "http://localhost:11434",
    });
    expect(local.presetId).toBe("ollama");

    const cloud = createProvidersWizardState("configure", {
      providerId: "ollama-cloud",
      kind: "openai-compatible",
      baseUrl: "https://ollama.com",
    });
    expect(cloud.presetId).toBe("ollama-cloud");
  });

  it("opens a per-account preset (Azure) on the URL screen with its template", () => {
    // ATO-468: the Azure resource name is the operator's, so the row
    // cannot know the endpoint. It prefills the template instead.
    let wizard = createProvidersWizardState("add");
    const azureIdx = presetRowIndex("azure-openai");
    for (let i = 0; i < azureIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.presetId).toBe("azure-openai");
    expect(wizard.phase).toBe("base_url");
    expect(wizard.baseUrlLine).toBe("https://your-resource.openai.azure.com/openai");

    // Enter on the untouched template is refused on this screen.
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("base_url");
    expect(wizard.error).toMatch(/your-resource/);

    // A real resource walks on: URL -> key -> model line.
    wizard = {
      ...wizard,
      error: null,
      baseUrlLine: "https://my-team.openai.azure.com/openai",
    };
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("api_key");
    for (const ch of "az") wizard = next(wizard, ch, emptyKey());
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("chat_model_line");
    expect(wizard.baseUrlLine).toBe("https://my-team.openai.azure.com/openai");
  });

  it("lets Bedrock's default Region through, editable on the URL screen", () => {
    // us-east-1 is a real Region, so the prefilled URL is valid as is.
    let wizard = createProvidersWizardState("add");
    const bedrockIdx = presetRowIndex("bedrock");
    for (let i = 0; i < bedrockIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.presetId).toBe("bedrock");
    expect(wizard.phase).toBe("base_url");
    expect(wizard.baseUrlLine).toBe("https://bedrock-mantle.us-east-1.api.aws");
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.error).toBeNull();
    expect(wizard.phase).toBe("api_key");
  });

  it("asks Foundry Local for its URL, then skips the key screen", () => {
    // ATO-626: a keyless local server on a port of its own choosing walks
    // URL -> model, never the key screen.
    let wizard = createProvidersWizardState("add");
    const foundryIdx = presetRowIndex("foundry-local");
    for (let i = 0; i < foundryIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.presetId).toBe("foundry-local");
    expect(wizard.phase).toBe("base_url");
    wizard = { ...wizard, baseUrlLine: "http://localhost:61234" };
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("chat_model_line");
    expect(wizard.baseUrlLine).toBe("http://localhost:61234");
  });

  it("takes Lemonade straight to the model choice, like the other local servers", () => {
    let wizard = createProvidersWizardState("add");
    const lemonadeIdx = presetRowIndex("lemonade");
    for (let i = 0; i < lemonadeIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.presetId).toBe("lemonade");
    expect(wizard.baseUrlLine).toBe("http://localhost:13305");
    expect(wizard.phase).toBe("chat_model_line");
  });

  it("a fixed-endpoint preset never shows the URL screen", () => {
    // Groq (keyed): service -> key -> models, base_url is never reached.
    let wizard = createProvidersWizardState("add");
    const groqIdx = presetRowIndex("groq");
    for (let i = 0; i < groqIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    for (const ch of "gsk") wizard = next(wizard, ch, emptyKey());
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).not.toBe("base_url");
  });

  it("walks the manual row URL-first, then the key, then the model line", () => {
    let wizard = createProvidersWizardState("add");
    // Manual entry is the last row.
    wizard = next(wizard, "", emptyKey({ upArrow: true }));
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.kind).toBe("openai-compatible");
    expect(wizard.presetId).toBeNull();
    expect(wizard.phase).toBe("base_url");
    // An empty URL line falls back to the default (remote) base, so the
    // key screen that follows still demands a key.
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("api_key");
    for (const ch of "ck") wizard = next(wizard, ch, emptyKey());
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("chat_model_line");
  });

  it("configure still reaches the URL screen after the key", () => {
    // Reconfiguring opens on the key screen; the URL step must follow it,
    // or a mistyped port could never be corrected without re-adding.
    let wizard = createProvidersWizardState("configure", {
      providerId: "my-llama",
      kind: "openai-compatible",
      baseUrl: "http://127.0.0.1:9931",
    });
    expect(wizard.phase).toBe("api_key");
    // Loopback endpoint: the empty key screen passes.
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("base_url");
    expect(wizard.baseUrlLine).toBe("http://127.0.0.1:9931");
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("chat_model_line");
  });

  it("lets a loopback custom URL through the key screen with no key", () => {
    // The user report behind #187: a raw llama-server on the operator's
    // machine has no key, and the wizard used to refuse the empty screen.
    let wizard = createProvidersWizardState("add");
    wizard = next(wizard, "", emptyKey({ upArrow: true }));
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("base_url");
    for (const ch of "localhost:9931") wizard = next(wizard, ch, emptyKey());
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("api_key");
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("chat_model_line");
    expect(wizard.error).toBeNull();
  });

  it("adds http:// to another computer's address typed without one (ATO-1066)", () => {
    let wizard = createProvidersWizardState("add");
    wizard = next(wizard, "", emptyKey({ upArrow: true }));
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("base_url");
    for (const ch of "192.168.1.20:8080") wizard = next(wizard, ch, emptyKey());
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.baseUrlLine).toBe("http://192.168.1.20:8080");
    expect(wizard.phase).toBe("api_key");
    // Keyless home server: the empty key screen passes.
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("chat_model_line");
    expect(wizard.error).toBeNull();
  });

  describe("empty API key", () => {
    // The gate reads the environment, so a key left over from the host
    // shell would silently satisfy the screen under test.
    const ENV_KEYS = [
      "OPENROUTER_API_KEY",
      "AIMLAPI_API_KEY",
      "GEMINI_API_KEY",
      "OPENAI_COMPAT_API_KEY",
      "OPENAI_API_KEY",
      "ATOMIC_AGENT_OPENAI_API_KEY",
    ] as const;
    const saved = new Map<string, string | undefined>();
    beforeEach(() => {
      for (const key of ENV_KEYS) {
        saved.set(key, process.env[key]);
        delete process.env[key];
      }
    });
    afterEach(() => {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      saved.clear();
    });

    it("keeps Enter on the key screen when nothing was typed", () => {
      let wizard = createProvidersWizardState("add");
      // The CLI rows sit at the head of the list now; aim at OpenRouter
      // by name rather than assuming it is row 0.
      wizard = { ...wizard, cursor: KIND_ROW_ORDER.indexOf("openrouter") };
      wizard = next(wizard, "", emptyKey({ return: true }));
      expect(wizard).toMatchObject({ kind: "openrouter", phase: "api_key" });

      wizard = next(wizard, "", emptyKey({ return: true }));
      expect(wizard.phase).toBe("api_key");
      expect(wizard.error).toContain("API key required");
      expect(wizard.error).toContain("OPENROUTER_API_KEY");
    });

    it("refuses a whitespace-only key", () => {
      let wizard = createProvidersWizardState("add", { kind: "aimlapi" });
      wizard = { ...wizard, phase: "api_key" };
      for (const ch of "   ") wizard = next(wizard, ch, emptyKey());
      wizard = next(wizard, "", emptyKey({ return: true }));
      expect(wizard.phase).toBe("api_key");
      expect(wizard.error).toContain("API key required");
    });

    it("clears the message on the next keystroke", () => {
      let wizard = createProvidersWizardState("add", { kind: "openrouter" });
      wizard = { ...wizard, phase: "api_key" };
      wizard = next(wizard, "", emptyKey({ return: true }));
      expect(wizard.error).not.toBeNull();

      wizard = next(wizard, "s", emptyKey());
      expect(wizard.error).toBeNull();
      wizard = next(wizard, "", emptyKey({ return: true }));
      expect(wizard.phase).toBe("pick_chat_model");
    });

    it("lets a keyless local preset through with no key at all", () => {
      // LM Studio has no key to type; the wizard skips the screen
      // entirely and the gate must not reintroduce it.
      let wizard = createProvidersWizardState("add");
      wizard = { ...wizard, cursor: presetRowIndex("lmstudio") };
      wizard = next(wizard, "", emptyKey({ return: true }));
      expect(wizard).toMatchObject({
        presetId: "lmstudio",
        phase: "chat_model_line",
      });
    });

    it("accepts an empty screen when the service's key is already in .env", () => {
      process.env.OPENROUTER_API_KEY = "sk-or-env";
      let wizard = createProvidersWizardState("add", { kind: "openrouter" });
      wizard = { ...wizard, phase: "api_key" };
      wizard = next(wizard, "", emptyKey({ return: true }));
      expect(wizard.phase).toBe("pick_chat_model");
    });
  });

  describe("reconfiguring a saved provider", () => {
    // Every other test here starts from `createProvidersWizardState("add", …)`,
    // which is how a gate stricter than the save path reached review: a
    // configure run opens on the key screen with an empty buffer, and the
    // key it should find is in `config.json`, not `.env`.
    let stateDir: string;
    let previousStateDir: string | undefined;

    beforeEach(() => {
      previousStateDir = process.env.ATOMIC_AGENT_STATE_DIR;
      stateDir = mkdtempSync(join(tmpdir(), "wizard-configure-"));
      process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
      delete process.env.OPENROUTER_API_KEY;
      resetConfigCache();
    });

    afterEach(() => {
      rmSync(stateDir, { recursive: true, force: true });
      if (previousStateDir === undefined) {
        delete process.env.ATOMIC_AGENT_STATE_DIR;
      } else {
        process.env.ATOMIC_AGENT_STATE_DIR = previousStateDir;
      }
      delete process.env.OPENROUTER_API_KEY;
      resetConfigCache();
    });

    it("Enter leaves the key screen when the key is already saved", () => {
      upsertLlmProvider({
        id: "openrouter",
        kind: "openrouter",
        apiKey: "sk-or-stored",
      });
      const wizard = createProvidersWizardState("configure", {
        providerId: "openrouter",
        kind: "openrouter",
      });
      expect(wizard.phase).toBe("api_key");
      const next1 = next(wizard, "", emptyKey({ return: true }));
      expect(next1.phase).toBe("pick_chat_model");
      expect(next1.error).toBeNull();
    });

    it("Enter still refuses when the entry has no key anywhere", () => {
      upsertLlmProvider({ id: "openrouter", kind: "openrouter" });
      const wizard = createProvidersWizardState("configure", {
        providerId: "openrouter",
        kind: "openrouter",
      });
      const next1 = next(wizard, "", emptyKey({ return: true }));
      expect(next1.phase).toBe("api_key");
      expect(next1.error).toContain("API key required");
    });

    it("Esc on the key screen closes the wizard", () => {
      // The key screen is where a configure run opens, so there is no
      // screen behind it. Stepping "back" built a provider list this run
      // never showed and dropped the entry's kind and base URL with it.
      upsertLlmProvider({
        id: "my-vllm",
        kind: "openai-compatible",
        baseUrl: "http://192.168.1.50:8000/v1",
      });
      const wizard = createProvidersWizardState("configure", {
        providerId: "my-vllm",
        kind: "openai-compatible",
        baseUrl: "http://192.168.1.50:8000/v1",
      });
      const result = handleProvidersWizardKey(
        "",
        emptyKey({ escape: true }),
        wizard,
      );
      expect("closed" in result && result.closed).toBe(true);
    });

    it("Esc past the key screen still steps back one screen", () => {
      const wizard = {
        ...createProvidersWizardState("configure", {
          providerId: "openrouter",
          kind: "openrouter",
        }),
        phase: "pick_chat_model" as const,
      };
      const result = handleProvidersWizardKey(
        "",
        emptyKey({ escape: true }),
        wizard,
      );
      expect("closed" in result && result.closed).toBeFalsy();
      expect("wizard" in result && result.wizard.phase).toBe("pick_kind");
    });
  });

  it("Esc from a preset returns to the provider list, not out of the wizard", () => {
    let wizard = createProvidersWizardState("add");
    // Nous is keyless, so the wizard lands straight on chat_model_line.
    const nousIdx = presetRowIndex("nous");
    for (let i = 0; i < nousIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.phase).toBe("chat_model_line");

    const result = handleProvidersWizardKey(
      "",
      emptyKey({ escape: true }),
      wizard,
    );
    expect(result.handled).toBe(true);
    expect("closed" in result && result.closed).toBeFalsy();
    expect("wizard" in result && result.wizard.phase).toBe("pick_kind");
    // The cursor lands back on the row we came from.
    expect("wizard" in result && result.wizard.cursor).toBe(nousIdx);
  });

  it("Esc on the provider list closes the wizard", () => {
    const wizard = createProvidersWizardState("add");
    const result = handleProvidersWizardKey(
      "",
      emptyKey({ escape: true }),
      wizard,
    );
    expect("closed" in result && result.closed).toBe(true);
  });

  it("stepping back clears the previous pick so a new one starts clean", () => {
    let wizard = createProvidersWizardState("add");
    wizard = { ...wizard, cursor: presetRowIndex("cerebras") };
    wizard = next(wizard, "", emptyKey({ return: true }));
    wizard = next(wizard, "", emptyKey({ escape: true }));
    expect(wizard.presetId).toBeNull();
    expect(wizard.baseUrlLine).toBe("");
  });

  it("saves a keyless preset in exactly two screens: service then models", () => {
    // The end-to-end main path: Nous from the provider list to a
    // submittable wizard without a URL screen and without a key screen.
    let wizard = createProvidersWizardState("add");
    const nousIdx = presetRowIndex("nous");
    for (let i = 0; i < nousIdx; i += 1) {
      wizard = next(wizard, "", emptyKey({ downArrow: true }));
    }
    // Screen one: pick the service.
    wizard = next(wizard, "", emptyKey({ return: true }));
    expect(wizard.presetId).toBe("nous");
    expect(wizard.phase).toBe("chat_model_line");
    // Screen two: type a model id and save. No URL, no key, no embedding.
    for (const ch of "hermes-4-405b") wizard = next(wizard, ch, emptyKey());
    const result = handleProvidersWizardKey(
      "",
      emptyKey({ return: true }),
      wizard,
    );
    expect(result).toMatchObject({ handled: true, submit: true });
    if ("wizard" in result) {
      expect(result.wizard.chatModelLine).toBe("hermes-4-405b");
    }
  });
});

function next(
  wizard: ProvidersWizardState,
  input: string,
  key: Key,
): ProvidersWizardState {
  const result = handleProvidersWizardKey(input, key, wizard);
  if (!result.handled || !("wizard" in result)) {
    throw new Error("wizard key was not handled");
  }
  return result.wizard;
}

describe("cloud pick list price facet (p)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Two free rows and two paid ones, identical scores so the payload
   * order survives ranking (same trick as the navigation suite above).
   * Fresh module graph per test: the live catalog cache is module-scoped
   * and one test's refresh must not leak into the rest of this file.
   */
  async function freshMixedPickPhase() {
    vi.resetModules();
    const catalog =
      await import("../../llm/provider/openrouter/fetch-openrouter-chat-catalog.js");
    const bindings = await import("./providers-wizard-key-bindings.js");
    const phases = await import("./providers-wizard-phases.js");
    const data = [
      { id: "vendor/free-000", price: "0" },
      { id: "vendor/paid-001", price: "0.000001" },
      { id: "vendor/free-002", price: "0" },
      { id: "vendor/paid-003", price: "0.000001" },
    ].map((row, i) => ({
      id: row.id,
      name: `Model ${i}`,
      context_length: 128_000,
      pricing: { prompt: row.price, completion: row.price },
      supported_parameters: ["tools"],
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ data }) })),
    );
    await catalog.refreshOpenRouterChatCatalogFromApi();
    const wizard: ProvidersWizardState = {
      ...createProvidersWizardState("add", { kind: "openrouter" }),
      phase: "pick_chat_model",
    };
    const step = (
      w: ProvidersWizardState,
      input: string,
      key: Key,
    ): ProvidersWizardState => {
      const result = bindings.handleProvidersWizardKey(input, key, w);
      if (!result.handled || !("wizard" in result)) {
        throw new Error("wizard key was not handled");
      }
      return result.wizard;
    };
    const visibleIds = (w: ProvidersWizardState): readonly string[] =>
      phases.visibleRowsForPhase(w).map((row) => row.id);
    return { bindings, wizard, step, visibleIds };
  }

  it("p narrows the list to the catalog-proven free rows", async () => {
    const { wizard, step, visibleIds } = await freshMixedPickPhase();
    expect(visibleIds(wizard)).toHaveLength(4);

    const filtered = step(wizard, "p", emptyKey());
    expect(filtered.pricingFilter).toBe("free");
    expect(visibleIds(filtered)).toEqual([
      "vendor/free-000",
      "vendor/free-002",
    ]);
  });

  it("cycles free → paid → all and back to the full list", async () => {
    const { wizard, step, visibleIds } = await freshMixedPickPhase();

    const paidView = step(step(wizard, "p", emptyKey()), "p", emptyKey());
    expect(paidView.pricingFilter).toBe("paid");
    expect(visibleIds(paidView)).toEqual([
      "vendor/paid-001",
      "vendor/paid-003",
    ]);

    const allView = step(paidView, "p", emptyKey());
    expect(allView.pricingFilter).toBe("all");
    expect(visibleIds(allView)).toHaveLength(4);
  });

  it("snaps the cursor to the top when the facet flips", async () => {
    const { wizard, step } = await freshMixedPickPhase();
    const deep = { ...wizard, cursor: 3 };
    expect(step(deep, "p", emptyKey()).cursor).toBe(0);
  });

  it("Enter selects from the narrowed list, and the facet does not leak into the embedding screen", async () => {
    const { wizard, step } = await freshMixedPickPhase();
    const filtered = step(wizard, "p", emptyKey());
    const moved = step(filtered, "", emptyKey({ downArrow: true }));

    const submitted = step(moved, "", emptyKey({ return: true }));
    // Row 1 of the free view is the second free model, not vendor/paid-001.
    expect(submitted.selectedChatModelId).toBe("vendor/free-002");
    expect(submitted.phase).toBe("pick_embedding");
    expect(submitted.pricingFilter).toBe("all");
  });

  it("with the search box open, p is query text, not the facet key", async () => {
    const { wizard, step } = await freshMixedPickPhase();
    const searching = step(wizard, "/", emptyKey());

    const typed = step(searching, "p", emptyKey());
    expect(typed.search).toBe("p");
    expect(typed.pricingFilter).toBe("all");
  });
});
