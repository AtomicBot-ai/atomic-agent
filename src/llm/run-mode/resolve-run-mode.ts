import type {
  FusionEscalationTriggers,
  FusionRole,
  FusionWorkerReasoning,
  RunModeName,
} from "../../config/llm-run-mode-config.js";
import {
  FUSION_ROLES,
  DEFAULT_FUSION_ESCALATION_MAX_USD,
  DEFAULT_FUSION_CLOUD_WORKERS,
  DEFAULT_FUSION_WORKER_MAX_STEPS,
  DEFAULT_FUSION_WORKER_TIMEOUT_MS,
  DEFAULT_FUSION_WORKERS,
  DEFAULT_FUSION_TASK_TREE_DEPTH,
  DEFAULT_FUSION_TASK_TREE_MAX_NODES,
  DEFAULT_FUSION_MAX_ROUNDS_PER_TURN,
  DEFAULT_FUSION_MAX_TASKS_PER_TURN,
  FUSION_TASK_TREE_MAX_DEPTH,
  LOCAL_PROVIDER_KIND,
} from "../../config/llm-run-mode-config.js";
import type {
  LlmProviderConfigEntry,
  ResolvedLlmConfig,
} from "../provider/registry/provider-types.js";
import { isForeignLlamaServer } from "./foreign-llama-server.js";

export type RunModeDegradationReason =
  "no-cloud-provider" | "no-second-provider";

export type RunModeDegradation = {
  reason: RunModeDegradationReason;
  /** The mode the operator asked for, before degradation. */
  requested: RunModeName;
};

export type ResolvedRunMode = {
  /** What the config file says, or `null` when the block is absent. */
  stored: RunModeName | null;
  /** What the runtime will actually do. */
  effective: RunModeName;
  /** The cloud leg (fusion's orchestrator), or `null` when none is configured. */
  orchestratorProviderId: string | null;
  /** Display/pricing label for the orchestrator model; the provider's default chat model unless pinned. */
  orchestratorModel: string | null;
  /**
   * The model the orchestrator leg is asked for on the wire, present
   * only when `fusion.orchestratorModel` names one other than the
   * entry's chat model on a provider that serves more than one (not
   * `llama-server`). See `turnModelFor`.
   */
  orchestratorTurnModel?: string;
  /** The local leg (fusion's workers), or `null` when none is configured. */
  workerProviderId: string | null;
  /** Display label for the worker model; the managed daemon's model unless pinned. */
  workerModel: string | null;
  /**
   * The model every worker turn on the worker leg asks for (ATO-1560),
   * present only when it differs from the entry's chat model, or when
   * the worker leg is the orchestrator's provider and that one is asked
   * for another model (the workers then name their own, so they do not
   * inherit the orchestrator's). Never on a `llama-server` leg, which
   * serves the one model it loaded.
   */
  workerTurnModel?: string;
  /**
   * `llm.runMode.fusion.workerModel` was written by the person, so
   * `workerModel` is their pick rather than a default (ATO-1562: a
   * foreign llama.cpp server that serves another model says so).
   */
  workerModelPinned?: true;
  /**
   * Default fan-out width for a `fusion.delegate` call that names no
   * `maxWorkers`. Not a ceiling — see `UserLlmFusionConfig.workers`.
   */
  workers: number;
  /**
   * Cap on the fan-out width when the worker leg is a cloud provider —
   * `llm.runMode.fusion.cloudWorkers`, default 4. Always set by the
   * resolver; optional only so hand-built fixtures elsewhere stay valid.
   */
  cloudWorkers?: number;
  sideStandby?: {providerId:string; model:string};
  control?: import("../../config/llm-run-mode-config.js").FusionControl;
  /** `llm.runMode.fusion.workerReasoning`, present only when configured. */
  workerReasoning?: FusionWorkerReasoning;
  /** `llm.runMode.fusion.workerMaxOutputTokens`, present only when configured. */
  workerMaxOutputTokens?: number;
  /**
   * Whether `workers` was written by the operator (`llm.runMode.fusion
   * .workers` set) rather than filled from `DEFAULT_FUSION_WORKERS`. On a
   * slot-affine (local) worker leg an unpinned width defaults to one
   * worker: the benchmark measured two local workers at 2.6-2.9 tok/s
   * each against 6.4 for one, so parallel local workers are not faster
   * until a measurement says so.
   */
  workersPinned: boolean;
  workerMaxSteps: number;
  workerTimeoutMs: number;
  /**
   * Where a stuck worker can be escalated (ATO-942, ATO-66), or `null`
   * when no configured provider other than the worker leg can take it.
   * `auto` is the operator's `escalation: "advisor"`; a manual escalate
   * needs only a non-null value. Optional so hand-built fixtures stay valid.
   */
  escalation?: FusionEscalationTarget | null;
  /**
   * The judge's model when `llm.runMode.fusion.judge` is `"on"` (ATO-944);
   * `null` when it is off or no provider resolves. Optional for fixtures.
   */
  judge?: { providerId: string; model: string | null; turnModel?: string;
    evidence?: import("../../config/llm-run-mode-config.js").JudgeEvidenceConfig } | null;
  /**
   * Models by role (ATO-943), present only when `llm.runMode.fusion.roles`
   * names at least one provider that exists. Optional for fixtures.
   */
  roles?: FusionRoleModels;
  /**
   * `llm.runMode.fusion.autoPlace` (ATO-1589), present only when on.
   * `target` is the explicitly configured `autoPlaceProvider` (ATO-2813,
   * decision C), never a guess; `null` when unset, when it names no
   * configured provider, or when it is the worker leg itself.
   */
  autoPlace?: { target: { providerId: string; model: string | null; turnModel?: string } | null };
  /** `llm.runMode.fusion.autoReplan`, present only when set above 0 (ATO-941). */
  autoReplan?: number;
  /**
   * `llm.runMode.fusion.isolation`, present only when `"worktree"`
   * (ATO-946): each task works in its own workspace and is merged back.
   */
  isolation?: "worktree";
  /**
   * `llm.runMode.fusion.taskTree` (ATO-940), present only when enabled
   * with a depth above 1 — a tree of depth 1 is the flat fan-out.
   * `maxDepth` is already clamped to `FUSION_TASK_TREE_MAX_DEPTH`.
   */
  taskTree?: { maxDepth: number; maxNodes: number };
  /** `llm.runMode.fusion.turnBudgetUsd`, present only when set above 0. */
  turnBudgetUsd?: number;
  /** `llm.runMode.fusion.turnTimeBudgetMs`, present only when set above 0. */
  turnTimeBudgetMs?: number;
  /**
   * The turn's count caps (ATO-1406): the configured value, else the
   * default; absent when set to `0` (off). Optional for fixtures.
   */
  maxRoundsPerTurn?: number;
  maxTasksPerTurn?: number;
  /**
   * The provider that must be `llm.activeTextProvider` for `effective`
   * to hold. Never empty — falls back to the configured active provider
   * when neither leg resolves.
   */
  primaryProviderId: string;
  degraded: RunModeDegradation | null;
};

export type FusionEscalationTarget = {
  chain?: import("../../config/llm-run-mode-config.js").AdvisorChain;
  unpricedSubscriptions?: string[];
  providerId: string;
  /** Display and pricing label; `null` when the entry names no model. */
  model: string | null;
  /** The model the call asks for on the wire (ATO-1560); see `turnModelFor`. */
  turnModel?: string;
  /** Automatic advisor escalation on stuck triggers. */
  auto: boolean;
  triggers?: FusionEscalationTriggers;
  /** The replacement path (`escalationReplace`). */
  replace: boolean;
  maxUsd: number;
};

/** One role's model: the provider a task with that role is pinned to. */
export type FusionRoleModel = {
  providerId: string;
  /** Display and pricing label; `null` when the entry names no model. */
  model: string | null;
  /** The model the role's turns ask for on the wire (ATO-1560); see `turnModelFor`. */
  turnModel?: string;
  /** A `llama-server` entry: a local model that needs room on this machine. */
  local: boolean;
};

export type FusionRoleModels = {
  byRole: Partial<Record<FusionRole, FusionRoleModel>>;
  /** `llm.runMode.fusion.mixLocalModels`: the machine can hold two local models. */
  mixLocalModels: boolean;
  /**
   * The llama-server providers the session's own legs already hold (the
   * orchestrator and/or the worker leg), for the two-local-models guard.
   */
  localLegProviderIds: readonly string[];
};

export type ResolveRunModeOptions = {
  /** `localModels.managed.modelId`, the model the worker daemon serves. */
  managedModelId?: string | null;
  /**
   * `localModels.url`, the main local server. A `llama-server` worker on
   * another URL is somebody else's llama.cpp: the managed model says
   * nothing about it (ATO-1562). Absent, every local worker is read as
   * the main one, as before.
   */
  localServerUrl?: string;
};

function isLocalKind(entry: LlmProviderConfigEntry | undefined): boolean {
  return entry?.kind === LOCAL_PROVIDER_KIND;
}

/**
 * The model a Fusion role asks `entry` for on the wire (ATO-1560), or
 * undefined when the entry's own chat model already is that model.
 *
 * A role's model used to be only a label: every request went out with
 * the entry's `defaultChatModel`, so a worker shown as model B ran on
 * model A. A provider that serves several models (a cloud API, LM
 * Studio, Ollama) now gets the role's model per turn; the request runs
 * on a copy of the provider built for it (`ProviderRegistry.modelVariant`).
 * A `llama-server` entry serves the one model it loaded and ignores the
 * name, so it never gets one.
 */
function turnModelFor(
  entry: LlmProviderConfigEntry | undefined,
  model: string | null | undefined,
): string | undefined {
  if (entry === undefined || isLocalKind(entry)) return undefined;
  if (model === null || model === undefined || model.trim().length === 0) return undefined;
  return model === (entry.defaultChatModel ?? entry.model) ? undefined : model;
}

/**
 * The wire model for a role that names its own model (`roleModels`) on
 * a shared entry. As `turnModelFor`, except on the orchestrator's
 * provider while the orchestrator asks for another model: there an
 * unnamed request would take the orchestrator's model
 * (`fusionLinkModel`), so the role names its own even when it is the
 * entry's chat model, as the worker leg does.
 */
function roleTurnModel(
  entry: LlmProviderConfigEntry,
  model: string,
  orchestrator: LlmProviderConfigEntry | undefined,
  orchestratorTurnModel: string | undefined,
): string | undefined {
  const own = turnModelFor(entry, model);
  if (own !== undefined) return own;
  return orchestratorTurnModel !== undefined && entry.id === orchestrator?.id
    ? model
    : undefined;
}

/**
 * Project the `llm.runMode` block onto the providers that actually exist.
 *
 * `llm.activeTextProvider` stays AUTHORITATIVE — `runMode.mode` is purely
 * additive. The effective mode is derived from which provider is active,
 * and a stored `fusion` is only honoured while the orchestrator (cloud)
 * leg is the active one and a worker (llama-server) leg exists:
 *
 * ```
 * derived   = kindOf(activeTextProvider) === "llama-server" ? "local" : "cloud"
 * effective = stored === "fusion" && bothLegs && active === orchestratorId
 *             ? "fusion" : derived
 * ```
 *
 * That rule keeps the two keys from ever contradicting each other: an
 * operator who switches provider by hand in Manage → LLM simply drops
 * out of fusion on the next read, with no reconciliation step and no
 * state that lies about what is running. Fusion therefore pins the
 * cloud provider as the fallback chain's primary and `resolveFallbackChain`
 * needs no changes of its own.
 *
 * A `subscription-cli` provider counts as cloud: it is not a
 * llama-server. It may still be picked as the worker leg; what that
 * costs (every task spends the subscription limit, and a CLI that does
 * not stream shows no live progress) is said at switch time by
 * `describeSubscriptionCliWorker`, not decided here.
 */
export function resolveRunMode(
  resolved: ResolvedLlmConfig,
  opts: ResolveRunModeOptions = {},
): ResolvedRunMode {
  const runMode = resolved.runMode;
  const fusion = runMode?.fusion;
  const stored = runMode?.mode ?? null;
  const byId = (id: string | undefined): LlmProviderConfigEntry | undefined =>
    id === undefined ? undefined : resolved.providers.find((p) => p.id === id);

  const active = byId(resolved.activeTextProvider);
  // An unresolvable active provider means a broken config; assume local
  // so a broken file can never silently start spending cloud tokens.
  const derived: RunModeName =
    active === undefined || isLocalKind(active) ? "local" : "cloud";

  const orchestrator =
    byId(fusion?.orchestratorProvider) ??
    (active !== undefined && !isLocalKind(active) ? active : undefined) ??
    resolved.providers.find((p) => !isLocalKind(p));
  // Local first, because that is what fusion is usually for — cloud
  // thinking, local bulk. But only as the DEFAULT: a pinned leg is
  // honoured whatever its kind, so an operator can run the orchestrator
  // locally and the workers in the cloud, or any other pairing their
  // use case calls for. The one thing a leg may not be is the other
  // leg: a fan-out to the model that is already doing the orchestrating
  // buys nothing and doubles the bill.
  const worker =
    byId(fusion?.workerProvider) ??
    resolved.providers.find(
      (p) => isLocalKind(p) && p.id !== orchestrator?.id,
    ) ??
    resolved.providers.find((p) => p.id !== orchestrator?.id);

  const orchestratorProviderId = orchestrator?.id ?? null;
  const workerProviderId = worker?.id ?? null;

  let effective: RunModeName = derived;
  let degraded: RunModeDegradation | null = null;
  if (stored === "fusion") {
    if (orchestratorProviderId === null) {
      degraded = { reason: "no-cloud-provider", requested: stored };
    } else if (workerProviderId === null) {
      // Two legs, two providers. Which kinds they are is the operator's
      // business; that there are two of them is not negotiable.
      degraded = { reason: "no-second-provider", requested: stored };
    } else if (resolved.activeTextProvider === orchestratorProviderId) {
      effective = "fusion";
    }
    // else: the operator switched the active provider by hand — report
    // `derived`. That is the non-contradiction rule working, not a
    // degradation, so nothing to warn about.
  } else if (stored === "cloud" && orchestratorProviderId === null) {
    degraded = { reason: "no-cloud-provider", requested: stored };
  }

  const primaryProviderId =
    (effective === "local" ? workerProviderId : orchestratorProviderId) ??
    resolved.activeTextProvider;

  // Models by role (ATO-943). A role's label follows the same chain as
  // the legs': the worker leg's own label when the role IS the worker
  // leg, else the entry's chat model (cloud) or `model` (local).
  // A foreign llama.cpp worker (ATO-1562) is never labelled with the
  // managed model: that names a model this machine holds, not the one
  // the other server loaded. Its own entry's `model` is the best guess
  // here; `fusion.delegate` replaces it with what `/props` says.
  // `local-llama` is the managed daemon's own entry whatever its URL
  // reads (in managed mode it is built from the daemon's port, not from
  // `localModels.url`), as the TUI composer already treats it.
  const workerIsForeign =
    worker !== undefined &&
    worker.id !== "local-llama" &&
    opts.localServerUrl !== undefined &&
    isForeignLlamaServer(worker, opts.localServerUrl);
  // Our own daemon serves `localModels.managed.modelId` whatever
  // `fusion.workerModel` says, so a stored pick that no longer matches it
  // (the model was changed with /model or in the desktop) is not shown
  // as the worker (ATO-1483): the label names the model that answers.
  const workerOnOurDaemon =
    worker !== undefined && isLocalKind(worker) && !workerIsForeign;
  const workerModelLabel =
    (workerOnOurDaemon ? opts.managedModelId ?? undefined : undefined) ??
    fusion?.workerModel ??
    (worker !== undefined && isLocalKind(worker)
      ? workerIsForeign
        ? (worker.model ?? null)
        : (opts.managedModelId ?? worker.model ?? null)
      : (worker?.defaultChatModel ?? worker?.model ?? null));
  // What each leg asks for on the wire (ATO-1560). The orchestrator's
  // model is applied to every request its unpinned turns send to that
  // provider (`fusionLinkModel`), so workers sharing the provider name
  // their own model, the entry's when nothing else is chosen.
  const orchestratorTurnModel = turnModelFor(orchestrator, fusion?.orchestratorModel);
  const workerTurnModel =
    turnModelFor(worker, workerModelLabel) ??
    (orchestratorTurnModel !== undefined && worker !== undefined && worker.id === orchestrator?.id
      ? (worker.defaultChatModel ?? worker.model)
      : undefined);
  const byRole: Partial<Record<FusionRole, FusionRoleModel>> = {};
  for (const role of FUSION_ROLES) {
    const entry = byId(fusion?.roles?.[role]);
    if (entry === undefined) continue;
    // A role's own model on a shared entry (`roleModels`): one provider
    // serving several roles, each with its model. Not on a llama-server
    // entry, which serves the model it loaded whatever the name says.
    const ownModel = isLocalKind(entry) ? undefined : fusion?.roleModels?.[role];
    const model =
      ownModel ??
      (entry.id === worker?.id
        ? workerModelLabel
        : entry.id === orchestrator?.id
          ? (fusion?.orchestratorModel ??
            entry.defaultChatModel ??
            entry.model ??
            null)
          : isLocalKind(entry)
            ? (entry.model ?? entry.defaultChatModel ?? null)
            : (entry.defaultChatModel ?? entry.model ?? null));
    const turnModel =
      ownModel === undefined
        ? entry.id === worker?.id
          ? workerTurnModel
          : turnModelFor(entry, model)
        : roleTurnModel(entry, ownModel, orchestrator, orchestratorTurnModel);
    byRole[role] = {
      providerId: entry.id,
      model,
      ...(turnModel === undefined ? {} : { turnModel }),
      local: isLocalKind(entry),
    };
  }
  const roles: FusionRoleModels | undefined =
    Object.keys(byRole).length === 0
      ? undefined
      : {
          byRole,
          mixLocalModels: fusion?.mixLocalModels === true,
          localLegProviderIds: [orchestrator, worker]
            .filter(
              (p): p is LlmProviderConfigEntry =>
                p !== undefined && isLocalKind(p),
            )
            .map((p) => p.id),
        };

  // The judge reads in a fresh context; any configured provider may be
  // it: the pinned judge, else the review role's model (ATO-943), else
  // the orchestrator leg.
  const reserve = byId(fusion?.control?.judgeStandby ?? fusion?.control?.advisorStandby);
  const reserveModel = reserve?.defaultChatModel ?? reserve?.model;
  const sideStandby = reserve?.id === "chatgpt-sub-2" &&
    !("enabled" in reserve && reserve.enabled===false) &&
    ["subscription-cli","subscription-oauth"].includes(reserve.kind) &&
    byId("claude-cli")?.kind === "subscription-cli" && reserveModel && /^gpt-[a-z0-9._-]+$/i.test(reserveModel)
      ? {providerId:reserve.id,model:reserveModel} : undefined;
  const pinnedJudge = byId(fusion?.judgeProvider);
  // Without its own pin the judge is the review role's model; when that
  // role names its own model (`roleModels.review`), the judge asks for it
  // too. Without one, the judge reads the entry as before.
  const reviewRole =
    pinnedJudge === undefined &&
    fusion?.roleModels?.review !== undefined &&
    byRole.review !== undefined &&
    !byRole.review.local
      ? byRole.review
      : undefined;
  const judgeEntry =
    pinnedJudge ??
    byId(fusion?.roles?.review) ??
    orchestrator;
  const judgeModel =
    judgeEntry === undefined
      ? null
      : reviewRole !== undefined
        ? reviewRole.model
        : ((judgeEntry.id === orchestrator?.id
            ? fusion?.orchestratorModel
            : undefined) ??
          judgeEntry.defaultChatModel ??
          judgeEntry.model ??
          null);
  const judgeTurnModel =
    reviewRole !== undefined ? reviewRole.turnModel : turnModelFor(judgeEntry, judgeModel);
  const judge =
    fusion?.judge !== "on" || judgeEntry === undefined
      ? null
      : {
          ...(fusion.judgeEvidence ? {evidence:fusion.judgeEvidence} : {}),
          providerId: judgeEntry.id,
          model: judgeModel,
          ...(judgeTurnModel === undefined ? {} : { turnModel: judgeTurnModel }),
        };

  // Escalation only ever goes to a provider the operator configured, and
  // never to the worker leg's own model (nothing would be gained). The
  // orchestrator leg is the default: it is the model already paid for.
  // One provider serving two models (the orchestrator on A, the workers
  // on B) still escalates, to A (ATO-1561).
  const escalationEntry =
    byId(fusion?.escalationProvider) ?? orchestrator ?? undefined;
  const escalationModel =
    escalationEntry === undefined
      ? null
      : ((escalationEntry.id === orchestrator?.id
          ? fusion?.orchestratorModel
          : undefined) ??
        escalationEntry.defaultChatModel ??
        escalationEntry.model ??
        null);
  const escalationTurnModel = turnModelFor(escalationEntry, escalationModel);
  const escalationIsWorkerLeg =
    escalationEntry !== undefined &&
    escalationEntry.id === workerProviderId &&
    (isLocalKind(escalationEntry) || escalationModel === workerModelLabel);
  let escalation: FusionEscalationTarget | null =
    escalationEntry === undefined || escalationIsWorkerLeg
      ? null
      : {
          providerId: escalationEntry.id,
          model: escalationModel,
          ...(escalationTurnModel === undefined ? {} : { turnModel: escalationTurnModel }),
          auto: fusion?.escalation === "advisor",
          ...(fusion?.escalationTriggers === undefined ? {} : { triggers: fusion.escalationTriggers }),
          replace: fusion?.escalationReplace === true,
          maxUsd: fusion?.escalationMaxUsd ?? DEFAULT_FUSION_ESCALATION_MAX_USD,
        };

  const chain = fusion?.escalationChain;
  if (chain?.enabled) {
    const first = chain.stages[0];
    const unpricedSubscriptions = resolved.providers.filter(p =>
      p.kind === "subscription-cli" || p.kind === "subscription-oauth").map(p => p.id);
    escalation = {
      providerId: first.providerId, model: first.model, turnModel: first.model,
      auto: fusion?.escalation === "advisor", replace: false, chain,
      ...(!fusion?.turnBudgetUsd ? { unpricedSubscriptions } : {}),
      ...(fusion?.escalationTriggers === undefined ? {} : { triggers: fusion.escalationTriggers }),
      maxUsd: fusion?.escalationMaxUsd ?? DEFAULT_FUSION_ESCALATION_MAX_USD,
    };
  }

  // Auto-place goes only where the operator pointed it (ATO-2813): no
  // fallback to the escalation model, a role or the orchestrator.
  const autoPlaceEntry = byId(fusion?.autoPlaceProvider);
  const autoPlaceModel =
    autoPlaceEntry === undefined
      ? null
      : (autoPlaceEntry.defaultChatModel ?? autoPlaceEntry.model ?? null);
  const autoPlaceTurnModel = turnModelFor(autoPlaceEntry, autoPlaceModel);
  const autoPlaceIsWorkerLeg =
    autoPlaceEntry !== undefined &&
    autoPlaceEntry.id === workerProviderId &&
    (isLocalKind(autoPlaceEntry) || autoPlaceModel === workerModelLabel);
  const autoPlace =
    fusion?.autoPlace !== true
      ? undefined
      : {
          target:
            autoPlaceEntry === undefined || autoPlaceIsWorkerLeg
              ? null
              : {
                  providerId: autoPlaceEntry.id,
                  model: autoPlaceModel,
                  ...(autoPlaceTurnModel === undefined ? {} : { turnModel: autoPlaceTurnModel }),
                },
        };

  return {
    stored,
    effective,
    orchestratorProviderId,
    orchestratorModel:
      fusion?.orchestratorModel ??
      orchestrator?.defaultChatModel ??
      orchestrator?.model ??
      null,
    ...(orchestratorTurnModel === undefined ? {} : { orchestratorTurnModel }),
    workerProviderId,
    // `managedModelId` is the model the LOCAL daemon serves, so it only
    // describes the worker leg while that leg is the local one. With the
    // legs swapped it is the name of an idle model on this machine, and
    // every surface that shows it — the composer strip, the LLM pane —
    // would be naming a model that runs nothing.
    workerModel: workerModelLabel,
    ...(workerTurnModel === undefined ? {} : { workerTurnModel }),
    ...(fusion?.workerModel === undefined ? {} : { workerModelPinned: true as const }),
    workers: fusion?.workers ?? DEFAULT_FUSION_WORKERS,
    ...(sideStandby ? {sideStandby} : {}),
    ...(fusion?.control ? {control: fusion.control} : {}),
    cloudWorkers: fusion?.cloudWorkers ?? DEFAULT_FUSION_CLOUD_WORKERS,
    ...(fusion?.workerReasoning === undefined
      ? {}
      : { workerReasoning: fusion.workerReasoning }),
    ...(fusion?.workerMaxOutputTokens === undefined
      ? {}
      : { workerMaxOutputTokens: fusion.workerMaxOutputTokens }),
    workersPinned: fusion?.workers !== undefined,
    workerMaxSteps: fusion?.workerMaxSteps ?? DEFAULT_FUSION_WORKER_MAX_STEPS,
    workerTimeoutMs:
      fusion?.workerTimeoutMs ?? DEFAULT_FUSION_WORKER_TIMEOUT_MS,
    escalation,
    judge,
    ...(roles === undefined ? {} : { roles }),
    ...(autoPlace === undefined ? {} : { autoPlace }),
    ...(fusion?.autoReplan !== undefined && fusion.autoReplan > 0
      ? { autoReplan: fusion.autoReplan }
      : {}),
    ...(fusion?.isolation === "worktree" ? { isolation: "worktree" as const } : {}),
    ...resolveTaskTree(fusion?.taskTree),
    ...(fusion?.turnBudgetUsd !== undefined && fusion.turnBudgetUsd > 0
      ? { turnBudgetUsd: fusion.turnBudgetUsd }
      : {}),
    ...(fusion?.turnTimeBudgetMs !== undefined && fusion.turnTimeBudgetMs > 0
      ? { turnTimeBudgetMs: fusion.turnTimeBudgetMs }
      : {}),
    ...countCap("maxRoundsPerTurn", fusion?.maxRoundsPerTurn, DEFAULT_FUSION_MAX_ROUNDS_PER_TURN),
    ...countCap("maxTasksPerTurn", fusion?.maxTasksPerTurn, DEFAULT_FUSION_MAX_TASKS_PER_TURN),
    primaryProviderId,
    degraded,
  };
}

/** The task tree's resolved limits, or nothing when it is off (ATO-940). */
function resolveTaskTree(
  tree: { enabled?: boolean; maxDepth?: number; maxNodes?: number } | undefined,
): { taskTree?: { maxDepth: number; maxNodes: number } } {
  if (tree?.enabled !== true) return {};
  const maxDepth = Math.min(
    FUSION_TASK_TREE_MAX_DEPTH,
    Math.max(1, tree.maxDepth ?? DEFAULT_FUSION_TASK_TREE_DEPTH),
  );
  if (maxDepth < 2) return {};
  return {
    taskTree: {
      maxDepth,
      maxNodes: Math.max(1, tree.maxNodes ?? DEFAULT_FUSION_TASK_TREE_MAX_NODES),
    },
  };
}

/** A count cap as resolved: the configured value, else the default; `0` is off. */
function countCap<K extends "maxRoundsPerTurn" | "maxTasksPerTurn">(
  key: K,
  configured: number | undefined,
  fallback: number,
): Partial<Record<K, number>> {
  const value = configured ?? fallback;
  return value > 0 ? ({ [key]: value } as Partial<Record<K, number>>) : {};
}
