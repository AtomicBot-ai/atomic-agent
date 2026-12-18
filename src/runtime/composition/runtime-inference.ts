import type { AtomicAgentConfig } from "../../config/index.js";
import { getConfig, resetConfigCache } from "../../config/index.js";
import type { CreateAgentRuntimeOptions } from "../runtime-contract.js";
import type { StructuredLogger } from "../../tracing/structured-logger.js";
import type { RuntimeLocalProfile, RuntimeConnectedLocalProfile } from "./runtime-local-profile.js";
import type { LlmStreamParams } from "../../agent/step/step-contract.js";
import type { CompletionResult } from "../../llm/llama-server-client.js";
import { ProviderRegistry, resolveLlmConfig, type LlmProvider } from "../../llm/provider/index.js";
import { resolveActiveToolTransport } from "../../llm/provider/registry/resolve-tool-transport.js";
import { modelWantsStrictTools } from "../../llm/provider/model-strict-tools.js";
import { fusionLinkModel, resolveRunMode, type ResolvedRunMode } from "../../llm/run-mode/index.js";
import { sanitizeModelAlias } from "../../analytics/index.js";
import { completionUsageForTurn, generationMsFor, type TurnUsageMeter } from "../../analytics/index.js";
import type { CostAccumulator } from "../../llm/provider/cost-accumulator.js";
import type { ResolvedModel } from "../../llm/provider/model-resolver.js";
import { priceCompletion, type SessionUsageLedger } from "../../session/usage-meter.js";
import {
  effectiveDailyLimitUsd,
  isOverDailyLimit,
  type DailySpendStore,
} from "../../session/daily-spend.js";
import type { UsageHistoryStore } from "../../session/usage-history.js";
import { DailySpendLimitError } from "../../llm/reliability/spend-limit-error.js";
import { isLocalServerUrl } from "../../llm/provider/openai/local-server-url.js";
import { resolveModelPricingFor } from "../resolve-model-pricing.js";
import { LearnedContextWindows } from "../learned-context-windows.js";
import { isOllamaEntry, readOllamaContextWindow } from "../../llm/provider/ollama/ollama-context-window.js";
import { audioRouteAvailable, resolveTurnVisionProvider, resolveVisionProvider, visionRouteAvailable } from "../vision-route.js";
import { providerIdIsLlamaServer } from "../../llm/provider/registry/active-text-provider.js";
import { createLocalLinkPreparer } from "../../llm/local-backend-gate.js";
import type { ProviderFallbackChain } from "../../llm/fallback/index.js";
import type { TurnPrimaryPins } from "../turn-primary-pins.js";
import {
  createFallbackCompleter,
  createFallbackStreamer,
  type FallbackSeamDeps,
} from "../llm-fallback-seam.js";

type RuntimeInferenceOptions = Pick<CreateAgentRuntimeOptions, "overrides">;

/**
 * How long an Ollama window probe that learned nothing waits before
 * another try. A model that was not loaded at the first probe is loaded
 * by the first request, and `/api/ps` then names its window.
 */
const OLLAMA_RETRY_MS = 15_000;

export async function connectRuntimeProviders(
  config: AtomicAgentConfig,
  logger: StructuredLogger,
  local: Pick<RuntimeLocalProfile, "llama" | "modelAlias">,
  connected: Pick<RuntimeConnectedLocalProfile, "getLiveProfile" | "getLiveModelId">,
) {
  const { llama, modelAlias } = local;
  const { getLiveProfile, getLiveModelId } = connected;
  const providerRegistry = await ProviderRegistry.fromConfig(config, {
    config,
    llamaClient: llama,
    getProfile: getLiveProfile,
    getModelId: getLiveModelId,
    logger,
  });

  /**
   * Re-read on every inference so TUI `setActive` hot-swap takes effect.
   * `providerId` overrides which provider is used for this call — the
   * fallback chain passes the chosen link's id; transport/adapter/slot
   * affinity are then resolved for THAT provider, not the active one. An
   * unknown id degrades to the active provider (a raced config edit).
   */
  const resolveActiveLlmSlice = (providerId?: string) => {
    const fresh = getConfig();
    const resolved = resolveLlmConfig(fresh);
    const provider =
      (providerId ? providerRegistry.getProvider(providerId) : undefined) ??
      providerRegistry.activeText;
    return {
      provider,
      transport: resolveActiveToolTransport(resolved, provider),
      adapter: provider.toolCallAdapter ?? null,
      slotAffinity: provider.capabilities.supportsSlotAffinity,
      parallelTools: provider.capabilities.supportsParallelTools,
      strictTools: modelWantsStrictTools(resolved, provider.id),
      // The entry's kind, not the provider object's — `LlmProvider` has
      // no kind and a llama-server link is only identifiable from the
      // config entry it was built from.
      isLlamaServer:
        resolved.providers.find((p) => p.id === provider.id)?.kind ===
        "llama-server",
    };
  };

  /**
   * The live run mode. Re-read per call, never captured: the resolver's
   * rule is that `llm.activeTextProvider` is authoritative, so an
   * operator who switches provider by hand drops out of fusion on the
   * next read and `fusion.delegate` must see that immediately.
   */
  const resolveCurrentRunMode = (): ResolvedRunMode => {
    const fresh = getConfig();
    return resolveRunMode(resolveLlmConfig(fresh), {
      managedModelId: fresh.localModels.managed.modelId,
      localServerUrl: fresh.localModels.url,
    });
  };

  /**
   * Real model identifier for analytics. Cloud providers carry the model
   * in their config entry (`defaultChatModel` / `model`). Local llama-server
   * has no model name in its synthesized `local-llama` entry, so we prefer
   * the managed GGUF id (`localModels.managed.modelId`); in external mode
   * (no GGUF id) we fall back to the sanitized operator `--alias`
   * (`/props.model_alias`). The detected profile id (e.g. `plain-instruct`)
   * is only a last-resort fallback — it names the prompt profile, not the
   * model, so it must never be the primary source.
   */
  const resolveActiveModelName = (providerId?: string): string => {
    const liveConfig = getConfig();
    const resolved = resolveLlmConfig(liveConfig);
    const entry = resolved.providers.find(
      (p) => p.id === (providerId ?? resolved.activeTextProvider),
    );
    return (
      entry?.defaultChatModel ??
      entry?.model ??
      liveConfig.localModels.managed.modelId ??
      sanitizeModelAlias(modelAlias) ??
      getLiveProfile().id
    );
  };

  /**
   * Whether the model on `providerId` can read images, for the route
   * note. `null` when the provider is unknown. Per provider today; a
   * per-model answer slots in here without touching the note.
   */
  const resolveRouteVision = (providerId: string): boolean | null => {
    if (!getConfig().vision.enabled) return false;
    const provider = providerRegistry.getProvider(providerId);
    return provider === undefined ? null : provider.capabilities.vision;
  };

  return {
    providerRegistry,
    resolveActiveLlmSlice,
    resolveCurrentRunMode,
    resolveActiveModelName,
    resolveRouteVision,
  };
}

export type RuntimeProviders = Awaited<ReturnType<typeof connectRuntimeProviders>>;

export function createRuntimeModelContext(
  config: AtomicAgentConfig,
  providers: Pick<RuntimeProviders, "providerRegistry" | "resolveCurrentRunMode" | "resolveActiveModelName">,
  options: {
    /** Reads an Ollama model's real window (ATO-1276); swapped in tests. */
    readOllamaWindow?: (baseUrl: string, model: string) => Promise<number | null>;
  } = {},
) {
  const {
    providerRegistry,
    resolveCurrentRunMode,
    resolveActiveModelName,
  } = providers;
  /**
   * Pricing for a model id on the provider that served it (default: the
   * active one). See `resolveModelPricingFor` for the sources and why
   * the served id, not the active id, is the right key.
   */
  const resolveModelPricing = (
    modelId: string | null,
    providerId?: string,
  ): ResolvedModel | undefined =>
    resolveModelPricingFor(resolveLlmConfig(getConfig()), modelId, providerId);

  /**
   * The active model's context window, for providers the `/props` probe
   * cannot reach.
   *
   * `source === "default"` is deliberately treated as unknown. That
   * branch is `DEFAULT_CHAT`'s nominal 128k — a placeholder, not a fact
   * about the model actually serving the request — and a budget computed
   * against a guessed window silently mis-sizes every prompt. Better to
   * report no window and let the caller fall back to a fixed cap it can
   * defend. The same reasoning keeps the TUI gauge from drawing itself
   * against that number.
   *
   * Resolved per step rather than captured once, so switching model
   * mid-session is picked up by the next prompt.
   */
  /**
   * Context windows the model server revealed — by cutting a reply short
   * (`completion_truncated` with cause `context_window`, where prompt +
   * reply tokens is the window) or by refusing a request as too large
   * (`prompt_repacked`). Keyed by provider and model, kept for the life
   * of the process: the same server keeps the same window, and a
   * restart may well change it (llama.cpp `-c`, Lemonade's auto-sizing).
   * A demonstrated window overrides the catalogue's nominal 128k default
   * and clamps a real catalogue entry, since a server can run a model
   * with less context than the model supports. A window only moves
   * towards what the server demonstrated — see `LearnedContextWindows`.
   */
  const observedContextWindows = new LearnedContextWindows();
  const activeModelKey = (providerId?: string): string =>
    `${providerId ?? resolveLlmConfig(getConfig()).activeTextProvider}/${resolveActiveModelName(providerId)}`;
  const observeContextWindow = (contextWindow: number, providerId?: string): void => {
    observedContextWindows.observe(activeModelKey(providerId), contextWindow);
  };
  const raiseContextWindowTo = (tokens: number): void => {
    observedContextWindows.raise(activeModelKey(), tokens);
  };
  /**
   * Ollama allocates `num_ctx` tokens (often 4096), far below the model's
   * nominal window, and refuses a larger prompt with a 400 (ATO-1276).
   * Read the real window from the server once per provider/model and
   * feed it to the learned windows, so the budget and compaction trim
   * the request to fit. We never send a bigger `num_ctx` (a reload, or
   * out of memory). Only a window the server named is learned, never a
   * guessed default: the learned window keeps the minimum and would not
   * rise again. Fire-and-forget: a failed, slow or unknown probe leaves
   * the window as it was, and the overflow recovery still learns it.
   */
  const readOllamaWindow = options.readOllamaWindow ?? ((baseUrl: string, model: string) => readOllamaContextWindow(baseUrl, model));
  // One probe per provider/model. A probe that learned nothing (server
  // not up yet, model not loaded, not Ollama) may be retried after
  // `OLLAMA_RETRY_MS`.
  const ollamaProbes = new Map<string, { probe: Promise<void>; missedAt?: number }>();
  const primeLocalContextWindow = (providerId?: string): Promise<void> => {
    let baseUrl: string | undefined;
    let model: string;
    let key: string;
    try {
      const resolved = resolveLlmConfig(getConfig());
      const id = providerId ?? resolved.activeTextProvider;
      const entry = resolved.providers.find((p) => p.id === id);
      if (entry === undefined || entry.kind === "llama-server" || !isOllamaEntry(entry)) return Promise.resolve();
      baseUrl = entry.baseUrl ?? entry.url;
      model = resolveActiveModelName(id);
      key = activeModelKey(id);
    } catch {
      return Promise.resolve();
    }
    if (baseUrl === undefined || model.length === 0) return Promise.resolve();
    const known = ollamaProbes.get(key);
    if (known !== undefined && (known.missedAt === undefined || Date.now() - known.missedAt < OLLAMA_RETRY_MS)) {
      return known.probe;
    }
    const record: { probe: Promise<void>; missedAt?: number } = { probe: Promise.resolve() };
    record.probe = readOllamaWindow(baseUrl, model).then(
      (window) => {
        if (window === null) record.missedAt = Date.now();
        else observedContextWindows.observe(key, window);
      },
      () => { record.missedAt = Date.now(); },
    );
    ollamaProbes.set(key, record);
    return record.probe;
  };

  const resolveCatalogContextWindow = (providerId?: string): number | null => {
    // A model switch onto Ollama starts its probe here, on the first
    // read. The probe is async, so this very read (and a step sized from
    // it) can still see the nominal window; a request that is then too
    // long is caught by the overflow recovery, and the next read has the
    // real window. The boot route is primed right after startup.
    void primeLocalContextWindow(providerId);
    const observed = observedContextWindows.get(activeModelKey(providerId));
    const model = resolveModelPricing(resolveActiveModelName(providerId), providerId);
    const catalogued =
      !model || model.source === "default" || model.contextWindow <= 0
        ? null
        : model.contextWindow;
    if (observed === undefined) return catalogued;
    return catalogued === null ? observed : Math.min(observed, catalogued);
  };

  // Vision follows the live route (`vision-route.ts`): each call asks
  // the registry for the provider serving that step — the pinned fusion
  // worker leg, else the active text provider — so a `/llm provider`,
  // `/model` or route-picker switch takes effect on the next call. The
  // boot provider used to be captured here, and kept receiving images
  // after the operator had moved off it.
  const resolveCurrentVisionProvider = (
    providerId: string | undefined,
  ): LlmProvider | undefined =>
    resolveVisionProvider(providerRegistry, providerId);
  // ATO-1588: `vision.describe` on a turn with its own model sends the
  // image to that model, the same variant the turn's completions use.
  const resolveTurnVisionProviderForStep = (
    providerId: string | undefined,
    model?: string,
  ): LlmProvider | undefined | Promise<LlmProvider | undefined> =>
    resolveTurnVisionProvider(providerRegistry, providerId, model, (id) =>
      providerIdIsLlamaServer(resolveLlmConfig(getConfig()), id),
    );
  const visionOnLiveRoute = (): boolean =>
    config.vision.enabled &&
    visionRouteAvailable({
      registry: providerRegistry,
      isLlamaServer: (providerId) =>
        providerIdIsLlamaServer(resolveLlmConfig(getConfig()), providerId),
      fusionWorkerProviderId: () => {
        const mode = resolveCurrentRunMode();
        return mode.effective === "fusion" ? mode.workerProviderId : null;
      },
    });

  // `audio.listen` (ATO-497, decision 62): same live route as vision.
  // Unset `vision.audioInput` offers it only on a local link whose loaded
  // model reports audio; `true` also allows cloud, `false` never.
  const audioOnLiveRoute = (): boolean =>
    audioRouteAvailable({
      registry: providerRegistry,
      isLlamaServer: (providerId) =>
        providerIdIsLlamaServer(resolveLlmConfig(getConfig()), providerId),
      fusionWorkerProviderId: () => {
        const mode = resolveCurrentRunMode();
        return mode.effective === "fusion" ? mode.workerProviderId : null;
      },
      // Boot snapshot, like the registration it gates.
      audioInput: () => config.vision.audioInput,
    });

  return {
    resolveModelPricing,
    observeContextWindow,
    raiseContextWindowTo,
    resolveCatalogContextWindow,
    primeLocalContextWindow,
    resolveCurrentVisionProvider,
    resolveTurnVisionProvider: resolveTurnVisionProviderForStep,
    visionOnLiveRoute,
    audioOnLiveRoute,
  };
}

export type RuntimeModelContext = ReturnType<typeof createRuntimeModelContext>;

/**
 * A catalogue window, or null for none: `source === "default"` is the
 * nominal 128k placeholder, not a fact about the model (see
 * `resolveCatalogContextWindow`).
 */
export function catalogWindowOf(model: ResolvedModel | undefined): number | null {
  return !model || model.source === "default" || model.contextWindow <= 0 ? null : model.contextWindow;
}

export function connectRuntimeFallback(
  options: RuntimeInferenceOptions,
  deps: {
    fallbackChain: ProviderFallbackChain;
    resolveActiveLlmSlice: RuntimeProviders["resolveActiveLlmSlice"];
    localBackend: RuntimeConnectedLocalProfile["localBackend"];
    profileManager: RuntimeConnectedLocalProfile["profileManager"];
    costAccumulator: CostAccumulator | undefined;
    turnUsageMeter: TurnUsageMeter;
    /** Session spend and account limits for the composer readout (ATO-569). */
    sessionUsage?: SessionUsageLedger;
    /** Today's spend over every session, and the daily ceiling's source (ATO-649). */
    dailySpend?: DailySpendStore;
    /** Tokens and spend per day and model, for `atomic-agent usage` (ATO-2352). */
    usageHistory?: Pick<UsageHistoryStore, "record">;
    resolveModelPricing: RuntimeModelContext["resolveModelPricing"];
    resolveCatalogContextWindow?: RuntimeModelContext["resolveCatalogContextWindow"];
    /** Builds a pinned provider's per-turn model copy (ATO-1148). */
    providerRegistry?: Pick<ProviderRegistry, "modelVariant">;
    /** The model each running turn started on (ATO-3920). Absent: the live one. */
    turnPrimaryPins?: Pick<TurnPrimaryPins, "divergedModelFor">;
  },
) {
  const {
    fallbackChain,
    resolveActiveLlmSlice,
    localBackend,
    profileManager,
    costAccumulator,
    turnUsageMeter,
    resolveModelPricing,
    sessionUsage,
    dailySpend,
    usageHistory,
  } = deps;
  // How a link bills: a local server (any kind pointed at this machine)
  // bills nothing, a subscription CLI bills by the plan, the rest per
  // token. One reading for the session readout, the day total and the
  // daily ceiling.
  const linkBilling = (providerId: string): { local: boolean; plan: boolean } => {
    const entry = resolveLlmConfig(getConfig()).providers.find((p) => p.id === providerId);
    return {
      local:
        entry === undefined || entry.kind === "llama-server" || isLocalServerUrl(entry.baseUrl ?? entry.url),
      plan: entry?.kind === "subscription-cli" || entry?.kind === "subscription-oauth",
    };
  };
  // ATO-649: fold a metered completion into today's total. Before the
  // session record, so the `usage_updated` event that follows carries it.
  const recordDailySpend = (
    result: CompletionResult,
    servedProviderId: string,
    model: ResolvedModel | undefined,
  ): void => {
    if (!dailySpend || !result.usage) return;
    dailySpend.record(
      priceCompletion({ usage: result.usage, ...(model ? { model } : {}), ...linkBilling(servedProviderId) }),
    );
  };
  // ATO-2352: every metered completion's tokens into the per-day
  // history, local ones included (their tokens come from the timings).
  // ATO-2442: with the session, for the per-project and per-day session counts.
  const recordUsageHistory = (
    result: CompletionResult,
    servedProviderId: string,
    metered: NonNullable<ReturnType<typeof completionUsageForTurn>>,
    model: ResolvedModel | undefined,
    sessionId: string | undefined,
  ): void => {
    if (!usageHistory) return;
    const billing = linkBilling(servedProviderId);
    usageHistory.record({
      providerId: servedProviderId,
      modelId: result.modelId,
      usage: metered,
      ...billing,
      ...(sessionId ? { sessionId } : {}),
      price: priceCompletion({ ...(result.usage ? { usage: result.usage } : {}), ...(model ? { model } : {}), ...billing }),
    });
  };
  // ATO-649: refuse a paid link once today's spend reached
  // `costTracking.dailyLimitUsd`, before anything is sent. Thrown from the
  // seam's per-attempt hook. `onDailyLimit: "stop"` (default): the chain
  // does not move on, the turn ends saying so, and every later paid call
  // today is refused here the same way. `"local"`: the chain advances
  // past the link (to the local model when it is in the chain) and
  // announces the switch. Local and plan links are never refused: they
  // are not spend. Read live, so a raised limit applies at once.
  const enforceDailySpendLimit = (providerId: string): void => {
    if (!dailySpend) return;
    const costTracking = getConfig().llm?.costTracking;
    const limitUsd = effectiveDailyLimitUsd(costTracking?.dailyLimitUsd);
    if (limitUsd === null) return;
    const billing = linkBilling(providerId);
    if (billing.local || billing.plan) return;
    const today = dailySpend.today();
    if (isOverDailyLimit(today, limitUsd)) {
      throw new DailySpendLimitError({
        spentUsd: today.usd,
        limitUsd,
        providerId,
        onLimit: costTracking?.onDailyLimit === "local" ? "local" : "stop",
      });
    }
  };
  // Fold one completion into its session's spend and the account's
  // limit readings (ATO-569). A local link is never priced; a cloud call
  // with no usage block and no limits has nothing to say.
  const recordSessionUsage = (
    sessionId: string | undefined,
    result: CompletionResult,
    servedProviderId: string,
    metered: boolean,
    model: ResolvedModel | undefined,
  ): void => {
    if (!sessionUsage || !sessionId) return;
    if (!metered && !result.rateLimits?.length) return;
    const billing = linkBilling(servedProviderId);
    sessionUsage.record(sessionId, {
      providerId: servedProviderId,
      modelId: result.modelId,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(model ? { model } : {}),
      // A local server under another kind (LM Studio, Ollama, a
      // llama.cpp behind the OpenAI-compatible entry) bills nothing too.
      local: metered && billing.local,
      plan: billing.plan,
      ...(result.rateLimits ? { rateLimits: result.rateLimits } : {}),
    });
  };
  // Fold a unary completion's usage into cost + meter. Lifted out of the
  // seam so the fallback loop + `servedTransport` stamp live in the
  // testable `llm-fallback-seam` module (which knows nothing about cost
  // tracking). The per-provider retry budget (PR #90) still runs one
  // level below, inside `provider.complete`, so the breaker only ever
  // sees an error after those retries are spent.
  const recordUnaryUsage = (
    params: LlmStreamParams,
    result: CompletionResult,
    servedProviderId: string,
  ): void => {
    if (params.sessionId) {
      turnUsageMeter.recordServed(params.sessionId, servedProviderId);
      // ATO-1026: a local llama-server's prefill / generation time.
      turnUsageMeter.recordTiming(params.sessionId, result);
    }
    // A local llama-server sends no usage block; its timings still count
    // toward the turn's tokens (the meter only), but are never priced.
    const metered = completionUsageForTurn(result);
    if (!metered) {
      recordSessionUsage(params.sessionId, result, servedProviderId, false, undefined);
      return;
    }
    const model = result.usage ? resolveModelPricing(result.modelId, servedProviderId) : undefined;
    recordDailySpend(result, servedProviderId, model);
    recordUsageHistory(result, servedProviderId, metered, model, params.sessionId);
    recordSessionUsage(params.sessionId, result, servedProviderId, true, model);
    if (costAccumulator && result.usage) {
      costAccumulator.recordTurn({
        modelId: result.modelId,
        usage: result.usage,
        ...(model ? { model } : {}),
      });
    }
    if (params.sessionId) {
      turnUsageMeter.record({
        sessionId: params.sessionId,
        usage: metered,
        ...(model ? { model } : {}),
      });
    }
  };

  const recordStreamUsage = (
    sessionId: string | undefined,
    result: CompletionResult,
    servedProviderId: string,
    streamMs?: number,
  ): void => {
    if (sessionId) {
      turnUsageMeter.recordServed(sessionId, servedProviderId);
      // ATO-1026: a local llama-server's prefill / generation time.
      turnUsageMeter.recordTiming(sessionId, result);
    }
    const metered = completionUsageForTurn(result);
    if (!metered) {
      recordSessionUsage(sessionId, result, servedProviderId, false, undefined);
      return;
    }
    const model = result.usage ? resolveModelPricing(result.modelId, servedProviderId) : undefined;
    recordDailySpend(result, servedProviderId, model);
    recordUsageHistory(result, servedProviderId, metered, model, sessionId);
    // ATO-1289: most chat turns stream, so the cost accumulator must see
    // a streamed completion exactly as it sees a unary one (same gate,
    // no session required) — otherwise `costTracking` only ever counts
    // the few non-streamed calls.
    if (costAccumulator && result.usage) {
      costAccumulator.recordTurn({
        modelId: result.modelId,
        usage: result.usage,
        ...(model ? { model } : {}),
      });
    }
    if (!sessionId) return;
    recordSessionUsage(sessionId, result, servedProviderId, true, model);
    // ATO-1186: the reply speed the desktop shows under the answer.
    const generationMs = generationMsFor(result, streamMs);
    turnUsageMeter.record({
      sessionId,
      usage: metered,
      ...(model ? { model } : {}),
      ...(generationMs !== undefined ? { generationMs } : {}),
    });
  };

  /**
   * Warm a `llama-server` link before it is asked to infer: replay the
   * probes a cloud boot deferred, refresh a stale profile, and let the
   * loop know a local link is serving. A no-op for every other kind.
   *
   * Two callers, one seam. The fallback chain uses it when a cloud→local
   * fallover is about to happen, and `fusion.delegate` uses it before it
   * fans out — same problem, since a fusion boot is cloud-active and
   * leaves the local backend on deferred state (plain profile, one-slot
   * pool, no `/props`) until something reaches for it.
   */
  const prepareLocalLink = createLocalLinkPreparer({
    gate: localBackend,
    isLocalLink: (providerId) =>
      providerIdIsLlamaServer(resolveLlmConfig(getConfig()), providerId),
    refreshIfStale: async () => {
      await profileManager?.refreshIfStale();
    },
  });

  // Read live like the run mode everywhere else: a switch out of Fusion
  // stops the orchestrator's model at the next request.
  const orchestratorLinkModel = (providerId: string): string | undefined => {
    const fresh = getConfig();
    return fusionLinkModel(
      resolveRunMode(resolveLlmConfig(fresh), {
        managedModelId: fresh.localModels.managed.modelId,
        localServerUrl: fresh.localModels.url,
      }),
      providerId,
    );
  };

  const fallbackSeamDeps: FallbackSeamDeps = {
    fallbackChain,
    resolveSlice: (providerId, pinnedModel, sessionId) => {
      const { provider, transport, isLlamaServer } = resolveActiveLlmSlice(providerId);
      const slice = { provider, transport, contextWindow: (isLlamaServer ? profileManager?.getProfile().contextWindow : undefined)
        ?? deps.resolveCatalogContextWindow?.(providerId) ?? null };
      // ATO-1560: an unpinned request on Fusion's orchestrator leg asks
      // for the orchestrator's chosen model, not the entry's default.
      // ATO-3920: a model switch on the same provider mid-turn applies
      // to the next turn; this one goes on asking for the model it began
      // on, on a copy built from the current entry.
      const model = pinnedModel ?? (isLlamaServer ? undefined : orchestratorLinkModel(providerId)
        ?? deps.turnPrimaryPins?.divergedModelFor(sessionId, providerId));
      if (model === undefined || isLlamaServer || !deps.providerRegistry) return slice;
      // ATO-1148: a turn on a project's own cloud model asks the pinned
      // provider's copy built for that model; the config and the active
      // provider stay as they are. The window is that model's, not the
      // entry's default model's.
      return deps.providerRegistry.modelVariant(providerId, model).then((variant) => {
        if (!variant) throw new Error(`cannot run llm provider "${providerId}" on model "${model}"`);
        return { provider: variant, transport, contextWindow: catalogWindowOf(resolveModelPricing(model, providerId)) };
      });
    },
    // Issue #112. The one place that knows a cloud→local fallover is
    // about to happen: the chain has already picked the link and the
    // completion has not been sent, so warm it here rather than infer
    // against it. No-op on every other attempt — one boolean after the
    // first call. See `prepareLocalLink` above.
    // ATO-649: the daily ceiling is checked here too, per attempt and
    // before the request, so no paid request leaves once it is reached
    // (`onDailyLimit` decides whether the chain moves on).
    prepareLink: async (providerId) => {
      enforceDailySpendLimit(providerId);
      await prepareLocalLink(providerId);
    },
    recordUnaryUsage,
    recordStreamUsage,
  };

  const llmComplete =
    options.overrides?.llamaComplete ??
    createFallbackCompleter(fallbackSeamDeps);

  const llmCompleteStream = options.overrides?.disableStreaming
    ? undefined
    : (options.overrides?.llamaCompleteStream ??
      (options.overrides?.llamaComplete
        ? undefined
        : createFallbackStreamer(fallbackSeamDeps)));


  return {
    prepareLocalLink,
    llmComplete,
    llmCompleteStream,
  };
}

export function createRuntimeProviderReloads(
  logger: StructuredLogger,
  local: Pick<RuntimeLocalProfile, "llama">,
  connected: Pick<RuntimeConnectedLocalProfile, "getLiveProfile" | "getLiveModelId">,
  providerRegistry: ProviderRegistry,
) {
  const { llama } = local;
  const { getLiveProfile, getLiveModelId } = connected;
  const llmProviderCtx = {
    config: getConfig(),
    llamaClient: llama,
    getProfile: getLiveProfile,
    getModelId: getLiveModelId,
    logger,
  };

  const reloadLlmProviders = async (): Promise<void> => {
    resetConfigCache();
    const fresh = getConfig();
    llmProviderCtx.config = fresh;
    const added = await providerRegistry.mergeProvidersFromConfig(fresh, {
      config: fresh,
      llamaClient: llama,
      getProfile: getLiveProfile,
      getModelId: getLiveModelId,
      logger,
    });
    if (added.length > 0) {
      logger.info("llm: providers registered", { ids: added.join(",") });
    }
  };

  const reloadLlmProvider = async (id: string): Promise<void> => {
    resetConfigCache();
    const fresh = getConfig();
    llmProviderCtx.config = fresh;
    await providerRegistry.replaceProviderFromConfig(id, fresh, {
      config: fresh,
      llamaClient: llama,
      getProfile: getLiveProfile,
      getModelId: getLiveModelId,
      logger,
    });
    logger.info("llm: provider refreshed", { id });
  };


  return {
    reloadLlmProviders,
    reloadLlmProvider,
  };
}
