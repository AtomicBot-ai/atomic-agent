import { afterEach, describe, expect, it, vi } from "vitest";

import { parseLlmProviderEntry } from "../../config/llm-config.js";
import { fetchOpenAiCompatModels } from "../../llm/provider/openai/fetch-openai-compat-models.js";
import { getProviderFactory } from "../../llm/provider/registry/provider-types.js";
import { registerBuiltInProviderKinds } from "../../llm/provider/registry/register-built-in-providers.js";
import {
  cloudPresetForUrl,
  findProviderPreset,
  presetForEntryId,
  PROVIDER_PRESETS,
  suggestPresetEntryId,
  vertexOpenAiBaseUrl,
  vertexTokenCommand,
} from "./provider-presets.js";
import { openAiChatPathPrefix } from "../../llm/provider/openai/openai-chat-path.js";
import { resetCommandIssuedSecrets } from "../../llm/provider/openai/api-key-command.js";
import { providerKeyStatus } from "../../llm/provider/provider-key.js";
import { presetNeedsKeyScreen } from "./providers-wizard-phases.js";
import { buildProviderEntryFromWizard } from "./providers-wizard-build-entry.js";

describe("PROVIDER_PRESETS", () => {
  it("has unique ids", () => {
    const ids = PROVIDER_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("stores API roots without the /v1 suffix, like every compat base URL", () => {
    for (const preset of PROVIDER_PRESETS) {
      expect(() => new URL(preset.baseUrl)).not.toThrow();
      // Call sites append `/v1/...` themselves (openai-provider.ts), so
      // the repo stores compat base URLs without the version segment —
      // `OPENAI_COMPAT_DEFAULT_BASE_URL` is `https://api.openai.com`.
      // A stored `/v1` would only survive because normalization strips
      // it again; presets follow the convention instead of leaning on
      // that safety net.
      expect(preset.baseUrl).not.toMatch(/\/v1\/?$/);
      expect(preset.baseUrl).not.toMatch(/\/$/);
    }
  });

  it("is sorted alphabetically by label", () => {
    // Array order is what the wizard renders, so keep it readable:
    // plain code-unit comparison, no locale involved.
    const labels = PROVIDER_PRESETS.map((p) => p.label);
    const sorted = [...labels].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(labels).toEqual(sorted);
  });

  it("includes the service the request came from", () => {
    // A user asked for presets and named Nous specifically (#69).
    expect(findProviderPreset("nous")).toBeDefined();
  });

  it("offers Anthropic as a first-class preset", () => {
    // Claude was the one major vendor with no route into the agent at
    // all: no preset, and both aggregator catalogs filtered it out.
    // Anthropic's OpenAI-compatible endpoint needs no new provider kind.
    const preset = findProviderPreset("anthropic");
    expect(preset?.baseUrl).toBe("https://api.anthropic.com");
    expect(preset?.envVar).toBe("ANTHROPIC_API_KEY");
    expect(preset?.local).toBeUndefined();
  });

  it("declares the header contract for the one non-Bearer service", () => {
    // `api.anthropic.com` reads `Authorization: Bearer` as an OAuth
    // token — an `sk-ant-…` key sent that way is rejected with "Invalid
    // bearer token" on every path. Only `x-api-key` reaches the real key
    // check, and `anthropic-version` is mandatory on every request.
    expect(findProviderPreset("anthropic")?.apiKeyHeader).toBe("x-api-key");
    expect(findProviderPreset("anthropic")?.headers).toEqual({
      "anthropic-version": "2023-06-01",
    });
  });

  it("leaves every other preset on the OpenAI Bearer convention", () => {
    // The override is opt-in per service; a stray one would silently
    // break a vendor that only accepts Bearer.
    for (const preset of PROVIDER_PRESETS) {
      if (preset.id === "anthropic") continue;
      expect(preset.apiKeyHeader, preset.id).toBeUndefined();
      // OpenUncensored carries attribution headers only; auth stays Bearer.
      if (preset.id === "openuncensored") continue;
      expect(preset.headers, preset.id).toBeUndefined();
    }
  });

  it("names every hosted vendor preset after its own service", () => {
    // Each of these answers `<baseUrl>/v1/models` — 200 with a `data`
    // array, or a 401 that rejects the *key* rather than naming a header
    // we do not send — while the same host 404s a bogus sibling path.
    // See the admission bar in `provider-presets.ts`.
    const expected: Record<string, string> = {
      anthropic: "https://api.anthropic.com",
      dashscope: "https://dashscope-intl.aliyuncs.com/compatible-mode",
      hyperbolic: "https://api.hyperbolic.xyz",
      moonshot: "https://api.moonshot.ai",
      novita: "https://api.novita.ai/openai",
      perplexity: "https://api.perplexity.ai",
      sambanova: "https://api.sambanova.ai",
    };
    for (const [id, baseUrl] of Object.entries(expected)) {
      expect(findProviderPreset(id)?.baseUrl, id).toBe(baseUrl);
    }
  });

  it("offers W&B Inference on its documented root with its own key", () => {
    // CoreWeave Serverless Inference keeps the W&B hostname. Bearer key,
    // no mandatory header: the team/project header is optional.
    const preset = findProviderPreset("wandb");
    expect(preset?.baseUrl).toBe("https://api.inference.wandb.ai");
    expect(preset?.envVar).toBe("WANDB_API_KEY");
    expect(preset?.local).toBeUndefined();
    expect(preset?.listsModelsWithoutKey).toBeUndefined();
    expect(presetForEntryId("wandb-2")?.id).toBe("wandb");
  });

  it("offers Azure OpenAI and Amazon Bedrock as per-account endpoints on Bearer", () => {
    // ATO-468. Azure's v1 API needs no `api-version` and takes the key as
    // Bearer; Bedrock's Mantle endpoint takes a Bedrock API key as Bearer
    // and is the one that lists models. Both endpoints are the operator's
    // own (resource, Region), so the wizard asks for the URL.
    const azure = findProviderPreset("azure-openai");
    expect(azure?.baseUrl).toBe("https://your-resource.openai.azure.com/openai");
    expect(azure?.envVar).toBe("AZURE_OPENAI_API_KEY");
    expect(azure?.perAccountEndpoint?.placeholder).toBe("your-resource");
    const bedrock = findProviderPreset("bedrock");
    expect(bedrock?.baseUrl).toBe("https://bedrock-mantle.us-east-1.api.aws");
    expect(bedrock?.envVar).toBe("AWS_BEARER_TOKEN_BEDROCK");
    expect(bedrock?.perAccountEndpoint?.placeholder).toBeUndefined();
    for (const preset of [azure, bedrock]) {
      expect(preset?.apiKeyHeader).toBeUndefined();
      expect(preset?.local).toBeUndefined();
      // The template's own host must match its pattern, or a saved entry
      // that kept the default (Bedrock's us-east-1) would lose its class.
      expect(
        preset?.perAccountEndpoint?.hostPattern?.test(new URL(preset!.baseUrl).hostname),
      ).toBe(true);
    }
  });

  it("matches a saved per-account endpoint back to its cloud preset", () => {
    expect(cloudPresetForUrl("https://my-team.openai.azure.com/openai")?.id).toBe("azure-openai");
    expect(cloudPresetForUrl("https://my-team.services.ai.azure.com/openai")?.id).toBe("azure-openai");
    expect(cloudPresetForUrl("https://bedrock-mantle.ap-south-1.api.aws")?.id).toBe("bedrock");
    expect(cloudPresetForUrl("https://api.groq.com/openai/v1")?.id).toBe("groq");
    // Plain http, lookalikes, local servers and junk match nothing.
    expect(cloudPresetForUrl("http://my-team.openai.azure.com/openai")).toBeUndefined();
    expect(cloudPresetForUrl("https://openai.azure.com.evil.example")).toBeUndefined();
    expect(cloudPresetForUrl("http://localhost:11434")).toBeUndefined();
    expect(cloudPresetForUrl("not a url")).toBeUndefined();
  });

  it("offers Lemonade and Foundry Local as keyless local servers", () => {
    // ATO-626. Lemonade (AMD) listens on a fixed default port; Foundry
    // Local picks its port at start, so it asks for the URL and has no
    // cloud host pattern to match.
    const lemonade = findProviderPreset("lemonade");
    expect(lemonade?.local).toBe(true);
    expect(lemonade?.baseUrl).toBe("http://localhost:13305");
    expect(lemonade?.envVar).toBe("LEMONADE_API_KEY");
    expect(lemonade?.perAccountEndpoint).toBeUndefined();
    const foundry = findProviderPreset("foundry-local");
    expect(foundry?.local).toBe(true);
    expect(foundry?.baseUrl).toBe("http://localhost:5273");
    expect(foundry?.perAccountEndpoint?.hint).toMatch(/foundry server status/);
    expect(foundry?.perAccountEndpoint?.hostPattern).toBeUndefined();
    // Local presets never classify a URL as a cloud service.
    expect(cloudPresetForUrl("http://localhost:13305")).toBeUndefined();
    expect(cloudPresetForUrl("http://localhost:5273")).toBeUndefined();
  });

  it("offers OpenUncensored on its documented root with its own key", () => {
    // Bearer `ou-…` key, keyless model list, chat under `/v1`.
    const preset = findProviderPreset("openuncensored");
    expect(preset?.label).toBe("OpenUncensored");
    expect(preset?.baseUrl).toBe("https://api.openuncensored.com");
    expect(preset?.envVar).toBe("OPENUNCENSORED_API_KEY");
    expect(preset?.listsModelsWithoutKey).toBe(true);
    expect(preset?.local).toBeUndefined();
    expect(preset?.apiKeyHeader).toBeUndefined();
    expect(presetForEntryId("openuncensored-2")?.id).toBe("openuncensored");
    expect(cloudPresetForUrl("https://api.openuncensored.com/v1")?.id).toBe(
      "openuncensored",
    );
  });

  it("offers BF16 on its documented root with its own key", () => {
    // Bearer `sk-bf16-v1-…` key, keyless model list, chat under `/v1`.
    const preset = findProviderPreset("bf16");
    expect(preset?.label).toBe("BF16");
    expect(preset?.baseUrl).toBe("https://api.bf16.ai");
    expect(preset?.envVar).toBe("BF16_API_KEY");
    expect(preset?.listsModelsWithoutKey).toBe(true);
    expect(preset?.local).toBeUndefined();
    expect(preset?.apiKeyHeader).toBeUndefined();
    expect(preset?.headers).toBeUndefined();
    expect(presetForEntryId("bf16-2")?.id).toBe("bf16");
    expect(cloudPresetForUrl("https://api.bf16.ai/v1")?.id).toBe("bf16");
  });

  it("marks LM Studio as local", () => {
    expect(findProviderPreset("lmstudio")?.local).toBe(true);
  });

  it("offers local Ollama on its default port, marked local", () => {
    // `ollama serve` listens on 11434 and needs no credentials, so the
    // wizard can save the entry without a key screen. Verified against a
    // live server: GET /v1/models answers 200 with an OpenAI-shaped list.
    const preset = findProviderPreset("ollama");
    expect(preset?.local).toBe(true);
    expect(preset?.baseUrl).toBe("http://localhost:11434");
  });

  it("offers local Atomic Chat on its Local API Server, marked local", () => {
    // The desktop app binds 127.0.0.1:1337 under `/v1` and only checks a
    // key when one is set in its settings, so no key screen.
    const preset = findProviderPreset("atomic-chat");
    expect(preset?.label).toBe("Atomic Chat (local)");
    expect(preset?.local).toBe(true);
    expect(preset?.baseUrl).toBe("http://127.0.0.1:1337");
    expect(preset?.envVar).toBe("ATOMIC_CHAT_API_KEY");
  });

  it("keeps local Ollama separate from the hosted Ollama Cloud", () => {
    // Same vendor, different services: one is the operator's own machine
    // with no key, the other is a hosted endpoint keyed by its own var.
    const local = findProviderPreset("ollama");
    const cloud = findProviderPreset("ollama-cloud");
    expect(local?.baseUrl).not.toBe(cloud?.baseUrl);
    expect(local?.envVar).not.toBe(cloud?.envVar);
    expect(cloud?.local).toBeUndefined();
    // The `-\d+` suffix rule must not turn the hosted id into the local
    // preset: `ollama` is a prefix of `ollama-cloud`.
    expect(presetForEntryId("ollama-cloud")?.id).toBe("ollama-cloud");
    expect(presetForEntryId("ollama-2")?.id).toBe("ollama");
  });

  it("keeps the verified keyless-listing services marked", () => {
    // Presence checks, not an exact list: a new keyless preset must not
    // break this test, it only has to keep the verified ones flagged.
    const keyless = PROVIDER_PRESETS.filter((p) => p.listsModelsWithoutKey).map(
      (p) => p.id,
    );
    expect(keyless).toContain("nous");
    expect(keyless).toContain("ollama-cloud");
    expect(keyless).toContain("novita");
    expect(keyless).toContain("sambanova");
  });

  it("returns undefined for an unknown id", () => {
    expect(findProviderPreset("nope")).toBeUndefined();
  });
});

describe("preset env vars", () => {
  it("gives every preset its own variable", () => {
    const vars = PROVIDER_PRESETS.map((p) => p.envVar);
    expect(new Set(vars).size).toBe(vars.length);
  });

  it("never reuses the shared compat or catalog variables", () => {
    // Sharing OPENAI_COMPAT_API_KEY meant connecting a second service
    // silently overwrote the first one's key.
    for (const preset of PROVIDER_PRESETS) {
      expect(preset.envVar).not.toBe("OPENAI_COMPAT_API_KEY");
      expect(preset.envVar).not.toBe("OPENROUTER_API_KEY");
      expect(preset.envVar).not.toBe("AIMLAPI_API_KEY");
    }
  });

  it("names variables after the service", () => {
    expect(findProviderPreset("groq")?.envVar).toBe("GROQ_API_KEY");
    expect(findProviderPreset("together")?.envVar).toBe("TOGETHER_API_KEY");
  });
});

describe("suggestPresetEntryId", () => {
  const groq = findProviderPreset("groq")!;

  it("uses the preset id when it is free", () => {
    expect(suggestPresetEntryId(groq, [])).toBe("groq");
  });

  it("numbers a second entry for the same service", () => {
    expect(suggestPresetEntryId(groq, ["groq"])).toBe("groq-2");
    expect(suggestPresetEntryId(groq, ["groq", "groq-2"])).toBe("groq-3");
  });

  it("ignores unrelated ids", () => {
    expect(suggestPresetEntryId(groq, ["nous", "openrouter"])).toBe("groq");
  });
});

describe("presetForEntryId", () => {
  it("finds the preset for a plain entry id", () => {
    expect(presetForEntryId("groq")?.id).toBe("groq");
  });

  it("finds the preset behind a numbered suffix", () => {
    expect(presetForEntryId("groq-2")?.id).toBe("groq");
    expect(presetForEntryId("ollama-cloud-3")?.id).toBe("ollama-cloud");
  });

  it("returns undefined for hand-added entries", () => {
    expect(presetForEntryId("openai-compatible")).toBeUndefined();
    expect(presetForEntryId("my-vllm")).toBeUndefined();
  });
});

/**
 * The blocker this suite exists for. Asserting `baseUrl` and `envVar`
 * string equality — which is all this file used to do for Anthropic —
 * cannot see that the preset resolves to a kind whose only auth mode is
 * `Authorization: Bearer`, which `api.anthropic.com` never accepts for an
 * API key. These tests pin the bytes that actually leave the process, on
 * both request paths, after the entry has been through `config.json`.
 */
describe("Anthropic preset — outgoing request headers", () => {
  const KEY = "sk-ant-test-not-a-real-key";

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The saved entry, exactly as it looks after a wizard save + restart. */
  function entryAfterRestart() {
    const built = buildProviderEntryFromWizard({
      kind: "openai-compatible",
      presetId: "anthropic",
      chatModelId: "",
      embeddingChoiceId: "local",
      customChatModel: "claude-opus-4-5",
      baseUrl: findProviderPreset("anthropic")!.baseUrl,
    });
    // Round-trip through the serializer/parser pair that owns
    // `config.json`: a header contract the file cannot express would be
    // silently dropped here and the fix would last until restart.
    return parseLlmProviderEntry(
      JSON.parse(JSON.stringify(built.entry)) as unknown,
      "llm.providers[0]",
    );
  }

  it("survives the wizard save and the config.json round trip", () => {
    const entry = entryAfterRestart();
    expect(entry.apiKeyHeader).toBe("x-api-key");
    expect(entry.headers).toEqual({ "anthropic-version": "2023-06-01" });
    // The key itself must NOT be in the entry — it stays in the env var
    // so it never lands in a config file.
    expect(entry.apiKeyEnvVar).toBe("ANTHROPIC_API_KEY");
    expect(entry.apiKey).toBeUndefined();
  });

  it("sends x-api-key and anthropic-version on model discovery", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: [{ id: "claude-opus-4-5" }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const preset = findProviderPreset("anthropic")!;
    // Distinct host: the module-level cache is keyed by base URL, and a
    // sibling test in this run must not serve this one a cached list.
    await fetchOpenAiCompatModels(
      "https://anthropic-discovery.invalid",
      KEY,
      preset,
    );

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    expect(headers["x-api-key"]).toBe(KEY);
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers.authorization).toBeUndefined();
  });

  it("sends x-api-key and anthropic-version on every chat turn", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            model: "claude-opus-4-5",
            choices: [
              {
                message: { role: "assistant", content: "ok" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    // Stub before constructing: OpenAiProvider captures `fetch` in its
    // constructor when no fetchImpl is injected, which is what the
    // registry factory does in production.
    vi.stubGlobal("fetch", fetchMock);

    registerBuiltInProviderKinds();
    const factory = getProviderFactory("openai-compatible");
    expect(factory).toBeDefined();
    const provider = await factory!({
      entry: { ...entryAfterRestart(), apiKey: KEY },
      config: {} as never,
      logger: {} as never,
    });

    await provider.complete({ prompt: "hi" });

    const sent = new Headers(
      (fetchMock.mock.calls[0]?.[1] as RequestInit).headers as HeadersInit,
    );
    expect(sent.get("x-api-key")).toBe(KEY);
    expect(sent.get("anthropic-version")).toBe("2023-06-01");
    expect(sent.get("authorization")).toBeNull();
  });
});

describe("Google Vertex AI preset (ATO-468)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetCommandIssuedSecrets();
  });

  it("builds the OpenAI-compatible root from region and project", () => {
    expect(vertexOpenAiBaseUrl({ region: "europe-west4", project: "acme-prod" })).toBe(
      "https://europe-west4-aiplatform.googleapis.com/v1/projects/acme-prod/locations/europe-west4/endpoints/openapi",
    );
    // The global location has no regional host.
    expect(vertexOpenAiBaseUrl({ region: "global", project: "acme-prod" })).toBe(
      "https://aiplatform.googleapis.com/v1/projects/acme-prod/locations/global/endpoints/openapi",
    );
    // Stray spaces and casing from a paste do not reach the URL.
    expect(vertexOpenAiBaseUrl({ region: " US-Central1 ", project: " acme " })).toBe(
      "https://us-central1-aiplatform.googleapis.com/v1/projects/acme/locations/us-central1/endpoints/openapi",
    );
  });

  it("is a per-account template keyed by a gcloud token command, on Bearer", () => {
    const vertex = findProviderPreset("google-vertex");
    expect(vertex?.label).toBe("Google Vertex AI");
    expect(vertex?.baseUrl).toBe(
      vertexOpenAiBaseUrl({ region: "us-central1", project: "your-project" }),
    );
    expect(vertex?.perAccountEndpoint?.placeholder).toBe("your-project");
    expect(vertex?.apiKeyHeader).toBeUndefined();
    expect(vertex?.apiKeyCommand).toEqual(vertexTokenCommand());
    expect(
      vertex?.perAccountEndpoint?.hostPattern?.test(new URL(vertex!.baseUrl).hostname),
    ).toBe(true);
    // The key is printed, not pasted: no key screen.
    expect(presetNeedsKeyScreen("google-vertex")).toBe(false);
  });

  it("runs gcloud without a shell, except through cmd on Windows", () => {
    expect(vertexTokenCommand("darwin")).toEqual(["gcloud", "auth", "print-access-token"]);
    expect(vertexTokenCommand("linux")).toEqual(["gcloud", "auth", "print-access-token"]);
    expect(vertexTokenCommand("win32")).toEqual([
      "cmd.exe", "/d", "/c", "gcloud", "auth", "print-access-token",
    ]);
  });

  it("matches saved Vertex roots back to the cloud preset and sends chat to <root>/chat/completions", () => {
    const root = vertexOpenAiBaseUrl({ region: "asia-northeast1", project: "acme" });
    expect(cloudPresetForUrl(root)?.id).toBe("google-vertex");
    expect(cloudPresetForUrl(vertexOpenAiBaseUrl({ region: "global", project: "acme" }))?.id)
      .toBe("google-vertex");
    expect(cloudPresetForUrl("https://aiplatform.googleapis.com.evil.example/x")).toBeUndefined();
    expect(openAiChatPathPrefix(root)).toBe("");
    // Another Google API on the same host family keeps the convention.
    expect(openAiChatPathPrefix("https://us-central1-aiplatform.googleapis.com/v1/other")).toBe("/v1");
  });

  it("saves the command on the entry, survives config.json, and counts as a key", () => {
    const built = buildProviderEntryFromWizard({
      kind: "openai-compatible",
      presetId: "google-vertex",
      chatModelId: "",
      embeddingChoiceId: "local",
      customChatModel: "google/gemini-2.5-flash",
      baseUrl: vertexOpenAiBaseUrl({ region: "us-central1", project: "acme" }),
    });
    const entry = parseLlmProviderEntry(
      JSON.parse(JSON.stringify(built.entry)) as unknown,
      "llm.providers[0]",
    );
    expect(entry.apiKeyCommand).toEqual([...vertexTokenCommand()]);
    expect(entry.apiKey).toBeUndefined();
    expect(providerKeyStatus(entry).state).toBe("present");
  });

  it("refuses a malformed apiKeyCommand in config.json", () => {
    const base = { id: "v", kind: "openai-compatible", baseUrl: "https://x.example" };
    expect(() => parseLlmProviderEntry({ ...base, apiKeyCommand: "gcloud auth" }, "p")).toThrow(
      /apiKeyCommand/,
    );
    expect(() => parseLlmProviderEntry({ ...base, apiKeyCommand: [] }, "p")).toThrow(/apiKeyCommand/);
    expect(() => parseLlmProviderEntry({ ...base, apiKeyCommand: ["gcloud", ""] }, "p")).toThrow(
      /apiKeyCommand\[1\]/,
    );
  });

  it("sends the command output as Bearer on a chat turn through the registry", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            model: "google/gemini-2.5-flash",
            choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    registerBuiltInProviderKinds();
    const root = vertexOpenAiBaseUrl({ region: "us-central1", project: "acme" });
    const provider = await getProviderFactory("openai-compatible")!({
      entry: {
        id: "google-vertex-registry-test",
        kind: "openai-compatible",
        baseUrl: root,
        defaultChatModel: "google/gemini-2.5-flash",
        // Stands in for gcloud: prints a token, no shell involved.
        apiKeyCommand: [process.execPath, "-e", "process.stdout.write('ya29.registry-test')"],
      },
      config: {} as never,
      logger: {} as never,
    });

    await provider.complete({ prompt: "hi" });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${root}/chat/completions`);
    expect(new Headers(init.headers as ConstructorParameters<typeof Headers>[0]).get("authorization")).toBe(
      "Bearer ya29.registry-test",
    );
  });
});

describe("OpenUncensored preset — attribution headers", () => {
  const KEY = "ou-test-not-a-real-key";
  const ATTRIBUTION = {
    "X-Title": "Atomic Agent",
    "HTTP-Referer": "https://atomicagent.io",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function entryAfterRestart() {
    const built = buildProviderEntryFromWizard({
      kind: "openai-compatible",
      presetId: "openuncensored",
      chatModelId: "",
      embeddingChoiceId: "local",
      customChatModel: "deepseek-v4.1-flash-1017-uncensored",
      baseUrl: findProviderPreset("openuncensored")!.baseUrl,
    });
    return parseLlmProviderEntry(
      JSON.parse(JSON.stringify(built.entry)) as unknown,
      "llm.providers[0]",
    );
  }

  it("survives the wizard save and the config.json round trip", () => {
    const entry = entryAfterRestart();
    expect(entry.headers).toEqual(ATTRIBUTION);
    expect(entry.apiKeyHeader).toBeUndefined();
    expect(entry.apiKeyEnvVar).toBe("OPENUNCENSORED_API_KEY");
    expect(entry.apiKey).toBeUndefined();
  });

  it("sends Bearer plus the attribution headers on model discovery", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => ({ data: [{ id: "deepseek-v4.1-flash-1017-uncensored" }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    await fetchOpenAiCompatModels(
      "https://openuncensored-discovery.invalid",
      KEY,
      findProviderPreset("openuncensored")!,
    );

    const headers = new Headers(
      fetchMock.mock.calls[0]?.[1]?.headers as ConstructorParameters<typeof Headers>[0],
    );
    expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(headers.get("x-title")).toBe("Atomic Agent");
    expect(headers.get("http-referer")).toBe("https://atomicagent.io");
  });

  it("sends Bearer plus the attribution headers on every chat turn", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            model: "deepseek-v4.1-flash-1017-uncensored",
            choices: [
              {
                message: { role: "assistant", content: "ok" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    registerBuiltInProviderKinds();
    const factory = getProviderFactory("openai-compatible");
    const provider = await factory!({
      entry: { ...entryAfterRestart(), apiKey: KEY },
      config: {} as never,
      logger: {} as never,
    });

    await provider.complete({ prompt: "hi" });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(String(url)).toBe("https://api.openuncensored.com/v1/chat/completions");
    const sent = new Headers(init.headers as ConstructorParameters<typeof Headers>[0]);
    expect(sent.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent.get("x-title")).toBe("Atomic Agent");
    expect(sent.get("http-referer")).toBe("https://atomicagent.io");
  });
});
