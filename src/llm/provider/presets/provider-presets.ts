/**
 * Known OpenAI-compatible endpoints, so the operator picks a name
 * instead of typing a base URL from memory.
 *
 * These are not new provider kinds: every preset resolves to the
 * existing `openai-compatible` kind with `baseUrl` filled in. Model
 * lists still come from the server's own `/v1/models` (#31, #41), so
 * nothing here needs updating when a vendor ships a new model.
 *
 * ## Admission bar for a new preset
 *
 * Probe `<baseUrl>/v1/models` **with the exact headers this preset will
 * send** — the `apiKeyHeader` and `headers` below, not a bare
 * `Authorization: Bearer` — and accept only one of:
 *
 * 1. **200 with a `data` array.** Keyless listing; nothing left to prove.
 * 2. **401/403 that rejects the *credential*,** with a bogus key of the
 *    right shape in place. The body must complain about the key
 *    (`API key is invalid`), never about the request's shape.
 *
 * A 401 whose body names a header the preset does not send — Anthropic's
 * `x-api-key header is required`, a missing mandatory version header, an
 * "invalid bearer token" for what is an API key and not an OAuth token —
 * is a **failing** probe, not a passing one. It proves the path exists
 * and the auth is wrong, which is the exact condition that must keep a
 * preset out. Fix `apiKeyHeader`/`headers` until the body talks about the
 * key instead, or drop the preset. (Anthropic shipped under the old
 * wording, which read any 401 as "asking for a key": it was asking for a
 * header we never sent, and the preset could not authenticate at all.)
 *
 * Both branches additionally require the same host to answer **404 for a
 * bogus sibling path** — gateways that reject every request before
 * routing (z.ai, Cohere's compatibility root) prove nothing about
 * `/v1/models` and are deliberately absent. So is anything whose model
 * list does not live under `<root>/v1/models`: DeepInfra serves it at
 * `/v1/openai/models`, which this convention cannot express.
 * Re-verified 2026-08-20.
 *
 * Probe the chat route the same way. `/v1/models` passing proves nothing
 * about it: Perplexity lists its models there but serves chat at
 * `<root>/chat/completions` and answers 404 under `/v1`, and its preset
 * shipped failing every turn until `openai-chat-path.ts` learned that
 * root. A chat route outside `<root>/v1` needs an entry there.
 */
export interface ProviderPreset {
  /** Stable id used as the provider entry id when adding. */
  readonly id: string;
  /** Name shown in the wizard list. */
  readonly label: string;
  /**
   * API root handed to the openai-compatible provider, stored the way
   * the repo stores every compat base URL: without the `/v1` suffix,
   * because call sites append `/v1/...` themselves.
   */
  readonly baseUrl: string;
  /**
   * Env var holding this service's API key. Each preset gets its own so
   * connecting a second service cannot overwrite the first one's key,
   * which is what a shared `OPENAI_COMPAT_API_KEY` did.
   */
  readonly envVar: string;
  /**
   * Header that carries the API key, for services that do not accept
   * `Authorization: Bearer`. Absent means the OpenAI convention, which is
   * every preset but Anthropic. Rides onto the saved config entry as
   * `apiKeyHeader`, so the next non-Bearer vendor is a data change here
   * rather than a code change.
   */
  readonly apiKeyHeader?: string;
  /**
   * Static headers the service requires on every request (Anthropic's
   * mandatory `anthropic-version`). Copied onto the saved entry's
   * `headers`, which the operator can then edit in `config.json`. Never
   * put a secret here — the key travels in `apiKeyHeader` so it can keep
   * coming from `envVar` instead of being written to config.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * `true` for endpoints that serve a model list without credentials.
   * Saving without a key is allowed for these: the operator can browse
   * models first and paste a key later.
   */
  readonly listsModelsWithoutKey?: boolean;
  /**
   * `true` for servers running on the operator's own machine. No API
   * key exists at all, so the wizard saves with an empty key and
   * requests carry no Authorization header.
   */
  readonly local?: boolean;
  /** One-line hint shown under the label. */
  readonly note?: string;
  /**
   * Set for services whose endpoint is per account (an Azure resource, an
   * AWS Region), so no single `baseUrl` serves everyone. `baseUrl` is then
   * a template: the wizard opens the base URL step prefilled with it and
   * shows `hint`, and refuses to go on while the URL still contains
   * `placeholder`. `hostPattern` (cloud services) names the real hosts, so a
   * saved entry on `my-team.openai.azure.com` still counts as this cloud
   * service (`defaultProviderModelMode`, `classifyTransportHost`).
   */
  readonly perAccountEndpoint?: {
    readonly hint: string;
    readonly placeholder?: string;
    readonly hostPattern?: RegExp;
  };
  /**
   * Command (argv, run without a shell) whose output is the key, for
   * services whose credential is a short-lived token rather than a key
   * to paste (Vertex AI's OAuth access token). Copied onto the saved
   * entry as `apiKeyCommand`; the wizard then skips the key screen.
   */
  readonly apiKeyCommand?: readonly string[];
}

/**
 * Google Vertex AI's OpenAI-compatible root for one project and region:
 * `https://{region}-aiplatform.googleapis.com/v1/projects/{project}/locations/{region}/endpoints/openapi`.
 * The `global` location has no regional host (`aiplatform.googleapis.com`).
 * Chat is `<root>/chat/completions`, no extra `/v1` (`openai-chat-path.ts`).
 */
export function vertexOpenAiBaseUrl(location: {
  readonly region: string;
  readonly project: string;
}): string {
  const region = location.region.trim().toLowerCase();
  const project = encodeURIComponent(location.project.trim());
  const host =
    region === "global" ? "aiplatform.googleapis.com" : `${region}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${project}/locations/${region}/endpoints/openapi`;
}

/**
 * The command that prints a Vertex AI access token. Plain argv on macOS
 * and Linux. On Windows `gcloud` is a `gcloud.cmd` script, which Node
 * cannot start without `cmd.exe`, so it goes through `cmd /c` there.
 */
export function vertexTokenCommand(
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  const argv = ["gcloud", "auth", "print-access-token"];
  return platform === "win32" ? ["cmd.exe", "/d", "/c", ...argv] : argv;
}

/**
 * Array order is display order: `KIND_ROW_ORDER` in
 * `src/tui/providers/providers-wizard-phases.ts` renders preset rows exactly as listed
 * here, between the two catalog kinds (OpenRouter, AI/ML API) and the
 * manual openai-compatible entry. Keep the entries sorted
 * alphabetically by `label` (plain code-unit order, no locale) so the
 * list reads predictably; a test enforces this.
 */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "bedrock",
    label: "Amazon Bedrock",
    // Bedrock's OpenAI-compatible surface with a Bedrock API key sent as
    // Bearer (no SigV4, no AWS SDK). `bedrock-mantle`, not
    // `bedrock-runtime`: only Mantle serves `/v1/models` (Runtime answers
    // 404 UnknownOperationException there). Probed 2026-11-12 with a bogus
    // key: `/v1/models` and `/v1/chat/completions` answer 401
    // `invalid_api_key` "Invalid bearer token" (a Bedrock API key *is* a
    // bearer token), a bogus sibling path 404. The Region is the
    // operator's, so the URL is asked for.
    baseUrl: "https://bedrock-mantle.us-east-1.api.aws",
    // The variable AWS's own SDKs and CLI read a Bedrock API key from.
    envVar: "AWS_BEARER_TOKEN_BEDROCK",
    note: "Bedrock models with a Bedrock API key; set your AWS Region in the URL",
    perAccountEndpoint: {
      hint: "Change us-east-1 to the AWS Region your Bedrock models are in",
      hostPattern: /^bedrock-(?:mantle|runtime)\.[a-z0-9-]+\.(?:api\.aws|amazonaws\.com)$/i,
    },
  },
  {
    id: "anthropic",
    label: "Anthropic (Claude)",
    baseUrl: "https://api.anthropic.com",
    envVar: "ANTHROPIC_API_KEY",
    // The one preset that is not Bearer-authenticated. `api.anthropic.com`
    // reads `Authorization: Bearer` as an OAuth token and answers
    // "Invalid bearer token" to an `sk-ant-…` API key on every path,
    // including `/v1/models`; the key only ever authenticates as
    // `x-api-key`. `anthropic-version` is mandatory on every request and
    // is the header the API dates its wire format by — pinned, not
    // floating, so a future default cannot silently reshape responses.
    apiKeyHeader: "x-api-key",
    headers: { "anthropic-version": "2023-06-01" },
    note: "Claude models through Anthropic's OpenAI-compatible endpoint",
  },
  {
    id: "atomic-chat",
    label: "Atomic Chat (local)",
    // The desktop app's Local API Server binds 127.0.0.1:1337 under `/v1`
    // and checks a key only when one is set in its settings (empty by
    // default). 127.0.0.1, not localhost: that is the address it binds.
    baseUrl: "http://127.0.0.1:1337",
    envVar: "ATOMIC_CHAT_API_KEY",
    local: true,
    note: "Atomic Chat's Local API Server on this machine; no API key needed",
  },
  {
    id: "azure-openai",
    label: "Azure OpenAI",
    // Azure's v1 API: `<resource>/openai/v1/...`, no dated `api-version`
    // query, the key accepted as `Authorization: Bearer` (also as
    // `api-key`; Bearer keeps this preset on the shared convention).
    // The model id is the operator's *deployment* name. The resource name
    // is per account, so the URL is asked for and the template refused.
    baseUrl: "https://your-resource.openai.azure.com/openai",
    envVar: "AZURE_OPENAI_API_KEY",
    note: "your Azure resource; the model is your deployment name",
    perAccountEndpoint: {
      hint: "Replace your-resource with your Azure OpenAI resource name",
      placeholder: "your-resource",
      hostPattern: /\.(?:openai|services\.ai|cognitiveservices)\.azure\.com$/i,
    },
  },
  {
    id: "bf16",
    label: "BF16",
    // bf16.ai: OpenAI-compatible gateway for open-weight models plus
    // `bf16/auto*` routers. Probed 2026-12-11: `/v1/models` answers 200
    // with a `data` array (11 models, `context_length` per model) with or
    // without a key, `/v1/chat/completions` with a bogus `sk-bf16-v1-…`
    // key answers 401 `invalid_api_key`, and a bogus sibling path 404s.
    // Chat lives under `/v1`; `<root>/chat/completions` is 404.
    baseUrl: "https://api.bf16.ai",
    envVar: "BF16_API_KEY",
    listsModelsWithoutKey: true,
    note: "open-weight models and auto routers; models listed without a key",
  },
  {
    id: "cerebras",
    label: "Cerebras",
    baseUrl: "https://api.cerebras.ai",
    envVar: "CEREBRAS_API_KEY",
    note: "high-throughput inference",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    envVar: "DEEPSEEK_API_KEY",
    note: "DeepSeek models direct from the vendor",
  },
  {
    id: "fireworks",
    label: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference",
    envVar: "FIREWORKS_API_KEY",
    note: "open-weight models, function calling",
  },
  {
    id: "foundry-local",
    label: "Foundry Local",
    // Microsoft's on-device server (Windows, macOS; NPU/GPU/CPU through
    // ONNX Runtime). It serves `/v1/models` and `/v1/chat/completions`
    // with no key, but picks a new port each time it starts unless told
    // otherwise (`foundry server start --port <n>`), so the URL is asked
    // for. 5273 is the port Microsoft's own examples show.
    baseUrl: "http://localhost:5273",
    envVar: "FOUNDRY_LOCAL_API_KEY",
    local: true,
    note: "Microsoft's on-device server; no API key needed",
    perAccountEndpoint: {
      hint: "Use the URL `foundry server status` prints; the port changes on every start",
    },
  },
  {
    id: "google-vertex",
    label: "Google Vertex AI",
    // Vertex's OpenAI-compatible endpoint, without Google's SDK. The key
    // is an OAuth access token (about an hour) from the operator's own
    // `gcloud` sign-in, printed per request by `apiKeyCommand` and sent
    // as Bearer. Probed 2026-11-13 with a bogus token:
    // `<root>/chat/completions` answers 401 "Expected OAuth 2 access
    // token", `<root>/v1/chat/completions` and a bogus sibling 404. There
    // is no model list (`/models` is 404), so the model is typed by hand
    // (`google/gemini-2.5-flash`). Project and region are the operator's.
    baseUrl: vertexOpenAiBaseUrl({ region: "us-central1", project: "your-project" }),
    envVar: "VERTEX_ACCESS_TOKEN",
    note: "Gemini and partner models via your gcloud sign-in; project in the URL",
    apiKeyCommand: vertexTokenCommand(),
    perAccountEndpoint: {
      hint: "Replace your-project with your Google Cloud project id (and us-central1 with your region, both places)",
      placeholder: "your-project",
      hostPattern: /^(?:[a-z0-9-]+-)?aiplatform\.googleapis\.com$/i,
    },
  },
  {
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai",
    envVar: "GROQ_API_KEY",
    note: "very fast inference on open-weight models",
  },
  {
    id: "hyperbolic",
    label: "Hyperbolic",
    baseUrl: "https://api.hyperbolic.xyz",
    envVar: "HYPERBOLIC_API_KEY",
    note: "open-weight models on rented GPUs",
  },
  {
    id: "lmstudio",
    label: "LM Studio (local)",
    baseUrl: "http://localhost:1234",
    envVar: "LMSTUDIO_API_KEY",
    local: true,
    note: "the server LM Studio runs on your machine; no API key needed",
  },
  {
    id: "lemonade",
    label: "Lemonade (local)",
    // AMD's local server (llama.cpp, ROCm, Vulkan, Ryzen AI NPU). Default
    // port 13305 since its 2026 releases (older ones used 8000); it serves
    // the OpenAI API under both `/v1` and `/api/v1`. A key is checked only
    // when the server was started with LEMONADE_API_KEY, the same variable
    // this preset reads.
    baseUrl: "http://localhost:13305",
    envVar: "LEMONADE_API_KEY",
    local: true,
    note: "the Lemonade server on your machine (AMD GPUs, NPUs); no key needed",
  },
  {
    id: "mistral",
    label: "Mistral",
    baseUrl: "https://api.mistral.ai",
    envVar: "MISTRAL_API_KEY",
    note: "Mistral models direct from the vendor",
  },
  {
    id: "moonshot",
    label: "Moonshot AI (Kimi)",
    baseUrl: "https://api.moonshot.ai",
    envVar: "MOONSHOT_API_KEY",
    note: "Kimi models direct from the vendor",
  },
  {
    id: "nous",
    label: "Nous Research",
    baseUrl: "https://inference-api.nousresearch.com",
    envVar: "NOUS_API_KEY",
    listsModelsWithoutKey: true,
    note: "open-weight models, 350+ ids listed without a key",
  },
  {
    id: "novita",
    label: "Novita AI",
    baseUrl: "https://api.novita.ai/openai",
    envVar: "NOVITA_API_KEY",
    listsModelsWithoutKey: true,
    note: "hosted open-weight catalog, models listed without a key",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    baseUrl: "http://localhost:11434",
    envVar: "OLLAMA_API_KEY",
    local: true,
    note: "the server `ollama serve` runs on your machine; no API key needed",
  },
  {
    id: "ollama-cloud",
    label: "Ollama Cloud",
    baseUrl: "https://ollama.com",
    envVar: "OLLAMA_CLOUD_API_KEY",
    listsModelsWithoutKey: true,
    // Known upstream quirk (issue #283): Ollama's serving layer corrupts
    // literal thinking-tag strings (`<think>`/`</think>` and variants)
    // that appear inside message content, silently dropping or mangling
    // them (ollama/ollama#17248, #17617). atomic-agent injects no
    // reasoning prefill into chat-transport prompts, and for Ollama cloud
    // models wherever they are reached (this host, or a `:cloud` /
    // `-cloud` model on a local Ollama daemon, ATO-2771) it rewrites
    // `<think>`, `</think>`, `<thinking>` and `</thinking>` in outgoing
    // message content and tool-call arguments to visible `[think]`,
    // `[/think]`, `[thinking]`, `[/thinking]` (`openai/think-tag-safe.ts`;
    // reasoning fields untouched). Local models on local Ollama and every
    // other provider are sent byte-identical. Drop the rewrite once the
    // upstream bugs are fixed.
    note: "hosted Ollama, models listed without a key",
  },
  {
    id: "openuncensored",
    label: "OpenUncensored",
    // Gateway for uncensored (abliterated) open-weight models. Probed
    // 2026-12-07 with the headers below: `/v1/models` answers 200 with a
    // `data` array (62 models, `context_length` and `pricing` per model)
    // with or without a key, `/v1/chat/completions` with a bogus `ou-…`
    // key answers 401 `invalid_api_key`, and a bogus sibling path 404s.
    // Chat lives under `/v1`; `<root>/chat/completions` is 404.
    baseUrl: "https://api.openuncensored.com",
    envVar: "OPENUNCENSORED_API_KEY",
    listsModelsWithoutKey: true,
    // The service asks apps to name themselves for its usage stats, the
    // way OpenRouter's attribution headers work. Not a secret and not
    // required for auth; the operator can drop them in config.json.
    headers: { "X-Title": "Atomic Agent", "HTTP-Referer": "https://atomicagent.io" },
    note: "uncensored open-weight models; models listed without a key",
  },
  {
    id: "perplexity",
    label: "Perplexity",
    // Chat is `/chat/completions` here, not `/v1/...`: see openai-chat-path.ts.
    baseUrl: "https://api.perplexity.ai",
    envVar: "PERPLEXITY_API_KEY",
    note: "Sonar models with live web grounding",
  },
  {
    id: "dashscope",
    label: "Qwen (DashScope)",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode",
    envVar: "DASHSCOPE_API_KEY",
    note: "Qwen models direct from Alibaba Cloud (international endpoint)",
  },
  {
    id: "sambanova",
    label: "SambaNova",
    baseUrl: "https://api.sambanova.ai",
    envVar: "SAMBANOVA_API_KEY",
    listsModelsWithoutKey: true,
    note: "open-weight models on custom silicon; models listed without a key",
  },
  {
    id: "sarvam",
    label: "Sarvam",
    baseUrl: "https://api.sarvam.ai",
    envVar: "SARVAM_API_KEY",
    listsModelsWithoutKey: true,
    note: "Sarvam AI models, OpenAI-compatible; models listed without a key",
  },
  {
    id: "together",
    label: "Together AI",
    baseUrl: "https://api.together.xyz",
    envVar: "TOGETHER_API_KEY",
    note: "broad open-weight catalog",
  },
  {
    id: "wandb",
    label: "W&B Inference (CoreWeave)",
    // CoreWeave Serverless Inference, still served from the W&B hostname.
    // Bearer key; the `OpenAI-Project: <team>/<project>` header is
    // optional (usage lands in the account's default `inference` project
    // without it), so the operator adds it under `headers` in config.json
    // only to bill another project. Probed 2026-11-12 with a bogus key:
    // `/v1/models` and `/v1/chat/completions` answer 401 `invalid_api_key`.
    // This host rejects a bad key before routing, so a bogus sibling path
    // is 401 too, not 404; the routes are the documented ones.
    baseUrl: "https://api.inference.wandb.ai",
    envVar: "WANDB_API_KEY",
    note: "CoreWeave Serverless Inference: open-weight models, W&B key",
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    baseUrl: "https://api.x.ai",
    envVar: "XAI_API_KEY",
    note: "Grok models direct from the vendor",
  },
];

/**
 * The cloud preset `url` belongs to: the preset's own `baseUrl` origin, or
 * a per-account host its `perAccountEndpoint.hostPattern` names (https
 * only). Local presets never match: they are the operator's machine.
 */
export function cloudPresetForUrl(url: string): ProviderPreset | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  return PROVIDER_PRESETS.find((preset) => {
    if (preset.local) return false;
    if (new URL(preset.baseUrl).origin === parsed.origin) return true;
    return (
      parsed.protocol === "https:" &&
      (preset.perAccountEndpoint?.hostPattern?.test(parsed.hostname) ?? false)
    );
  });
}

export function findProviderPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id);
}

/**
 * Preset behind an existing config entry, tolerating the numbered
 * suffixes `suggestPresetEntryId` hands out (`groq-2` is still Groq).
 * Reconfiguring such an entry must keep its service identity: the right
 * env var on the key screen and the same entry id on save.
 */
export function presetForEntryId(entryId: string): ProviderPreset | undefined {
  const direct = findProviderPreset(entryId);
  if (direct) return direct;
  const suffixed = /^(.+)-\d+$/.exec(entryId);
  return suffixed ? findProviderPreset(suffixed[1]!) : undefined;
}

/**
 * Suggested entry id when adding a preset. Falls back to numbered
 * suffixes so a second Groq key does not collide with the first.
 */
export function suggestPresetEntryId(
  preset: ProviderPreset,
  taken: readonly string[],
): string {
  if (!taken.includes(preset.id)) return preset.id;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${preset.id}-${n}`;
    if (!taken.includes(candidate)) return candidate;
  }
  return `${preset.id}-${Date.now()}`;
}
