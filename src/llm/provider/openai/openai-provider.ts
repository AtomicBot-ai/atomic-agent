import {
  AudioUnsupportedError,
  ModelCannotSeeError,
  VisionUnsupportedError,
  type AudioRequest,
  type LlmProvider,
  type ProviderCapabilities,
  type ProviderHealthResult,
  type VisionRequest,
  type VisionResult,
} from "../llm-provider.js";
import { isGeminiOpenAiCompatUrl } from "../gemini/gemini-openai-compat.js";
import { toGeminiResponseFormat, toGeminiTools } from "../gemini/gemini-tool-schema.js";
import type {
  CompletionRequest,
  CompletionResult,
  DroppedTool,
  StreamChunk,
  StreamFinalResult,
} from "../completion-types.js";
import type { ToolCallAdapter } from "../adapters/tool-call-adapter.js";
import type { StreamConsumer } from "../adapters/stream-consumer.js";
import type { ReasoningFormat } from "../llm-provider.js";
import {
  openAiToolCallAdapter,
  withStrictNullArgumentDrop,
} from "./openai-tool-call-adapter.js";
import {
  createOpenAiStreamConsumer,
  OpenAiSseError,
} from "./openai-stream-consumer.js";
import {
  buildOpenAiChatBody,
  resolveMessageShape,
  type OpenAiBodyOptions,
} from "./openai-build-body.js";
import { isNativeShapeRejection } from "./openai-native-messages.js";
import { temperatureLessonFromError } from "./allowed-temperature.js";
import {
  rememberAllowedTemperature,
  rememberTemperatureForbidden,
} from "./model-params.js";
import { OPENAI_DEFAULT_REQUEST_TIMEOUT_MS } from "../../transport-deadlines.js";
import {
  buildOpenAiHeaders,
  createOpenAiAttemptBudget,
  openAiGetJson,
  openAiPostJson,
  openAiRetryBackoff,
  openAiStartStream,
  OpenAiHttpError,
  OPENAI_MAX_ATTEMPTS,
  type OpenAiAttemptBudget,
  type OpenAiHttpDeps,
  type OpenAiKeyRotation,
} from "./openai-http.js";
import { isNetworkError } from "../../reliability/network-error.js";
import { normaliseOpenAiChatResponse } from "./openai-normalise-response.js";
import { parseRateLimitHeaders, type RateLimitWindow } from "../rate-limits.js";
import { normalizeOpenAiBaseUrl } from "./normalize-openai-base-url.js";
import { openAiChatPathPrefix } from "./openai-chat-path.js";
import type { ApiKeySource } from "./api-key-command.js";
import { describeImageViaOpenAi } from "./openai-describe-image.js";
import { describeShielded } from "./openai-privacy-shield-vision.js";
import { needsThinkTagSafe } from "./think-tag-safe.js";
import { describeAudioViaOpenAi } from "./openai-describe-audio.js";
import { isAnthropicHost, isAnthropicModel } from "./prompt-cache-control.js";
import { isLocalServerUrl } from "./local-server-url.js";
import {
  createChunkUnmasker,
  learnNamesForRequest,
  maskOpenAiBody,
  shieldVaultFor,
  unmaskCompletion,
  type ChunkUnmasker,
} from "./openai-privacy-shield.js";
import type { PrivacyVault } from "../../../privacy/index.js";
import {
  adaptQwenCompletionResult,
  adaptQwenTaggedToolResponse,
  type TaggedToolAdaptOptions,
} from "./qwen-tagged-tool-response-adapter.js";
import type { CreditLimitLogger } from "./plan-credit-limit-retry.js";
import { sendWithStructuredOutputFallback } from "./structured-output-fallback.js";
import { isStructuredOutputRefusal } from "./structured-output-refusal.js";
import {
  applyJsonSchemaToolReply,
  toJsonSchemaToolRequest,
  type JsonSchemaToolPlan,
} from "./json-schema-tools.js";
import { jsonSchemaToolModes } from "./json-schema-tool-mode.js";
import { normalizeToolSchemaBooleans } from "./tool-schema-booleans.js";
import { findToolBehindSchemaError } from "./tool-schema-rejection.js";
import {
  isImageRejection,
  markModelCannotSee,
  modelCannotSee,
} from "../model-vision-rejections.js";

export interface OpenAiProviderOptions {
  id: string;
  baseUrl: string;
  apiKey: string;
  defaultChatModel?: string;
  headers?: Record<string, string>;
  /**
   * Header that carries the API key when the service does not accept
   * `Authorization: Bearer`. See `openai-auth-headers.ts`.
   */
  apiKeyHeader?: string;
  /**
   * The key as a command's output (`apiKeyCommand`), re-read per request
   * and refreshed on a 401. Replaces `apiKey` when set. See
   * `api-key-command.ts`.
   */
  apiKeySource?: ApiKeySource;
  /**
   * Whether the model this link serves can read images, as resolved per
   * model by the factory (`model-vision.ts`), with `visionSource` saying
   * where that came from. Absent means nothing describes the model:
   * vision is offered as `assumed`, and the first image the service
   * rejects turns it off for this model (`describeImage`).
   */
  supportsVision?: boolean;
  visionSource?: ProviderCapabilities["visionSource"];
  /**
   * Whether the model takes audio input, resolved per model by the
   * factory (`model-audio.ts`). Absent means unknown, which is `false`:
   * audio is never sent on a guess.
   */
  supportsAudio?: boolean;
  audioSource?: ProviderCapabilities["audioSource"];
  supportsParallelTools?: boolean;
  supportsPromptCache?: boolean;
  reasoningFormat?: ReasoningFormat;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  toolCallAdapter?: ToolCallAdapter;
  streamConsumer?: StreamConsumer;
  apiPathPrefix?: string;
  /**
   * Tagged text tool calls (`<tool_call>…</tool_call>`, Qwen's XML-ish
   * form or the Hermes JSON form) are decoded for every kind when the
   * whole reply is such blocks. `"qwen"` additionally reads a call out of
   * `reasoning_content` when `content` holds none (#105).
   */
  taggedToolCompatibility?: "qwen";
  /**
   * The registered kind this client serves (`openrouter`,
   * `openai-compatible`, …), for body fields whose spelling is the
   * vendor's. See `OpenAiBodyOptions.providerKind`.
   */
  providerKind?: string;
  /**
   * Wire parameters of the default chat model from `userModels[].params`,
   * merged over every chat body after `extraBody`.
   */
  modelParams?: Record<string, unknown>;
  /**
   * How the structured prompt is laid out on the wire: `native` (the
   * default) as `system` + history messages + final `user`; `flat` as the
   * one `user` message of text every request used to be. A 400 about
   * roles / `tool_call_id` / `messages` flips a session to `flat` and
   * retries once. See `openai-native-messages.ts`.
   */
  messageShape?: "native" | "flat";
  /**
   * The entry's prompt-caching policy. `off` sends no cache markers;
   * `explicit-markers` always sends Anthropic breakpoints; `auto` (and
   * absent) sends them when the model or the host is Anthropic's. See
   * `prompt-cache-control.ts`.
   */
  promptCache?: "auto" | "off" | "explicit-markers";
  /**
   * Vendor-specific fields merged into every chat completion body.
   * See `RESERVED_BODY_KEYS` in `openai-build-body.ts` for the keys
   * this passthrough cannot override.
   */
  extraBody?: Record<string, unknown>;
  /** Output ceiling for this provider; absent means the model's maximum. */
  maxOutputTokens?: number;
  /**
   * Emit OpenAI strict function tools (`tools[].function.strict`).
   * Opt-in per provider entry: it rewrites every tool schema into the
   * subset strict mode accepts (`openai-strict-tools.ts`), which a
   * service that does not implement strict mode will reject outright.
   * Absent leaves the request body exactly as it was.
   */
  strictTools?: boolean;
  /**
   * OpenRouter provider routing, sent as the body's `provider` object on
   * every chat completion this client makes — turns, sub-calls, vision.
   * Only the `openrouter` factory wires it; `extraBody.provider` wins.
   */
  providerPreferences?: Record<string, unknown>;
  /**
   * Sink for the credit-limit retry warning (`plan-credit-limit-retry.ts`).
   * Wired from the provider factory context so the notice lands wherever
   * the rest of the runtime logs; without it the client falls back to a
   * stderr line rather than recovering silently.
   */
  logger?: CreditLimitLogger;
  /**
   * The provider's key pool when it has more than one key (ATO-471):
   * every request carries the pool's current key, and a refused key is
   * swapped for the next before the error reaches the fallback chain.
   * Absent: `apiKey` alone, as before.
   */
  keyPool?: OpenAiKeyRotation;
  /**
   * The entry is an external local engine (Ollama, LM Studio) whose
   * tool-call parser may not know the model's format (ATO-642). Native
   * tools stay the default; a model whose native calls come back
   * malformed is switched to tool calls through a JSON reply
   * (`json-schema-tools.ts`, `json-schema-tool-mode.ts`). Absent, the
   * client never leaves native tools.
   */
  jsonSchemaToolFallback?: boolean;
}

export class OpenAiProvider implements LlmProvider {
  readonly id: string;
  readonly name: string;
  readonly toolCallAdapter: ToolCallAdapter;
  readonly streamConsumer: StreamConsumer;
  readonly capabilities: ProviderCapabilities;
  readonly chatModelId: string | undefined;

  private readonly http: OpenAiHttpDeps;
  private readonly defaultChatModel: string | undefined;
  private readonly apiPathPrefix: string;
  /**
   * Prefix of the chat route. The same as `apiPathPrefix` everywhere but
   * on a root that serves chat outside `/v1` (`openai-chat-path.ts`).
   */
  private readonly chatPathPrefix: string;
  private readonly taggedToolCompatibility: "qwen" | undefined;
  private readonly extraBody: Record<string, unknown> | undefined;
  private readonly maxOutputTokens: number | undefined;
  private readonly strictTools: boolean;
  private readonly jsonSchemaToolFallback: boolean;
  private readonly providerPreferences: Record<string, unknown> | undefined;
  private readonly bodyOptions: OpenAiBodyOptions;
  private readonly reasoningFormat: ReasoningFormat;
  private readonly messageShape: "native" | "flat";
  /**
   * Whether the base URL is this machine or the local network. Privacy
   * Shield (ATO-1081) never masks for such a server: it is not a cloud.
   */
  private readonly localServer: boolean;
  /**
   * Sessions whose requests go out flat after the service rejected the
   * native layout (`"*"` for requests without a session id). Per
   * session rather than per provider so one shim-backed session cannot
   * downgrade another's caching; per instance because a provider is
   * rebuilt on every config write, which is the cheapest re-probe.
   */
  private readonly flatSessions = new Set<string>();
  /**
   * Tools whose JSON schema this server refused, per session (`"*"` for
   * requests without a session id): wire name -> the exact tool
   * definition that was refused (ATO-1443). Every later request of the
   * session goes out without them, instead of paying one failed request
   * per agent step. Keyed on the definition as well as the name, so a
   * tool whose schema changed (an MCP server reload) is tried again.
   * Per instance, like `flatSessions`: a config write rebuilds the
   * provider, which is the re-probe.
   */
  private readonly rejectedTools = new Map<string, Map<string, string>>();

  constructor(options: OpenAiProviderOptions) {
    this.id = options.id;
    this.name = options.id;
    const baseToolCallAdapter =
      options.toolCallAdapter ?? openAiToolCallAdapter;
    // Strict mode makes the model send `"x": null` where it used to
    // omit `x` — see `withStrictNullArgumentDrop`. Wrapped here, on the
    // one provider that opted in, so the parse side stays untouched for
    // everybody else.
    this.toolCallAdapter = options.strictTools
      ? withStrictNullArgumentDrop(baseToolCallAdapter)
      : baseToolCallAdapter;
    // `auto` reads whichever reasoning field the service writes; a
    // configured format (`userModels[].reasoningFormat`) pins one.
    this.reasoningFormat = options.reasoningFormat ?? "auto";
    this.streamConsumer =
      options.streamConsumer ??
      createOpenAiStreamConsumer(this.reasoningFormat);
    this.capabilities = {
      ...openAiVisionCapabilities(options),
      audio: options.supportsAudio ?? false,
      audioSource:
        options.supportsAudio === undefined
          ? "unknown"
          : (options.audioSource ?? "config.provider"),
      toolTransport: "native_tools",
      contextWindow: 128_000,
      supportsParallelTools: options.supportsParallelTools ?? true,
      supportsSlotAffinity: false,
      supportsPromptCache: options.supportsPromptCache ?? true,
      reasoningFormat: this.reasoningFormat,
    };
    this.defaultChatModel = options.defaultChatModel;
    this.chatModelId = options.defaultChatModel;
    this.apiPathPrefix = normalizeApiPathPrefix(options.apiPathPrefix ?? "/v1");
    // An explicit prefix (Gemini's `/v1beta/openai`) is the whole answer
    // for both routes; the `/v1` default is a guess the root can correct.
    this.chatPathPrefix =
      options.apiPathPrefix === undefined
        ? openAiChatPathPrefix(options.baseUrl)
        : this.apiPathPrefix;
    this.taggedToolCompatibility = options.taggedToolCompatibility;
    this.extraBody = options.extraBody;
    this.maxOutputTokens = options.maxOutputTokens;
    this.strictTools = options.strictTools ?? false;
    this.jsonSchemaToolFallback = options.jsonSchemaToolFallback ?? false;
    this.providerPreferences = options.providerPreferences;
    this.messageShape = options.messageShape ?? "native";
    this.localServer = isLocalServerUrl(options.baseUrl);
    this.bodyOptions = {
      nameEscape: (name) => this.toolCallAdapter.nameEscape(name),
      ...(options.providerKind ? { providerKind: options.providerKind } : {}),
      ...(isTemplateKwargsKind(options.providerKind) && isLocalServerUrl(options.baseUrl)
        ? { templateKwargs: true }
        : {}),
      ...(options.modelParams ? { modelParams: options.modelParams } : {}),
      ...(resolveAnthropicCacheControl(options)
        ? { anthropicCacheControl: true }
        : {}),
      ...(isDeepSeekHost(options.baseUrl) ? { reasoningRequired: true } : {}),
      ...(isGeminiOpenAiCompatUrl(options.baseUrl) ? { thoughtSignatures: true } : {}),
      // Ollama Cloud mangles literal thinking tags in content (issue #283),
      // also for a cloud model reached through a local daemon (ATO-2771).
      ...(needsThinkTagSafe({
        id: options.id,
        baseUrl: options.baseUrl,
        model: options.defaultChatModel,
      })
        ? { thinkTagSafe: true }
        : {}),
    };
    this.http = {
      baseUrl: normalizeOpenAiBaseUrl(options.baseUrl),
      apiKey: options.apiKey,
      extraHeaders: options.headers ?? {},
      ...(options.apiKeyHeader ? { apiKeyHeader: options.apiKeyHeader } : {}),
      ...(options.apiKeySource ? { apiKeySource: options.apiKeySource } : {}),
      requestTimeoutMs:
        options.requestTimeoutMs ?? OPENAI_DEFAULT_REQUEST_TIMEOUT_MS,
      fetchImpl: options.fetchImpl ?? fetch,
      label: options.id,
      ...(options.logger ? { logger: options.logger } : {}),
      onResponseHeaders: (headers) => {
        const windows = parseRateLimitHeaders(headers);
        if (windows.length > 0) this.lastRateLimits = windows;
      },
      ...(options.keyPool ? { keyPool: options.keyPool } : {}),
    };
    const pool = options.keyPool;
    if (pool) {
      // Paths that send without the rotation wrapper (the model list
      // probe) still carry the key in use rather than a refused primary.
      Object.defineProperty(this.http, "apiKey", {
        get: () => pool.current(),
        enumerable: true,
      });
    }
  }

  /**
   * The newest rate-limit reading any response from this provider
   * carried (ATO-569). Limits belong to the account, not the request, so
   * the latest reading is the right one to stamp on every completion,
   * whichever request produced it.
   */
  private lastRateLimits: readonly RateLimitWindow[] | undefined;

  private withRateLimits(result: CompletionResult): CompletionResult {
    return this.lastRateLimits === undefined
      ? result
      : { ...result, rateLimits: this.lastRateLimits };
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    // Tool calls through a JSON reply for a model whose native calls the
    // engine's parser breaks (ATO-642). An engine that refuses the
    // `response_format` sends this pair back to native tools for good,
    // and this same request goes out native below.
    const plan = this.jsonSchemaToolPlan(request);
    if (plan) {
      try {
        return applyJsonSchemaToolReply(
          await this.completeOnce(plan.wireRequest, false),
        );
      } catch (err) {
        if (!this.revertJsonSchemaTools(request, err)) throw err;
      }
    }
    const result = await this.completeNative(request);
    this.noteNativeToolReply(request, result);
    return result;
  }

  private async completeNative(
    original: CompletionRequest,
  ): Promise<CompletionResult> {
    // Tools this session already learned the server refuses stay out
    // from the first send (ATO-1443).
    const known = this.withoutRememberedTools(original);
    const request = known.request;
    try {
      return withDroppedTools(await this.completeOnce(request), known.dropped);
    } catch (err) {
      // One resend without the tool whose schema the server could not
      // use (ATO-1399); a second refusal goes back as the server wrote it.
      const reduced = this.withoutRejectedTool(request, err);
      if (!reduced) throw err;
      try {
        return withDroppedTools(
          await this.completeOnce(reduced.request),
          [...known.dropped, reduced.dropped],
        );
      } catch (retryErr) {
        if (request.signal?.aborted) throw retryErr;
        // The schema refusal is what the user needs to read, not
        // whatever the reduced request then ran into.
        throw err;
      }
    }
  }

  /**
   * `structuredFallback: false` sends the body as built: a schema-mode
   * request must not have its `response_format` quietly dropped on a
   * refusal (that is the memory sub-calls' fallback), because without it
   * nothing holds the reply to the call shape. The refusal goes to the
   * caller instead, which goes back to native tools.
   */
  private async completeOnce(
    request: CompletionRequest,
    structuredFallback = true,
  ): Promise<CompletionResult> {
    const model = this.defaultChatModel;
    if (!model) {
      throw new Error(
        `openai-compatible provider "${this.name}" has no defaultChatModel configured`,
      );
    }
    // The body the response actually came from; see `OnOpenAiRequestBody`.
    let sentBody: Record<string, unknown> | undefined;
    // Privacy Shield (ATO-1081): one vault for the body and the reply.
    const vault = shieldVaultFor(request.sessionId, this.localServer);
    // ATO-2394: names and addresses from the local model, before any body is masked.
    if (vault) {
      await learnNamesForRequest(
        vault,
        () => this.buildBody(request, false, this.shapeFor(request)).messages,
        request.signal,
        request.sessionId,
      );
    }
    const post = (body: Record<string, unknown>) =>
      openAiPostJson(
        this.http,
        `${this.chatPathPrefix}/chat/completions`,
        body,
        request,
        (sent) => {
          sentBody = sent;
        },
      );
    const send = (shape: "native" | "flat") =>
      structuredFallback
        ? // Unary only: sub-calls carry `response_format`, streamed turns never do.
          sendWithStructuredOutputFallback(
            {
              providerId: this.id,
              model: model,
              logger: this.http.logger,
            },
            request,
            (req) => this.buildBody(req, false, shape, vault),
            post,
          )
        : post(this.buildBody(request, false, shape, vault));
    // One resend per completion when the service names the only
    // temperature it takes, or refuses the field altogether
    // (`allowed-temperature.ts`); the rebuilt body carries the lesson.
    let temperatureRetried = false;
    const sendOnce = async (
      shape: "native" | "flat",
    ): Promise<Record<string, unknown>> => {
      try {
        return await send(shape);
      } catch (err) {
        if (temperatureRetried || !this.learnTemperature(request, err, sentBody)) {
          throw err;
        }
        temperatureRetried = true;
        return await send(shape);
      }
    };
    const shape = this.shapeFor(request);
    let json: Record<string, unknown>;
    try {
      json = await sendOnce(shape);
    } catch (err) {
      if (!this.shouldFallBackToFlat(request, shape, err)) throw err;
      this.markFlat(request, err);
      json = await sendOnce("flat");
    }
    const adapted = adaptQwenTaggedToolResponse(
      json,
      request,
      this.taggedToolOptions(),
    );
    const normalised = normaliseOpenAiChatResponse(
      adapted,
      model,
      this.reasoningFormat,
    );
    if (request.responseFormat) {
      normalised.structuredMode = sentBody?.response_format ? "schema" : "text";
      const choice = (json.choices as {message?:{refusal?:unknown}}[]|undefined)?.[0];
      if (choice?.message?.refusal) normalised.refused = true;
    }
    return this.withRateLimits(withSentMaxTokens(
      vault ? unmaskCompletion(normalised, vault) : normalised,
      sentBody,
    ));
  }

  /**
   * A reply that is nothing but `<tool_call>` blocks is a tool call on
   * every kind (Hermes fine-tunes and Qwen-derived models write one over
   * any OpenAI-compatible server); only the Qwen kind also looks inside
   * the reasoning channel. See `TaggedToolAdaptOptions`.
   */
  private taggedToolOptions(): TaggedToolAdaptOptions {
    return { fromReasoning: this.taggedToolCompatibility === "qwen" };
  }

  private buildBody(
    request: CompletionRequest,
    stream: boolean,
    shape: "native" | "flat",
    vault: PrivacyVault | null = null,
  ): Record<string, unknown> {
    const body = buildOpenAiChatBody(
      request,
      this.defaultChatModel!,
      stream,
      this.extraBody,
      this.maxOutputTokens,
      this.strictTools,
      this.providerPreferences,
      { ...this.bodyOptions, messageShape: shape },
    );
    // Google's OpenAI-compatible Gemini endpoint refuses the whole request
    // over a schema keyword it does not know (ATO-1282). Other services
    // get the tools exactly as built.
    if (body.tools !== undefined && isGeminiOpenAiCompatUrl(this.http.baseUrl)) {
      body.tools = toGeminiTools(body.tools);
    }
    // The helper calls' structured-output schema gets the same cleaning
    // (ATO-1444). Only one we attached from `responseFormat`: a
    // `response_format` set through `extraBody` is the operator's.
    if (
      request.responseFormat !== undefined &&
      body.response_format !== undefined &&
      isGeminiOpenAiCompatUrl(this.http.baseUrl)
    ) {
      body.response_format = toGeminiResponseFormat(body.response_format);
    }
    // Privacy Shield (ATO-1081): last, on the body exactly as it goes out.
    if (vault) maskOpenAiBody(body, vault);
    return body;
  }

  /** The layout this request goes out in, given what the session learned. */
  private shapeFor(request: CompletionRequest): "native" | "flat" {
    if (this.messageShape === "flat") return "flat";
    return this.flatSessions.has(sessionKey(request)) ? "flat" : "native";
  }

  /**
   * Whether a failed send is the service refusing the native layout —
   * which only a request that actually went out native can be — rather
   * than anything else, and whether a flat resend is still wanted.
   */
  private shouldFallBackToFlat(
    request: CompletionRequest,
    shape: "native" | "flat",
    err: unknown,
  ): boolean {
    if (request.signal?.aborted) return false;
    if (resolveMessageShape(request, { messageShape: shape }) !== "native") {
      return false;
    }
    return isNativeShapeRejection(err);
  }

  /**
   * Whether a failed send is a 400 that teaches this model's temperature:
   * the one value it accepts (Moonshot's "only 1 is allowed"), or that it
   * takes none (Anthropic's "temperature is deprecated for this model",
   * ATO-1397). The lesson is remembered for the model for the rest of the
   * process, so the next body built — the resend, and every later turn —
   * carries it. The caller allows one such resend per completion.
   *
   * A refusal already on record for a body that carried no temperature
   * is not this lesson at all (the 400 is about something else that names
   * temperature), so it gets no resend: the same body would go out again.
   */
  private learnTemperature(
    request: CompletionRequest,
    err: unknown,
    sentBody: Record<string, unknown> | undefined,
  ): boolean {
    if (request.signal?.aborted) return false;
    const lesson = temperatureLessonFromError(err);
    if (lesson === undefined) return false;
    const model = this.defaultChatModel!;
    if (lesson.kind === "forbidden") {
      if (!rememberTemperatureForbidden(model)) {
        return sentBody === undefined || "temperature" in sentBody;
      }
      this.http.logger?.warn(
        `llm: "${this.id}" refused temperature for this model; resending once without it and keeping that for this model`,
        { provider: this.id, model, status: 400, temperature: null },
      );
      return true;
    }
    if (!rememberAllowedTemperature(model, lesson.value)) return true;
    this.http.logger?.warn(
      `llm: "${this.id}" accepts only temperature ${lesson.value} for this model; resending once and keeping it for this model`,
      {
        provider: this.id,
        model,
        status: 400,
        temperature: lesson.value,
      },
    );
    return true;
  }

  /**
   * The request without the one tool a schema error names
   * (`tool-schema-rejection.ts`), and that tool, or null when the error
   * is something else or names no single tool. The warning says which
   * tool went and why: the turn carries on without it rather than
   * failing outright. The dropped tool rides the completion
   * (`CompletionResult.droppedTools`) so the chat can say it too
   * (ATO-1417).
   */
  private withoutRejectedTool(
    request: CompletionRequest,
    err: unknown,
  ): { request: CompletionRequest; dropped: DroppedTool } | null {
    if (request.signal?.aborted) return null;
    if (!(err instanceof OpenAiHttpError) || err.status === null) return null;
    const tools = request.tools;
    if (!tools || tools.length === 0) return null;
    const text = [err.message, err.body?.message ?? ""].join("\n");
    const culprit = findToolBehindSchemaError(
      text,
      normalizeToolSchemaBooleans(tools),
      tools,
    );
    if (!culprit) return null;
    this.rememberRejectedTool(request, tools[culprit.index]!, culprit.name);
    const tool = this.toolCallAdapter.nameUnescape(culprit.name);
    this.http.logger?.warn(
      `llm: "${this.id}" could not use the JSON schema of tool "${tool}" (at ${culprit.pointer}); resending this request without that tool`,
      {
        provider: this.id,
        model: this.defaultChatModel,
        sessionId: request.sessionId ?? null,
        status: err.status,
        tool,
        pointer: culprit.pointer,
        detail: err.message.slice(0, 240),
      },
    );
    return {
      request: {
        ...request,
        tools: tools.filter((_, index) => index !== culprit.index),
      },
      dropped: { name: tool, reason: "schema_rejected" },
    };
  }

  /** Remember a refused tool for the rest of the session (ATO-1443). */
  private rememberRejectedTool(
    request: CompletionRequest,
    tool: Record<string, unknown>,
    wireName: string,
  ): void {
    const key = sessionKey(request);
    let known = this.rejectedTools.get(key);
    if (!known) {
      known = new Map();
      this.rejectedTools.set(key, known);
    }
    known.set(wireName, JSON.stringify(tool));
  }

  /**
   * The request without the tools this session already learned the
   * server refuses (ATO-1443), and those tools for `droppedTools`. The
   * request itself when there are none.
   */
  private withoutRememberedTools(request: CompletionRequest): {
    request: CompletionRequest;
    dropped: DroppedTool[];
  } {
    const known = this.rejectedTools.get(sessionKey(request));
    const tools = request.tools;
    if (!known || known.size === 0 || !tools || tools.length === 0) {
      return { request, dropped: [] };
    }
    const dropped: DroppedTool[] = [];
    const kept = tools.filter((tool) => {
      const name = toolWireName(tool);
      if (name === null) return true;
      const refused = known.get(name);
      if (refused === undefined || refused !== JSON.stringify(tool)) return true;
      dropped.push({
        name: this.toolCallAdapter.nameUnescape(name),
        reason: "schema_rejected",
      });
      return false;
    });
    if (dropped.length === 0) return { request, dropped };
    return { request: { ...request, tools: kept }, dropped };
  }

  /**
   * The schema-mode request for `request`, when this client is an
   * external engine, the request offers tools and the pair is switched
   * over (`jsonSchemaToolModes`); otherwise `null` and native tools.
   */
  private jsonSchemaToolPlan(
    request: CompletionRequest,
  ): JsonSchemaToolPlan | null {
    const model = this.defaultChatModel;
    if (!this.jsonSchemaToolFallback || !model) return null;
    if (!jsonSchemaToolModes.isOn(this.id, model)) return null;
    return toJsonSchemaToolRequest(request);
  }

  /**
   * Whether a failed schema-mode send is the engine refusing
   * `response_format`. If so, the pair goes back to native tools for the
   * rest of the process and the caller resends natively.
   */
  private revertJsonSchemaTools(
    request: CompletionRequest,
    err: unknown,
  ): boolean {
    if (request.signal?.aborted || !isStructuredOutputRefusal(err)) {
      return false;
    }
    const model = this.defaultChatModel!;
    if (jsonSchemaToolModes.markRefused(this.id, model)) {
      this.http.logger?.warn(
        `llm: "${this.id}" refused response_format for ${model}; tool calls go back to the native tools payload for the rest of this run`,
        { provider: this.id, model, status: err.status },
      );
    }
    return true;
  }

  /**
   * Count a native-tools reply toward the JSON-reply switch (ATO-642):
   * only on an external engine, and only for a request that offered
   * tools. Logs once, on the reply that switches the pair over.
   */
  private noteNativeToolReply(
    request: CompletionRequest,
    result: CompletionResult,
  ): void {
    const model = this.defaultChatModel;
    if (!this.jsonSchemaToolFallback || !model) return;
    const tools = request.tools;
    if (!tools || tools.length === 0) return;
    const offeredNames = new Set<string>();
    for (const tool of tools) {
      const fn = tool.function as { name?: unknown } | undefined;
      if (typeof fn?.name === "string") offeredNames.add(fn.name);
    }
    const switched = jsonSchemaToolModes.noteNativeReply(this.id, model, {
      ...(result.toolCalls ? { toolCalls: result.toolCalls } : {}),
      content: result.content,
      offeredNames,
      finishReason: result.finishReason ?? null,
    });
    if (switched) {
      this.http.logger?.warn(
        `llm: "${this.id}" returned malformed native tool calls for ${model}; later tool calls go through a JSON reply (response_format) for the rest of this run`,
        { provider: this.id, model, sessionId: request.sessionId ?? null },
      );
    }
  }

  private markFlat(request: CompletionRequest, err: unknown): void {
    this.flatSessions.add(sessionKey(request));
    this.http.logger?.warn(
      `llm: "${this.id}" rejected native chat messages (roles / tool_call_id); sending the flat prompt for the rest of this session`,
      {
        provider: this.id,
        model: this.defaultChatModel,
        sessionId: request.sessionId ?? null,
        status: 400,
        detail: err instanceof Error ? err.message.slice(0, 240) : String(err),
      },
    );
  }

  async *completeStream(
    request: CompletionRequest,
  ): AsyncGenerator<StreamChunk, CompletionResult, void> {
    // See `complete`: tool calls through a JSON reply for a pair whose
    // native calls break (ATO-642).
    const plan = this.jsonSchemaToolPlan(request);
    if (plan) {
      let result: CompletionResult | undefined;
      try {
        result = yield* this.streamChat(plan.wireRequest, true);
      } catch (err) {
        if (!(err instanceof JsonSchemaToolsRefused)) throw err;
        this.revertJsonSchemaTools(request, err.refusal);
      }
      if (result) {
        const adapted = applyJsonSchemaToolReply(result);
        // The reply text was held back while it streamed, because it is
        // the JSON envelope. What the caller should read of it (an
        // answer, or a reply that did not parse) goes out now, once.
        if (adapted.content.length > 0) {
          yield { delta: adapted.content, reasoningDelta: "", done: false };
        }
        return adapted;
      }
    }
    const result = yield* this.streamChat(request, false);
    this.noteNativeToolReply(request, result);
    return result;
  }

  /**
   * One streamed completion. `holdContent` keeps the reply text out of
   * the yielded chunks (reasoning still streams): a schema-mode reply is
   * JSON the caller must not show, and `completeStream` yields what it
   * means once the stream is done. In that mode an engine that refuses
   * `response_format` before any output fails as `JsonSchemaToolsRefused`.
   */
  private async *streamChat(
    request: CompletionRequest,
    holdContent: boolean,
  ): AsyncGenerator<StreamChunk, CompletionResult, void> {
    const model = this.defaultChatModel;
    if (!model) {
      throw new Error(
        `openai-compatible provider "${this.name}" has no defaultChatModel configured`,
      );
    }
    let shape = this.shapeFor(request);
    // The request the body is built from: the caller's without the tools
    // this session already learned the server refuses (ATO-1443), until
    // a schema error names one more to leave out (`withoutRejectedTool`).
    const known = this.withoutRememberedTools(request);
    let activeRequest = known.request;
    // Privacy Shield (ATO-1081): one vault for every attempt of this
    // completion, so a reopen masks the same way and the reply unmasks.
    const vault = shieldVaultFor(request.sessionId, this.localServer);
    // ATO-2394: names and addresses from the local model, before any body is masked.
    if (vault) {
      await learnNamesForRequest(
        vault,
        () => this.buildBody(activeRequest, true, shape).messages,
        request.signal,
        request.sessionId,
      );
    }
    let body = this.buildBody(activeRequest, true, shape, vault);
    const path = `${this.chatPathPrefix}/chat/completions`;
    let accumulated = "";
    let accumulatedReasoning = "";
    let streamFinal: StreamFinalResult | void = undefined;
    // The body the live stream was opened with; see `OnOpenAiRequestBody`.
    let sentBody: Record<string, unknown> | undefined;
    // Flipped the instant the first chunk leaves this generator. Before
    // that the caller has seen nothing, so throwing the half-opened
    // stream away and starting over is invisible to everyone — the same
    // argument `openAiStartStream` makes for retrying the open. After
    // it, the stream is COMMITTED: a restart would replay the completion
    // from the top and duplicate text the user already read, and because
    // sampling is non-deterministic no prefix dedupe can repair that.
    let committed = false;
    // Whether the one resend for a named temperature has been spent.
    let temperatureRetried = false;
    // Whether the one resend without a rejected tool has been spent, and
    // the schema refusal that spent it: if the resend fails before any
    // output, that refusal is the error the caller gets.
    let toolDropped: DroppedTool | undefined;
    let schemaError: unknown;
    // One completion, one budget. Passed into every open so a reopen
    // draws from the same pot the opens do — the alternative is two
    // nested loops of `OPENAI_MAX_ATTEMPTS` and 9 requests per turn.
    const budget = createOpenAiAttemptBudget();
    // Distinguishes "the loop finished a stream" from "the loop ran out
    // of iterations", which is what makes the bound below safe to add.
    let streamEnded = false;

    // The window this loop exists for: a provider answers 2xx, thinks for
    // a long time (reasoning models, cold routes), then drops the socket
    // without ever emitting a delta. `openAiStartStream` has already
    // returned by then, so its retry is spent, and undici surfaces the
    // death as a bare `Error: terminated` from the body reader — which
    // used to fail the whole turn ("Turn failed [transport]: terminated")
    // even though not one byte of output existed.
    //
    // The `attempt <= OPENAI_MAX_ATTEMPTS` bound is a structural
    // backstop, not the working exit: every iteration spends at least one
    // unit of `budget` and `canReopenStream` stops at zero, so the
    // condition should never be what ends this loop. It is written anyway
    // because this loop issues network requests, and a loop whose only
    // termination is a helper's return value is one edit away from
    // hammering a provider forever.
    attempts: for (
      let attempt = 1;
      attempt <= OPENAI_MAX_ATTEMPTS;
      attempt += 1
    ) {
      try {
        // Opening the stream (connect + status check) happens inside the
        // client's bounded retry, strictly before the first chunk exists.
        const res = await openAiStartStream(
          this.http,
          path,
          body,
          request,
          budget,
          (sent) => {
            sentBody = sent;
          },
        );
        // A reopen starts from an empty transcript: whatever the dead
        // attempt accumulated was never yielded and must not be mixed
        // into the fresh one. With the built-in stream consumer nothing
        // can accumulate without also committing, so this is dead weight
        // for it; it is not dead for an injected `streamConsumer`, which
        // may report content on a `done` chunk this loop does not yield.
        accumulated = "";
        accumulatedReasoning = "";
        streamFinal = undefined;
        const stream = this.streamConsumer.consume(res.body, request.signal);
        // Placeholders back in the text as it streams; a fresh hold-back
        // per attempt, like the transcript above.
        const unmasker: ChunkUnmasker | null = vault ? createChunkUnmasker(vault) : null;
        // Whether this pump reached the consumer's own `done`. A pump that
        // did not has abandoned a live stream; see the release below.
        let drained = false;
        try {
          while (true) {
            const next = await stream.next();
            if (next.done) {
              streamFinal = next.value;
              streamEnded = true;
              drained = true;
              // A placeholder the stream ended on was held back: it goes
              // out now, under the same rules as any other chunk.
              const tail = unmasker?.flush() ?? null;
              if (tail) {
                accumulated += tail.delta;
                accumulatedReasoning += tail.reasoningDelta;
                const shown = holdContent ? { ...tail, delta: "" } : tail;
                if (shown.delta.length > 0 || shown.reasoningDelta.length > 0) {
                  committed = true;
                  yield shown;
                }
              }
              break attempts;
            }
            const received = unmasker ? unmasker.push(next.value) : next.value;
            if (received.delta) accumulated += received.delta;
            if (received.reasoningDelta)
              accumulatedReasoning += received.reasoningDelta;
            const chunk =
              holdContent && received.delta
                ? { ...received, delta: "" }
                : received;
            if (
              !chunk.done &&
              (!holdContent || chunk.reasoningDelta.length > 0)
            ) {
              // Set before the yield, deliberately: a caller that throws
              // into this generator (`generator.throw()`, which is how a
              // consumer reports its own failure into a stream it is
              // draining) resumes us *inside* the catch below, with the
              // yield never having returned. Set after the yield, that
              // error would find `committed === false` and replay a
              // completion the caller has already shown part of.
              committed = true;
              yield chunk;
            }
          }
        } finally {
          // Release this attempt's transport on every exit that is not the
          // consumer's own `done`.
          //
          // This pump cannot be a `yield*`/`for await` — the loop decides
          // which chunks reach the caller and when to leave the retry loop
          // — and a hand-run inner iterator is NOT closed when this
          // generator is closed: `yield*` forwards a `.return()`, a manual
          // pump swallows it. So a consumer that walks away at the `yield`
          // above (a `.return()` down the chain, a `break` out of its
          // `for await`, an exception thrown back into us) left the
          // consumer suspended at its own `yield` forever, with the reader
          // lock still held and a fetch body nobody reads.
          //
          // Order matters: closing the consumer runs its own `finally`,
          // whose `releaseLock()` is what makes the body cancellable at
          // all, and the cancel is what actually ends the request —
          // `openAiFetch` detaches the caller's abort listener the moment
          // the headers land, so after the open nothing but a cancel of
          // this body can close the socket.
          //
          // The cancel is deliberately not awaited, like the reader cancel
          // in `LlamaServerClient.completeStream`: a cancel travelling
          // into a socket must never hang a consumer trying to walk away.
          // Closing the consumer *is* awaited, because the cancel below
          // needs the lock it gives back — so a consumer whose `finally`
          // never settles would park this unwind. That is the shape of
          // `createOpenAiStreamConsumer`'s contract, not an accident: its
          // `finally` is a bare synchronous `releaseLock()`.
          // Both rejections are swallowed because we are already unwinding
          // — a transport that fails to close must not replace the error
          // the caller is already seeing, nor surface as an unhandled
          // rejection — and both calls are no-ops where they are not
          // needed: closing a generator that already finished returns at
          // once, and a body that has ended or errored takes the cancel
          // into that same swallow.
          if (!drained) {
            await stream.return(undefined).catch(() => undefined);
            void res.body.cancel().catch(() => undefined);
          }
        }
      } catch (err) {
        // Cancellation first, and it throws rather than returning a
        // verdict, because the *shape* of the error decides what the user
        // gets. `classifyFailure` files every `OpenAiHttpError` as
        // `transport` before it ever looks for an abort, and a bare
        // `Error: terminated` from a body that died while the abort was
        // in flight is `transport` too — either one makes `shouldAdvance`
        // report an immediate provider-down signal, so the fallback chain
        // switches links and starts the very completion the user just
        // stopped. `signal.reason` is abort-shaped by construction.
        if (request.signal?.aborted)
          throw cancellationError(request.signal, err);
        if (holdContent && !committed && isStructuredOutputRefusal(err)) {
          throw new JsonSchemaToolsRefused(err);
        }
        // The server could not use one tool's JSON schema (ATO-1399): a
        // 4xx/5xx from the open, before any output, so the same request
        // goes out once more without that tool.
        if (!committed && !toolDropped) {
          const reduced = this.withoutRejectedTool(activeRequest, err);
          if (reduced) {
            toolDropped = reduced.dropped;
            schemaError = err;
            activeRequest = reduced.request;
            body = this.buildBody(activeRequest, true, shape, vault);
            continue;
          }
        }
        // The service named the one temperature it takes, or refused the
        // field: resend once with the lesson. Same window as the flat resend below — a 400 comes
        // from the open, before any output — and only once per
        // completion, so a second rejection falls through.
        if (
          !committed &&
          !temperatureRetried &&
          this.learnTemperature(request, err, body)
        ) {
          temperatureRetried = true;
          body = this.buildBody(activeRequest, true, shape, vault);
          continue;
        }
        // The service refused the message layout, before any byte of
        // output existed (a 400 comes from the open): the same request
        // goes out once more in the flat form, and the session stays
        // flat. Only ever one such resend — the second attempt is flat
        // by construction and cannot match again.
        if (!committed && this.shouldFallBackToFlat(request, shape, err)) {
          this.markFlat(request, err);
          shape = "flat";
          body = this.buildBody(activeRequest, true, shape, vault);
          continue;
        }
        // An error event inside the stream (OpenRouter's `504 Upstream
        // idle timeout` after output) becomes the typed HTTP error the
        // loop classifies, carrying the generation id for the trace.
        const original = !committed ? schemaError : undefined;
        if (err instanceof OpenAiSseError) {
          throw original ?? this.httpErrorFromSse(err, path);
        }
        if (!canReopenStream(err, committed, budget)) throw original ?? err;
        // Nothing to release here: the dead attempt's transport went
        // through the block above on the way out, and on this path it is
        // a no-op either way. The only way to reach this line with a
        // response in hand is `isNetworkError(err)` on an error raised by
        // the body reader — i.e. the stream is already errored, `cancel()`
        // on an errored stream rejects with the stored error, and undici
        // has already destroyed the socket. The reopen below gets its own
        // `res`, so the stream this loop is about to use is never the one
        // that was released.
        await openAiRetryBackoff(
          OPENAI_MAX_ATTEMPTS - budget.remaining,
          request.signal,
        );
        // `sleep()` resolves on abort instead of rejecting, so without
        // this the loop walks out of the backoff straight into the next
        // open. Today that open throws before it fetches
        // (`runOpenAiWithRetry` checks the signal first) and the check
        // above catches it on the way through, which makes this line
        // redundant *given* that behaviour — no test can tell the two
        // apart, and the mutation sweep confirms it: dropping either
        // check alone keeps the suite green, dropping both fails two
        // tests. It stays because the invariant belongs to this loop:
        // once the caller has cancelled, this loop issues nothing more,
        // whatever the HTTP client decides to do about aborted signals.
        if (request.signal?.aborted)
          throw cancellationError(request.signal, err);
      }
    }
    if (!streamEnded) {
      // The backstop fired: `canReopenStream` let the loop run past its
      // budget. Returning the empty completion assembled below would look
      // to the user like a model that said nothing, so say what actually
      // happened instead.
      throw new Error(
        "openai stream retry loop ended without a completion — canReopenStream and OPENAI_MAX_ATTEMPTS disagree",
      );
    }
    const built = completionFromStreamFinal(
      streamFinal,
      model,
      accumulated,
      accumulatedReasoning,
    );
    // The consumer's own transcript and tool calls still carry the
    // placeholders; `accumulated` was unmasked chunk by chunk.
    const final = vault ? { ...unmaskCompletion(built, vault) } : built;
    if (accumulated.length > 0 && final.content.length === 0) {
      final.content = accumulated;
    }
    if (
      accumulatedReasoning.length > 0 &&
      final.reasoningContent.length === 0
    ) {
      final.reasoningContent = accumulatedReasoning;
    }
    // Tagged Qwen calls are synthesized only after the stream has been
    // fully buffered. Apply termination safety after that adaptation seam,
    // so native and tagged calls are judged from the same final dispatchable
    // tool-call set. A synthetic `finishReason: "tool_calls"` from the
    // adapter is not evidence that the provider actually terminated cleanly.
    const adaptedFinal = adaptQwenCompletionResult(
      final,
      request,
      this.taggedToolOptions(),
    );
    const safe = withSentMaxTokens(
      applyToolCallTerminationSafety(
        adaptedFinal,
        // A stream the consumer ended itself has no provider terminal
        // event by definition, and it kept only calls whose arguments had
        // fully arrived — so the missing terminal is not a sign of a cut
        // call, and the completion must not be marked truncated.
        streamFinal?.terminalObserved === true ||
          streamFinal?.earlyStop !== undefined,
      ),
      sentBody,
    );
    return this.withRateLimits(
      withDroppedTools(
        safe,
        toolDropped ? [...known.dropped, toolDropped] : known.dropped,
      ),
    );
  }

  /**
   * An error the provider reported inside the stream, as the typed HTTP
   * failure the rest of the runtime knows: a 5xx parks the turn like a
   * 5xx on the open would, and the generation id stays on it.
   */
  private httpErrorFromSse(err: OpenAiSseError, path: string): OpenAiHttpError {
    return new OpenAiHttpError(
      `openai provider ${err.status ?? "stream"}: ${err.message}`,
      err.status,
      `${this.http.baseUrl}${path}`,
      false,
      null,
      this.http.label,
      undefined,
      {
        cause: err,
        streamError: err.message,
        ...(err.generationId !== null
          ? { generationId: err.generationId }
          : {}),
      },
    );
  }

  async health(): Promise<ProviderHealthResult> {
    const start = Date.now();
    try {
      const res = await this.http.fetchImpl(
        `${this.http.baseUrl}${this.apiPathPrefix}/models`,
        {
          method: "GET",
          headers: buildOpenAiHeaders(this.http, false),
        },
      );
      return {
        reachable: res.ok,
        status: res.status,
        error: res.ok ? null : `http ${res.status}`,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        reachable: false,
        status: null,
        error: err instanceof Error ? err.message : String(err),
        latencyMs: Date.now() - start,
      };
    }
  }

  async close(): Promise<void> {
    // Stateless HTTP client — nothing to tear down.
  }

  async describeImage(request: VisionRequest): Promise<VisionResult> {
    if (!this.capabilities.vision) {
      throw new VisionUnsupportedError(this.name);
    }
    const model = this.defaultChatModel;
    if (!model) {
      throw new Error(
        `openai-compatible provider "${this.name}" has no defaultChatModel configured`,
      );
    }
    try {
      // Privacy Shield (ATO-3948): the prompt goes out masked with the
      // chat's vault and the description comes back unmasked.
      const vault = shieldVaultFor(request.sessionId, this.localServer);
      return await describeShielded(vault, request, (sent) => describeImageViaOpenAi(
        this.http,
        model,
        sent,
        this.chatPathPrefix,
        this.providerPreferences,
        {
          ...(this.extraBody ? { extraBody: this.extraBody } : {}),
          ...(this.bodyOptions.modelParams
            ? { modelParams: this.bodyOptions.modelParams }
            : {}),
          ...(this.bodyOptions.thinkTagSafe ? { thinkTagSafe: true } : {}),
        },
      ));
    } catch (error) {
      // Only a model nobody described learns from a rejection: an
      // operator's `supportsVision` or a catalogue row is not overruled
      // by one 400, and its error goes back as the service wrote it.
      if (
        this.capabilities.visionSource === "assumed" &&
        error instanceof OpenAiHttpError &&
        isImageRejection(error.status, error.message)
      ) {
        markModelCannotSee(this.id, model);
        this.capabilities.vision = false;
        this.capabilities.visionSource = "rejected-images";
        throw new ModelCannotSeeError(
          this.id,
          model,
          error.message,
        );
      }
      throw error;
    }
  }

  async describeAudio(request: AudioRequest): Promise<VisionResult> {
    if (!this.capabilities.audio) {
      throw new AudioUnsupportedError(this.name);
    }
    const model = this.defaultChatModel;
    if (!model) {
      throw new Error(
        `openai-compatible provider "${this.name}" has no defaultChatModel configured`,
      );
    }
    // Privacy Shield (ATO-3948), as on the image describe call.
    const vault = shieldVaultFor(request.sessionId, this.localServer);
    return describeShielded(vault, request, (sent) => describeAudioViaOpenAi(
      this.http,
      model,
      sent,
      this.chatPathPrefix,
      this.providerPreferences,
      {
        ...(this.extraBody ? { extraBody: this.extraBody } : {}),
        ...(this.bodyOptions.modelParams
          ? { modelParams: this.bodyOptions.modelParams }
          : {}),
        ...(this.bodyOptions.thinkTagSafe ? { thinkTagSafe: true } : {}),
      },
    ));
  }

  async listModels(): Promise<readonly string[]> {
    const json = await openAiGetJson(this.http, `${this.apiPathPrefix}/models`);
    const data = (json.data as Array<{ id?: string }> | undefined) ?? [];
    return data
      .map((row) => row.id)
      .filter((id): id is string => typeof id === "string");
  }
}

/**
 * The vision half of the capabilities. The factory passes the per-model
 * answer; a bare construction (no `supportsVision`) is `assumed`, and a
 * model already recorded as rejecting images stays text-only across the
 * rebuild a config write causes.
 */
function openAiVisionCapabilities(
  options: OpenAiProviderOptions,
): Pick<ProviderCapabilities, "vision" | "visionSource"> {
  if (options.supportsVision !== undefined) {
    return {
      vision: options.supportsVision,
      visionSource: options.visionSource ?? "config.provider",
    };
  }
  if (options.defaultChatModel && modelCannotSee(options.id, options.defaultChatModel)) {
    return { vision: false, visionSource: "rejected-images" };
  }
  return { vision: true, visionSource: "assumed" };
}

/** Kinds that front a self-hosted server, whose template may read `chat_template_kwargs`. */
function isTemplateKwargsKind(kind: string | undefined): boolean {
  return kind === "openai-compatible" || kind === "qwen-openai-compatible";
}

/**
 * Whether this client places Anthropic cache breakpoints. The policy
 * word decides when it is explicit; otherwise the model id or the host
 * has to be Anthropic's, because every other service ignores the marker
 * at best and rejects the request at worst.
 */
function resolveAnthropicCacheControl(options: OpenAiProviderOptions): boolean {
  switch (options.promptCache) {
    case "off":
      return false;
    case "explicit-markers":
      return true;
    default:
      return (
        (options.defaultChatModel && isAnthropicModel(options.defaultChatModel)) ||
        isAnthropicHost(options.baseUrl)
      );
  }
}

/**
 * Whether the base URL is DeepSeek's own API, whose thinking mode
 * requires the previous tool calls' `reasoning_content` back on the next
 * request and answers a history without it with a 400 (ATO-1397). Kept to
 * the vendor's host: other services may reject the unknown field, and
 * routers (OpenRouter) carry reasoning their own way.
 */
export function isDeepSeekHost(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "deepseek.com" || host.endsWith(".deepseek.com");
  } catch {
    return false;
  }
}

/** The key a session's learned layout is remembered under. */
function sessionKey(request: Pick<CompletionRequest, "sessionId">): string {
  return request.sessionId ?? "*";
}

function normalizeApiPathPrefix(prefix: string): string {
  const trimmed = prefix.trim().replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function completionFromStreamFinal(
  streamFinal: StreamFinalResult | void,
  defaultChatModel: string | undefined,
  accumulated: string,
  accumulatedReasoning: string,
): CompletionResult {
  const usage = streamFinal?.usage ?? {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  };
  const finishReason = streamFinal?.finishReason ?? null;
  return {
    content: streamFinal?.content ?? accumulated,
    reasoningContent: streamFinal?.reasoningContent ?? accumulatedReasoning,
    stop: finishReason !== "length",
    truncated: finishReason === "length",
    timing: {
      promptMs: 0,
      predictedMs: 0,
      promptTokens: usage.promptTokens,
      predictedTokens: usage.completionTokens,
    },
    cacheHitTokens: usage.cachedTokens ?? 0,
    slotId: -1,
    modelId: streamFinal?.modelId ?? defaultChatModel ?? null,
    usage,
    toolCalls: streamFinal?.toolCalls,
    finishReason,
    ...(streamFinal?.generationId !== undefined
      ? { generationId: streamFinal.generationId }
      : {}),
    ...(streamFinal?.earlyStop !== undefined
      ? { earlyStop: streamFinal.earlyStop }
      : {}),
  };
}

/**
 * Stamp the output cap the request carried on the wire. `max_tokens` is
 * what `buildOpenAiChatBody` writes; `max_completion_tokens` can only
 * arrive through `extraBody`, and bounds the reply just the same. Neither
 * present is recorded as `null` — no cap was sent — which is different
 * from not knowing.
 */
function withSentMaxTokens(
  result: CompletionResult,
  sentBody: Record<string, unknown> | undefined,
): CompletionResult {
  if (sentBody === undefined) return result;
  const cap =
    typeof sentBody.max_tokens === "number"
      ? sentBody.max_tokens
      : typeof sentBody.max_completion_tokens === "number"
        ? sentBody.max_completion_tokens
        : null;
  return { ...result, sentMaxTokens: cap };
}

/**
 * Record a tool the request went out without (ATO-1417). Appended after
 * any the completion already names, once per tool name.
 */
function withDroppedTool(
  result: CompletionResult,
  dropped: DroppedTool,
): CompletionResult {
  const already = result.droppedTools ?? [];
  if (already.some((tool) => tool.name === dropped.name)) return result;
  return { ...result, droppedTools: [...already, dropped] };
}

/** `withDroppedTool` for each tool in order; the result itself when none. */
function withDroppedTools(
  result: CompletionResult,
  dropped: readonly DroppedTool[],
): CompletionResult {
  let out = result;
  for (const tool of dropped) out = withDroppedTool(out, tool);
  return out;
}

/** A chat-completions tool's `function.name`, or null for any other shape. */
function toolWireName(tool: Record<string, unknown>): string | null {
  const fn = tool.function;
  if (typeof fn !== "object" || fn === null) return null;
  const name = (fn as { name?: unknown }).name;
  return typeof name === "string" ? name : null;
}

/**
 * The error a turn the user cancelled should fail with.
 *
 * `classifyFailure` reads cancellation off the error's *shape*, and the
 * shapes that reach the retry loop when someone presses Esc are not
 * reliably abort-shaped: a body that dies while the abort is in flight
 * arrives as `Error: terminated` (→ `transport`), and an abort noticed
 * inside `runOpenAiWithRetry` arrives as an `OpenAiHttpError` whose
 * `transport` branch is checked *before* the abort branch. Either one
 * makes `shouldAdvance` report an immediate provider-down signal, so the
 * fallback chain switches links and starts the very completion the user
 * just stopped.
 *
 * `signal.reason` is the abort's own error — a `DOMException` named
 * `AbortError` when the aborter supplied nothing — so it classifies as
 * `cancelled`. The original error is the fallback for signal doubles
 * that never populate `reason`.
 */
function cancellationError(signal: AbortSignal, fallback: unknown): unknown {
  const reason: unknown = signal.reason;
  return reason ?? fallback;
}

/**
 * May a failure raised between "2xx headers received" and "first chunk
 * handed to our caller" be recovered by reopening the stream?
 *
 * Cancellation is deliberately NOT one of these guards: the caller checks
 * the signal before asking, because an aborted turn needs a specific
 * error *thrown*, not a boolean returned (see `cancellationError`).
 *
 * The order of the guards that are here is the contract, not a stylistic
 * choice:
 *
 * 1. **Committed.** Once a chunk has been yielded, nothing below matters.
 *    This is a strict reading of "output": a chunk carrying only the
 *    provider's opening `role` delta commits the stream just as a text
 *    delta does. We cannot know what a downstream consumer did with it,
 *    and being wrong here means duplicating a user's reply. Reasoning
 *    deltas are output for the same reason — the TUI renders them live.
 *
 *    What this does NOT cover is a completion that streamed nothing but
 *    tool-call arguments: `createOpenAiStreamConsumer` yields on a
 *    `function.arguments` delta only once the accumulated arguments
 *    contain reply text, so a `{"path":"a.txt"` in flight leaves
 *    `committed` false and such a stream IS reopened. That is safe — no
 *    text reached the user, and tools are dispatched only after the
 *    completion returns — and it is what the reporter's case wants, since
 *    a tool call whose arguments never finished streaming is not a usable
 *    turn. It is spelled out because "any chunk we yielded" and "any byte
 *    the provider sent" are not the same line.
 * 2. **`OpenAiHttpError`.** The failure came from *opening* the stream,
 *    inside `runOpenAiWithRetry`, which has already applied this client's
 *    retry policy to it. Reopening here would quietly replace that policy
 *    with a looser one, because `isNetworkError` says yes to failures
 *    `isRetryableOpenAiError` deliberately says no to: our own request
 *    timeout, and any non-retryable status whose body preview happens to
 *    mention a socket. The shared budget makes this cheap rather than
 *    catastrophic now — a *retryable* open failure has already drained
 *    the budget, so guard 4 would stop it anyway — but a non-retryable
 *    one still has budget left, and re-deciding a call the HTTP client
 *    already made is how a deterministic failure turns into three
 *    requests and a delayed, actionable message.
 * 3. **Shape.** Anything that is not a recognisable transport death — a
 *    bug in a stream consumer, a parse error — is a real error. Replaying
 *    it would just hide it behind three identical failures.
 * 4. **Budget.** One streaming completion gets `OPENAI_MAX_ATTEMPTS`
 *    requests in total, shared with the opens: the same counter is passed
 *    into `openAiStartStream`, so opens and reopens add up instead of
 *    multiplying.
 */
function canReopenStream(
  err: unknown,
  committed: boolean,
  budget: OpenAiAttemptBudget,
): boolean {
  if (committed) return false;
  if (err instanceof OpenAiHttpError) return false;
  if (!isNetworkError(err)) return false;
  return budget.remaining > 0;
}

function applyToolCallTerminationSafety(
  result: CompletionResult,
  terminalObserved: boolean,
): CompletionResult {
  const hasToolCalls = (result.toolCalls?.length ?? 0) > 0;
  if (!hasToolCalls || terminalObserved || result.truncated) {
    return result;
  }
  return {
    ...result,
    stop: false,
    truncated: true,
  };
}

/**
 * A schema-mode stream the engine refused for its `response_format`
 * before any output (ATO-642); `completeStream` resends it natively.
 */
class JsonSchemaToolsRefused extends Error {
  readonly refusal: OpenAiHttpError;

  constructor(refusal: OpenAiHttpError) {
    super(refusal.message);
    this.name = "JsonSchemaToolsRefused";
    this.refusal = refusal;
  }
}
