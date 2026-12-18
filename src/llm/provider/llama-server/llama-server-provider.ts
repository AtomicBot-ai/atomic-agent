import { getConfig } from "../../../config/index.js";
import { checkLlamaServer } from "../../llama-server-health.js";
import { apiKeyForUrl } from "../../../local-llm/server/managed-api-key.js";
import type { LlamaServerClient } from "../../llama-server-client.js";
import type { ModelProfile } from "../../model-profile.js";
import type {
  CompletionRequest,
  CompletionResult,
  StreamChunk,
} from "../completion-types.js";
import {
  AudioUnsupportedError,
  VisionUnsupportedError,
  type AudioRequest,
  type LlmProvider,
  type ProviderCapabilities,
  type ProviderHealthResult,
  type VisionRequest,
  type VisionResult,
} from "../llm-provider.js";
import {
  describeImageViaLlamaServer,
  resolveVisionCapabilities,
} from "./llama-server-vision.js";
import {
  describeAudioViaLlamaServer,
  resolveAudioCapabilities,
} from "./llama-server-audio.js";
import { ServerTemplateRenderer } from "./server-template-renderer.js";
import { requestThinks, resolveRequestSampling } from "./request-sampling.js";
import { findLocalModelForFile } from "../../../local-llm/catalog/model-for-file.js";
import type { StructuredLogger } from "../../../tracing/structured-logger.js";

/**
 * Provider adapter for vision describe-style calls against an external
 * llama-server. Text completion delegates to `LlamaServerClient`.
 */
export class LlamaServerProvider implements LlmProvider {
  readonly id: string;
  readonly name = "llama.cpp";
  readonly toolCallAdapter = null;
  readonly streamConsumer = null;

  /** The local model loaded right now, when the runtime tracks it. */
  get chatModelId(): string | undefined {
    return this.getModelId?.() ?? undefined;
  }

  get capabilities(): ProviderCapabilities {
    const visionCaps = resolveVisionCapabilities({
      profile: this.getProfile(),
      visionEnabledByConfig: this.visionEnabledByConfig,
      visionAutoDetect: this.visionAutoDetect,
    });
    return {
      ...visionCaps,
      ...resolveAudioCapabilities(this.getProfile()),
      toolTransport: "grammar",
      contextWindow: this.getProfile().contextWindow ?? 8192,
      supportsParallelTools: true,
      supportsSlotAffinity: true,
      supportsPromptCache: true,
      reasoningFormat:
        this.getProfile().reasoningStyle === "none"
          ? "none"
          : this.getProfile().reasoningStyle === "channel-tags"
            ? "delta_thinking"
            : "delta_reasoning",
    };
  }

  constructor(
    private readonly client: LlamaServerClient,
    options: {
      id?: string;
      getProfile: () => ModelProfile;
      visionEnabledByConfig: boolean;
      visionAutoDetect: boolean;
      maxImageBytes: number;
      maxImagesPerCall: number;
      fetchImpl?: typeof fetch;
      baseUrlOverride?: string;
      /**
       * Whole-request budget for `describeImage`. Required on purpose:
       * the one production construction site resolves it from
       * `llm.providers[].requestTimeoutMs` / `localModels.requestTimeoutMs`,
       * and a default here would be a second, invisible policy that only
       * a future second call site ever hits.
       */
      requestTimeoutMs: number;
      /** The model whose template is in force; keys the rendered-prefix cache. */
      getModelId?: () => string | null;
      /**
       * This entry points at a llama.cpp server other than the main local
       * one (ATO-3451). `getProfile` / `getModelId` describe the main
       * server's model, so its recommended sampling is not sent and the
       * template cache is keyed by this entry instead.
       */
      foreignServer?: boolean;
      logger?: StructuredLogger;
    },
  ) {
    this.id = options.id ?? "local-llama";
    this.getProfile = options.getProfile;
    this.getModelId = options.getModelId;
    this.foreignServer = options.foreignServer === true;
    this.templates = new ServerTemplateRenderer({
      applyTemplate: (messages, kwargs) => client.applyTemplate(messages, kwargs),
      ...(options.logger ? { logger: options.logger } : {}),
    });
    this.visionEnabledByConfig = options.visionEnabledByConfig;
    this.visionAutoDetect = options.visionAutoDetect;
    this.maxImageBytes = options.maxImageBytes;
    this.maxImagesPerCall = options.maxImagesPerCall;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrlOverride = options.baseUrlOverride;
    this.requestTimeoutMs = options.requestTimeoutMs;
  }

  private readonly getProfile: () => ModelProfile;
  private readonly getModelId: (() => string | null) | undefined;
  private readonly foreignServer: boolean;
  private readonly templates: ServerTemplateRenderer;
  private readonly visionEnabledByConfig: boolean;
  private readonly visionAutoDetect: boolean;
  private readonly maxImageBytes: number;
  private readonly maxImagesPerCall: number;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrlOverride: string | undefined;
  private readonly requestTimeoutMs: number;

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    return this.client.complete(await this.rendered(request));
  }

  async *completeStream(
    request: CompletionRequest,
  ): AsyncGenerator<StreamChunk, CompletionResult, void> {
    return yield* this.client.completeStream(await this.rendered(request));
  }

  /**
   * A request that carries the prompt as `chat` parts is rendered
   * through the model's own template (F31); anything else, and any
   * render failure, sends the raw text as before. The grammar rides
   * along either way.
   */
  private async rendered(input: CompletionRequest): Promise<CompletionRequest> {
    const request = this.withOwnSlot(this.withModelSampling(input));
    if (request.chat === undefined) return request;
    const modelKey = this.foreignServer
      ? `foreign:${this.id}`
      : `${this.getProfile().id}/${this.getModelId?.() ?? ""}`;
    const prompt = await this.templates.render(request.chat, modelKey);
    if (prompt === null) return request;
    return { ...request, prompt };
  }

  /**
   * On another llama.cpp server every slot id is sent as `-1`
   * (ATO-3451). The slot pool and the side-call slot come from the main
   * server's `/props`, so an id like 3 names a slot box2 may not have,
   * and llama.cpp defers a task for an unknown slot until it times out.
   * `-1` lets that server pick its own slot by prompt similarity; the
   * request's `cache_prompt` choice is kept, so the prompt still caches.
   */
  private withOwnSlot(request: CompletionRequest): CompletionRequest {
    if (!this.foreignServer) return request;
    if (request.slotId === undefined || request.slotId < 0) return request;
    return { ...request, slotId: -1 };
  }

  /**
   * Hand the client the loaded model's recommended sampling (ATO-2202,
   * the header plus the catalog entry) and the person's own set for this
   * model (ATO-2482), each picked for the request's thinking mode
   * (`request-sampling.ts`). The client decides whether to use the
   * model's (`localModels.modelSampling`) and keeps the request's own
   * fields above both. A set the caller already put on the request stays.
   *
   * Not on another llama.cpp server (ATO-3451): it serves a model of its
   * own, and the main model's recommended set would override that
   * server's defaults. Its own `--temp` / `--top-p` stay in force.
   */
  private withModelSampling(request: CompletionRequest): CompletionRequest {
    if (this.foreignServer) return request;
    if (request.modelSampling !== undefined && request.userSampling !== undefined) {
      return request;
    }
    const profile = this.getProfile();
    const localModels = getConfig().localModels;
    const resolved = resolveRequestSampling({
      profile,
      def: profile.modelPath ? findLocalModelForFile(profile.modelPath) : undefined,
      overrides: localModels.modelSamplingOverrides,
      thinks: requestThinks(request, profile, localModels.thinking),
    });
    const modelSampling = request.modelSampling ?? resolved.modelSampling;
    const userSampling = request.userSampling ?? resolved.userSampling;
    return {
      ...request,
      ...(modelSampling ? { modelSampling } : {}),
      ...(userSampling ? { userSampling } : {}),
    };
  }

  async health(): Promise<ProviderHealthResult> {
    const config = getConfig();
    const base = this.baseUrlOverride ?? config.localModels.url;
    const result = await checkLlamaServer({
      url: base,
      // Not `localModels.apiKey`: with a pinned base it may be another
      // host, which must not get the managed daemons' key (#582).
      apiKey: apiKeyForUrl(base, config),
    });
    return {
      reachable: result.reachable,
      status: result.status,
      error: result.error,
      latencyMs: result.latencyMs,
    };
  }

  async close(): Promise<void> {
    // llama-server is external; nothing to tear down.
  }

  async describeImage(request: VisionRequest): Promise<VisionResult> {
    if (!this.capabilities.vision) {
      throw new VisionUnsupportedError(this.name);
    }
    const config = getConfig();
    const base = this.baseUrlOverride ?? config.localModels.url;
    return describeImageViaLlamaServer({
      request,
      baseUrl: base,
      maxImageBytes: this.maxImageBytes,
      maxImagesPerCall: this.maxImagesPerCall,
      requestTimeoutMs: this.requestTimeoutMs,
      fetchImpl: this.fetchImpl,
    });
  }

  async describeAudio(request: AudioRequest): Promise<VisionResult> {
    if (!this.capabilities.audio) {
      throw new AudioUnsupportedError(this.name);
    }
    const base = this.baseUrlOverride ?? getConfig().localModels.url;
    return describeAudioViaLlamaServer({
      request,
      baseUrl: base,
      requestTimeoutMs: this.requestTimeoutMs,
      fetchImpl: this.fetchImpl,
    });
  }
}
