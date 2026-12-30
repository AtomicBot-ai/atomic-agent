import type { AtomicAgentConfig } from "../../config/index.js";
import { getConfig } from "../../config/index.js";
import type { AgentLoop } from "../../agent/agent-loop.js";
import type { AgentLoopEvent, RunTurnResult } from "../../agent/agent-contract.js";
import type { LlmStreamParams } from "../../agent/step/step-contract.js";
import { memoryReadOnlyToolFilter } from "../../agent/tool-resource-class.js";
import { promptOnlyToolFilter } from "../../agent/step/prompt-only-tool-filter.js";
import type { CompletionResult } from "../../llm/llama-server-client.js";
import type { ReasoningEffort } from "../../llm/provider/completion-types.js";
import type { SlotManager } from "../../llm/slot-manager.js";
import type { ProviderRegistry } from "../../llm/provider/index.js";
import { resolveLlmConfig } from "../../llm/provider/index.js";
import type { ProviderFallbackChain } from "../../llm/fallback/index.js";
import type { TurnPrimaryPins } from "../turn-primary-pins.js";
import { pickTurnEndLlmStamp, readStoredLlmStamp } from "./turn-end-llm-stamp.js";
import { INTERRUPTED_TURN_ENDING, type SessionStore } from "../../session/session-store.js";
import { isIncognitoSession, readFusionWorkerMeta, SESSION_LLM_METADATA_KEY, SESSION_ROUTE_METADATA_KEY, readSessionRoute, resolveTurnRoute, SESSION_TITLE_METADATA_KEY, SESSION_TITLE_TIMEOUT_MS, generateSessionTitle, readSessionTitle, shouldNameSession, type SessionLlmStamp, type SessionState } from "../../session/index.js";
import { renderRouteChangeNote } from "../../prompt/route-change-note.js";
import { applySessionProject, type SessionProject } from "../../session/session-project.js";
import { surfaceTurnError } from "../../session/disk-full-turn-error.js";
import { previousReplyText, workerRequestRecord } from "../../prompt/request-section.js";
import { pickOriginalRequest } from "../../tools/fusion/index.js";
import type { ToolRole } from "../../tools/tool-roles.js";
import { currentBrowserScope, endBrowserWorker, isAttendedTurn, runInBrowserScope } from "../../tools/browser/browser-run-scope.js";
import type { ShellJobRegistry } from "../../tools/os/shell/shell-jobs.js";
import { captureMessageSent, type AnalyticsStateStore, type LocalEngine, type TurnUsageMeter } from "../../analytics/index.js";
import { countTurnToolCalls } from "../../analytics/index.js";
import type { SessionUsageLedger } from "../../session/usage-meter.js";
import { providerIdIsLlamaServer } from "../../llm/provider/registry/active-text-provider.js";
import { perTurnModelRefusal } from "../per-turn-model.js";
import type { StructuredLogger } from "../../tracing/structured-logger.js";
import type { AgentMetrics } from "../../tracing/agent-metrics.js";
import { wakeReasonSource, type TurnController, type TurnEventHook, type TurnOrigin } from "../turn-controller.js";
import { cancelFieldsFor, createTurnCancelPhaseWatch } from "./turn-cancel-phase.js";
import { createTurnErrorCategoryWatch, errorCategoryFieldsFor, thrownTurnOutcome } from "./turn-error-category.js";
import type { SteeringInbox } from "../steering-inbox.js";
import { TurnsInFlight } from "../turns-in-flight.js";
import { checkpointState, turnProgressFor, type TurnCheckpointOptions } from "../turn-checkpoints.js";
import type { TurnProgress } from "../../session/turn-progress.js";
import type { createRuntimeTraces } from "./runtime-traces.js";
import type { createRuntimeObservability } from "./runtime-observability.js";
import type { RuntimeAppSession } from "./runtime-app-session.js";
import type { RuntimeProviders } from "./runtime-inference.js";
import { captureModelModePolicy, resolveModelMode, type ModelModePolicy } from "../../llm/model-mode.js";
import type { GoalSpec, GoalState } from "../../agent/goal/index.js";
import { createRuntimeGoalRunner } from "./runtime-goal.js";
import { createNextStepSuggester } from "./runtime-next-step.js";
import type { createExperienceReviewer } from "./runtime-experience-review.js";
import { routeTurnProvider } from "./runtime-turn-router.js";
import { localFirstSessionSize } from "./local-first-fit.js";
import { localFirstTurnPolicy, type LocalFirstEscalation, type LocalFirstTurnPolicy } from "./local-first-escalation.js";
import { armIdlePrompt, continueOnStopHooks, startTurnHooks, subagentStopHooks } from "./runtime-session-hooks.js";
import type { SessionHookEngine } from "../../hooks/session-hook-engine.js";
import type { PluginMonitorStarter } from "./runtime-plugin-monitors.js";
import { answerChannelForOrigin, type AnswerChannel } from "../../prompt/answer-style.js";
import { surfaceShowsQuestions, withAskUserVisibility } from "../../tools/conversation/ask-user-surface.js";
import { withBoardCardVisibility } from "../../tools/tasks/board-card-visibility.js";

export function prepareRuntimeTurnState() {
  /**
   * In-flight session-naming calls, so teardown can cut them.
   *
   * `nameSession` is fired as a bare `void` at the end of a turn and
   * only reads and writes the session store once its completion comes
   * back — up to `SESSION_TITLE_TIMEOUT_MS` later. `shutdown` closes
   * that store, so a call still in flight is the reflection race again:
   * aborting here settles the completion instead of leaving a side-call
   * slot and an HTTP read outstanding while the runtime goes away.
   *
   * The abort is not what keeps the store write safe — an abort a
   * provider ignores would still let the continuation run. That is
   * `shutdownCalled`'s job, checked on both sides of the completion.
   */
  const pendingSessionNamings = new Set<AbortController>();
  /**
   * The turns `executeTurn` is running, so `shutdown` can let the ones
   * their hosts stopped write their own end before the session store
   * closes (`TurnsInFlight`).
   */
  const turnsInFlight = new TurnsInFlight();

  return { pendingSessionNamings, turnsInFlight };
}

export type RuntimeTurnState = ReturnType<typeof prepareRuntimeTurnState>;

type RuntimeTraces = ReturnType<typeof createRuntimeTraces>;

export interface RuntimeTurnDependencies {
  sessions: {
    operations?: Pick<import("../../tools/tool-registry.js").ToolRegistry,"beginDurableTurn"|"checkpointOperations"|"endDurableTurn">;
    sessionStore: Pick<SessionStore, "save" | "load" | "beginTurn" | "releaseTurn" | "finishTurn" | "checkpointTurn">;
    turnContext: RuntimeTraces["turnContext"];
    turnRequests: Map<string, string>;
    /**
     * The agent's reply before the message that started each running
     * turn, for the input guard (ATO-860). Omitted (tests, embedders):
     * nothing is recorded and only the user's own words lift it.
     */
    turnPreviousReplies?: Map<string, string>;
    /**
     * Sessions whose running turn cannot show an `ask_user` card
     * (ATO-489): the tool answers there at once. Omitted (tests,
     * embedders): nothing is recorded and the tool is only hidden.
     */
    turnsWithoutQuestions?: Set<string>;
  };
  execution: {
    loop: Pick<AgentLoop, "runTurn">;
    turnController: Pick<TurnController, "enqueue">;
    steeringInbox: Pick<SteeringInbox, "push">;
    shellJobs: Pick<ShellJobRegistry, "endSession" | "endTurn">;
    slotManager: Pick<SlotManager, "sideCallSlotId" | "release">;
    llmComplete: (params: LlmStreamParams) => Promise<CompletionResult>;
  };
  inference: {
    providerRegistry: Pick<ProviderRegistry, "getProvider" | "activeText">;
    resolveActiveLlmSlice: RuntimeProviders["resolveActiveLlmSlice"];
    resolveCurrentRunMode: RuntimeProviders["resolveCurrentRunMode"];
    resolveRouteVision: RuntimeProviders["resolveRouteVision"];
    resolveActiveModelName: RuntimeProviders["resolveActiveModelName"];
    fallbackChain: Pick<ProviderFallbackChain, "standingOverrideFor" | "setTurnPrimary">
      & Partial<Pick<ProviderFallbackChain, "turnHeadCoolingDown">>;
    /**
     * Pins each unpinned turn to the provider and model it started on
     * (ATO-3920). Omitted (tests, embedders): turns follow the live one.
     */
    turnPrimaryPins?: Pick<TurnPrimaryPins, "begin">;
    /**
     * The window a local link builds its prompt against, for the
     * local-first size check (ATO-2537); null when not known yet.
     * Omitted (tests, embedders): the check is skipped.
     */
    resolveLocalContextWindow?: (providerId: string) => number | null;
    /**
     * The cloud part of a local-first turn (ATO-2434): weak-answer
     * escalation and its spend ceilings. Omitted (tests, embedders): none.
     */
    localFirst?: {
      escalation: Pick<LocalFirstEscalation, "begin" | "end">;
      /** Today's spend so far, USD (`DailySpendStore.peek`). */
      todaySpendUsd: () => number;
    };
  };
  traces: Pick<RuntimeTraces, "ensureRecorder" | "pinSession" | "readContextUsage" | "clearContextUsage" | "releaseSession">;
  telemetry: {
    observability: Pick<ReturnType<typeof createRuntimeObservability>, "getAnalytics"> & {
      /** ATO-4755: counts a TUI turn and its outcome for `app_closed`. */
      appSession?: Pick<RuntimeAppSession, "beginTurn">;
    };
    analyticsStateStore: AnalyticsStateStore;
    turnUsageMeter: TurnUsageMeter;
    /** Session spend and account limits (ATO-569); absent in narrow test rigs. */
    sessionUsage?: SessionUsageLedger;
    /** Turn counts and durations (ATO-646); absent in narrow test rigs. */
    metrics?: Pick<AgentMetrics, "recordTurn">;
  };
  state: RuntimeTurnState;
  /**
   * Session-scoped event sink for events that land after the turn ended
   * (bootstrap's `emitAgentLoopEventFor`): the next-step suggestion
   * (ATO-1093). Omitted (tests, embedders): the suggestion is only stored.
   */
  emitEvent?: (sessionId: string, event: AgentLoopEvent) => void;
  /**
   * Self-learning after a long turn (ATO-67,
   * `runtime-experience-review.ts`). Omitted (tests, embedders): no review.
   */
  experienceReview?: Pick<ReturnType<typeof createExperienceReviewer>, "maybeReview">;
  /** SessionStart / UserPromptSubmit / Stop hooks (ATO-2198), SubagentStop / SessionEnd (ATO-2462). Absent: none run. */
  sessionHooks?: Pick<SessionHookEngine, "beforeTurn" | "afterTurn"> & Partial<Pick<SessionHookEngine, "afterSubagentTurn" | "endSession" | "turnIdle">>;
  /** Plugin monitors start with a session's turn (ATO-2438). Absent: none start. */
  pluginMonitors?: PluginMonitorStarter;
  /**
   * `isStopping` (ATO-1688): the host has begun to stop. Omitted, the
   * shutdown itself is the only sign (`isShutdown`).
   */
  lifecycle: { isShutdown(): boolean; isStopping?(): boolean };
  logger: StructuredLogger;
}

export function createRuntimeTurnService(
  config: AtomicAgentConfig,
  deps: RuntimeTurnDependencies,
) {
  const { sessionStore, turnContext, turnRequests, turnPreviousReplies, turnsWithoutQuestions } = deps.sessions;
  const { loop, turnController, steeringInbox, shellJobs, slotManager, llmComplete } = deps.execution;
  const { providerRegistry, resolveActiveLlmSlice, resolveCurrentRunMode, resolveRouteVision, resolveActiveModelName, fallbackChain } = deps.inference;
  const { traces, lifecycle, logger } = deps;
  const { ensureRecorder } = traces;
  const { observability, analyticsStateStore, turnUsageMeter, sessionUsage } = deps.telemetry;
  const { pendingSessionNamings, turnsInFlight } = deps.state;
  // Owned by this runtime, bounded by active turns; workers share their parent's snapshot.
  const turnModelModes = new Map<string, ModelModePolicy>();
  /**
   * The loop-side budget for one turn. An explicit `maxSteps` from a
   * caller (a durable task that pins its own budget, `run --max-steps`)
   * is a *ceiling* that caller chose — honour it as one. Absent that,
   * the config value is the leg length and `agent.task.*` supplies the
   * ceiling, so an ordinary turn runs the task to completion instead of
   * stopping at the first checkpoint. The provider pin and the duration
   * ceiling ride along unchanged.
   */
  const buildLoopTurnBudget = (runOptions: {
    maxSteps?: number;
    signal?: AbortSignal;
    providerId?: string;
    model?: string;
    taskMaxDurationMs?: number;
    taskMaxCostUsd?: number;
    taskMaxCostSetting?: string;
    toolFilter?: (name: string) => boolean;
    memoryReadOnly?: boolean;
    toolRole?: ToolRole;
    fusionReceipt?: { due: boolean; mode?: "result"; notice?: string };
    reasoningEffort?: ReasoningEffort;
    reasoningOverride?: ReasoningEffort;
    maxOutputTokens?: number;
    interactive?: boolean;
  }) => ({
    // A person is watching this chat: a model that runs out of memory
    // is restarted only after they say so (ATO-334).
    ...(runOptions.interactive === true ? { localOutOfMemory: "ask" as const } : {}),
    ...(runOptions.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: runOptions.reasoningEffort }),
    ...(runOptions.reasoningOverride === undefined
      ? {}
      : { reasoningOverride: runOptions.reasoningOverride }),
    ...(runOptions.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: runOptions.maxOutputTokens }),
    maxSteps: Math.min(
      config.agent.maxSteps,
      runOptions.maxSteps ?? config.agent.maxSteps,
    ),
    ...(runOptions.maxSteps === undefined
      ? {}
      : { taskMaxSteps: runOptions.maxSteps }),
    ...(runOptions.taskMaxDurationMs === undefined
      ? {}
      : { taskMaxDurationMs: runOptions.taskMaxDurationMs }),
    ...(runOptions.taskMaxCostUsd === undefined
      ? {}
      : { taskMaxCostUsd: runOptions.taskMaxCostUsd }),
    ...(runOptions.taskMaxCostSetting === undefined
      ? {}
      : { taskMaxCostSetting: runOptions.taskMaxCostSetting }),
    ...(runOptions.providerId === undefined
      ? {}
      : { providerId: runOptions.providerId }),
    ...(runOptions.providerId === undefined || runOptions.model === undefined
      ? {}
      : { model: runOptions.model }),
    // A read-only-memory turn (`skill eval`) also loses the memory write
    // tools; the loop skips reflection and the lesson bump for it.
    ...(runOptions.memoryReadOnly === true
      ? { memoryReadOnly: true, toolFilter: memoryReadOnlyToolFilter(runOptions.toolFilter) }
      : runOptions.toolFilter === undefined
        ? {}
        : { toolFilter: runOptions.toolFilter }),
    ...(runOptions.fusionReceipt ? {fusionReceipt:runOptions.fusionReceipt} : {}),
    ...(runOptions.toolRole === undefined
      ? {}
      : { toolRole: runOptions.toolRole }),
    signal: runOptions.signal ?? new AbortController().signal,
  });

  /**
   * A pinned turn must land on the provider it names. The registry is
   * the authority; an id it does not hold would otherwise degrade to the
   * active provider inside `resolveActiveLlmSlice` — for a fusion worker
   * that means silently running on the cloud leg.
   */
  const assertKnownProvider = (providerId: string | undefined, model?: string, origin?: TurnOrigin): void => {
    if (providerId === undefined) {
      if (model !== undefined) {
        throw new Error("a per-turn model needs the provider it runs on (providerId)");
      }
      return;
    }
    if (!providerRegistry.getProvider(providerId)) {
      throw new Error(
        `cannot pin turn to llm provider "${providerId}": not configured`,
      );
    }
    if (model === undefined) return;
    // ATO-1148: a project's own model is a cloud choice. A local model
    // is one per agent (one server, one loaded GGUF), so a per-turn
    // model on a local link is refused rather than silently ignored.
    // A Fusion turn's role model may be on LM Studio / Ollama (ATO-1560).
    const refusal = perTurnModelRefusal(
      resolveLlmConfig(getConfig()),
      providerId,
      model,
      origin === "fusion" || origin === "subagent" ? { localServer: "allow" } : {},
    );
    if (refusal !== null) throw new Error(refusal);
  };

  /**
   * Ask the model for a short name and store it on the session.
   *
   * Re-reads and re-saves through the store rather than writing the
   * `finished` object it was handed: the call takes a second or two and
   * the next turn may already have saved over it, so the read-modify-
   * write has to happen when the answer arrives, not before.
   */
  const nameSession = async (state: SessionState): Promise<void> => {
    // A turn can finish *during* teardown — `shutdown` aborts the set
    // below and then awaits channel/MCP/browser teardown before the
    // stores close, and a turn completing in that window would register
    // a fresh controller into a set nothing will visit again. Naming a
    // session a quit is already discarding buys nothing, so don't start.
    if (lifecycle.isShutdown()) return;
    // Its own deadline: the turn is over, nothing is waiting on this,
    // and a naming call that hangs must not hold a slot for the next
    // turn to queue behind.
    const abort = new AbortController();
    const timer = setTimeout(
      () => abort.abort(),
      SESSION_TITLE_TIMEOUT_MS,
    ).unref?.();
    void timer;
    // Teardown's handle on this call, dropped again below so a quit
    // after the call has settled aborts nothing.
    pendingSessionNamings.add(abort);
    try {
      const title = await generateSessionTitle(state, {
        complete: async (params) => {
          const result = await llmComplete({
            ...params,
            signal: abort.signal,
          });
          return { content: result.content, ...(result.toolCalls ? { toolCalls: result.toolCalls } : {}) };
        },
        slotId: () => slotManager.sideCallSlotId(),
        // Which wire shape this call has to take. A cloud link answers a
        // bare prompt with an empty `content`, so the title has to be
        // asked for the way every other sub-call asks.
        toolTransport: resolveActiveLlmSlice().transport,
        serverTemplate: getConfig().localModels.useServerTemplate !== "off",
        onError: (err: unknown) =>
          logger.debug("session naming failed", {
            sessionId: state.id,
            error: err instanceof Error ? err.message : String(err),
          }),
      });
      if (title === null) return;
      // Teardown started while the completion was in flight: the store
      // below is closing, and a name is not worth a write into a runtime
      // that is going away. Keyed on teardown, not on `abort.signal`,
      // because the signal also carries the 20 s deadline — and that
      // deadline exists only to stop a hung call holding a side-call
      // slot, not to veto a title that did arrive. Nothing awaits
      // between here and the save, so the store cannot close under it.
      if (lifecycle.isShutdown()) return;
      const current = sessionStore.load(state.id) ?? state;
      // Lost the race, or someone named it in between: the first name
      // wins, because a label the operator has already navigated by must
      // not move.
      if (readSessionTitle(current.metadata) !== null) return;
      sessionStore.save({
        ...current,
        metadata: {
          ...current.metadata,
          [SESSION_TITLE_METADATA_KEY]: title,
        },
      });
    } catch (err) {
      // `executeTurn` fires this as a bare `void`, so a throw out of the
      // read-modify-write is an unhandled rejection — reported as a
      // crash. Losing the teardown race by a tick is the known one
      // (`TypeError: The database connection is not open`), but naming
      // is a nicety either way: log it and leave the session showing
      // its first prompt.
      logger.warn("session naming failed to store the title", {
        sessionId: state.id,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      pendingSessionNamings.delete(abort);
    }
  };

  // Next-step suggestion (ATO-1093): the namer's path, off unless
  // `tui.nextStepSuggestions` turns it on. Shares the namer's teardown set.
  const nextStep = createNextStepSuggester({
    getConfig,
    sessionStore,
    llmComplete,
    slotManager,
    resolveTransport: () => resolveActiveLlmSlice().transport,
    pending: pendingSessionNamings,
    isShutdown: () => lifecycle.isShutdown(),
    ...(deps.emitEvent ? { emitEvent: deps.emitEvent } : {}),
    logger,
  });

  /**
   * Mark the session's row `running` for the turn about to run, so the
   * store says what is happening while it happens and a turn cut off by
   * a kill or a crash is recognised at the next boot
   * (`SessionStore.beginTurn`). Bookkeeping only: a mark that cannot be
   * written must not stop the turn.
   */
  const markTurnRunning = (sessionId: string, progress: TurnProgress): void => {
    try {
      sessionStore.beginTurn(sessionId, progress.startedAt, progress);
    } catch (err) {
      logger.warn("could not mark the session running", {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  /**
   * One completed step's checkpoint (ATO-1109): the transcript so far and
   * the turn's progress, in one row write. Bookkeeping like the mark: a
   * write that fails is logged and the turn goes on.
   */
  const checkpointStep = (session: SessionState, progress: TurnProgress): void => {
    try {
      sessionStore.checkpointTurn(checkpointState(session, progress.updatedAt), progress);
      deps.sessions.operations?.checkpointOperations(session.id);
    } catch (err) {
      logger.warn("could not checkpoint the turn's step", {
        sessionId: session.id,
        stepIndex: progress.lastStepIndex,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  /**
   * ATO-1688: the host is stopping (`serve` told by a quit or a restart):
   * a chat turn cancelled now was cut off, not stopped by a person. Not a
   * durable task's turn (`checkpoint.taskId`): the task runner runs that
   * again by itself, and a Continue on its chat would have nothing to
   * continue (`interruptedChatTurn`). A host that only calls `shutdown`
   * (the TUI, which stops its own turn first) keeps the turn's own end.
   */
  const cutOffByStop = (runOptions: { checkpoint?: { taskId?: string } }): boolean =>
    lifecycle.isStopping?.() === true && runOptions.checkpoint?.taskId === undefined;

  /**
   * ATO-1688: a turn that ends `cancelled` while the host stops was cut
   * off by it, and ends the way the shutdown's stand-in and the boot
   * sweep end one (`INTERRUPTED_TURN_ENDING`): the chat then says its
   * reply was cut off and offers to continue it (ATO-448), rather than
   * reading as a person's Stop. Its transcript so far is kept as the
   * turn wrote it.
   */
  const endedByStop = (
    finished: SessionState,
    runOptions: { checkpoint?: { taskId?: string } },
  ): SessionState =>
    finished.status === "cancelled" && cutOffByStop(runOptions)
      ? { ...finished, lastError: INTERRUPTED_TURN_ENDING.lastError ?? null }
      : finished;

  /**
   * End a turn that has no state to save — it threw — on the status it
   * actually ended with: `cancelled` when it had been told to stop (an
   * abort can surface as any error), `failed` with the error otherwise.
   * The transcript stays what it was before the turn (`session`); there
   * is nothing truer to put there. A cancel puts back the `lastError`
   * the session had before the turn, which a shutdown's stand-in may
   * have overwritten meanwhile; one cancelled by the host stopping
   * (ATO-1688) ends as interrupted, as that stand-in says.
   */
  const releaseThrownTurn = (
    session: SessionState,
    err: unknown,
    signal: AbortSignal | undefined,
    cutOff = false,
  ): void => {
    try {
      sessionStore.releaseTurn(
        session.id,
        signal?.aborted === true
          ? cutOff
            ? INTERRUPTED_TURN_ENDING
            : { status: "cancelled", lastError: session.lastError }
          : {
              status: "failed",
              lastError: err instanceof Error ? err.message : String(err),
            },
      );
    } catch (releaseErr) {
      logger.warn("could not record how a turn ended", {
        sessionId: session.id,
        error:
          releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
      });
    }
  };

  const executeTurn = async (
    session: SessionState,
    userMessage: string,
    runOptions: {
      maxSteps?: number;
      signal?: AbortSignal;
      providerId?: string;
      /** The pinned cloud provider's model for this turn only (ATO-1148). */
      model?: string;
      taskMaxDurationMs?: number;
      taskMaxCostUsd?: number;
      toolFilter?: (name: string) => boolean;
      /** See `RunTurnOptions.memoryReadOnly` (a `skill eval` run). */
      memoryReadOnly?: boolean;
      toolRole?: ToolRole;
      fusionReceipt?: { due: boolean; mode?: "result"; notice?: string };
      reasoningEffort?: ReasoningEffort;
      reasoningOverride?: ReasoningEffort;
      maxOutputTokens?: number;
      interactive?: boolean;
      /** What the turn's progress marker records beyond the message (ATO-1109). */
      checkpoint?: TurnCheckpointOptions;
      /** Where the turn came in; picks the reply's `### answer-style`. */
      origin?: TurnOrigin;
      /**
       * The reply's surface when the origin cannot tell it: an HTTP
       * extensions client is the desktop app. Wins over `origin`.
       */
      answerChannel?: AnswerChannel;
      /**
       * The client declared whether it can show a question card
       * (`ask_user`, ATO-489). Absent: decided from origin and channel.
       */
      questions?: boolean;
    } = {},
  ): Promise<RunTurnResult> => {
    assertKnownProvider(runOptions.providerId, runOptions.model, runOptions.origin);
    // A fusion worker session is throwaway: no recorder, no trace pin, no
    // memory, and — at the end — no save. The parent session's turn
    // owns the durable record of what the worker did.
    const worker = readFusionWorkerMeta(session.metadata);
    const modelModePolicy = (worker ? turnModelModes.get(worker.parentSessionId) : undefined)
      ?? captureModelModePolicy(resolveLlmConfig(getConfig()), resolveActiveModelName);
    logger.debug("model mode selected for turn", {
      sessionId: session.id,
      ...resolveModelMode(modelModePolicy, runOptions.providerId),
    });
    if (worker) {
      return turnContext.run({ sessionId: session.id }, async () => {
        try {
          // The worker's request is its brief: the operator's words sit
          // in its ORIGINAL REQUEST block, which is what the input guard
          // reads (`requestWords`). A brief without the block carries
          // none, so it is recorded as names only: the orchestrator's
          // words never stand for the user agreeing (ATO-860).
          turnRequests.set(session.id, workerRequestRecord(userMessage));
          // The question a yes in that block answers was the parent's.
          const parentReply = turnPreviousReplies?.get(worker.parentSessionId);
          if (parentReply !== undefined) {
            turnPreviousReplies?.set(session.id, parentReply);
          }
          // The browser treats a worker like the turn that fanned it out:
          // a window when someone watches that chat (ATO-959). It browses
          // in tabs of its own (ATO-961).
          const browserScope = {
            sessionId: session.id,
            attended: currentBrowserScope()?.attended ?? false,
            workerOf: worker.parentSessionId,
          };
          const runWorker = (state: SessionState, message: string) => runInBrowserScope(browserScope, () => loop.runTurn(state, {
            userMessage: message,
            modelModePolicy,
            ephemeral: true,
            ...buildLoopTurnBudget(runOptions),
          }));
          // A SubagentStop hook may keep the worker going (ATO-2462).
          return await continueOnStopHooks(
            subagentStopHooks(deps.sessionHooks, worker.parentSessionId, runOptions.origin),
            await runWorker(session, userMessage),
            runOptions.signal,
            runWorker,
          );
        } finally {
          turnRequests.delete(session.id);
          turnPreviousReplies?.delete(session.id);
          // The prompt_captured hook still records the worker's window
          // occupancy under its id; nothing persists it, so drop it.
          traces.clearContextUsage(session.id);
          // A worker's turn is its whole life: nothing waits on its jobs.
          shellJobs.endSession(session.id);
          // A throwaway worker must not keep its server slot pinned.
          slotManager.release(session.id);
          // Nor its browser tabs (ATO-961).
          endBrowserWorker(session.id);
        }
      });
    }
    // ATO-2198: SessionStart and UserPromptSubmit hooks, before the turn
    // writes anything, so a refused prompt (it throws) leaves no trace.
    // A subagent's turn is not a prompt the user submitted (Claude Code
    // gives those SubagentStop, not Stop), so it runs none of them.
    const sessionHooks = runOptions.origin === "subagent" || runOptions.origin === "fusion"
      ? null
      : deps.sessionHooks ?? null;
    const hookContext = await startTurnHooks(sessionHooks, session, userMessage, runOptions.signal);
    // ATO-2438: same rule as the hooks, so a refused prompt starts nothing and workers start none.
    if (runOptions.origin !== "subagent" && runOptions.origin !== "fusion") deps.pluginMonitors?.startFor(session);
    // The model router (ATO-483), once per turn and before anything reads
    // the route: a rule's provider goes first in this session's fallback
    // chain for the turn, so every step starts on it and a failure falls
    // over to the next `llm.fallback` link. Off by default; silent under
    // the local run mode, Fusion or a turn that is already pinned. Set
    // every turn (null when nothing routed), so a turn that threw before
    // its `finally` cannot leave its head on the next one.
    // ATO-2434: a local-first head gets the cloud allowance below and a
    // weak-answer watch; a stale watch from a turn that threw is dropped.
    const localFirst = deps.inference.localFirst;
    localFirst?.escalation.end(session.id);
    let localFirstPolicy: LocalFirstTurnPolicy | null = null;
    const routedProviderId = routeTurnProvider({
      config: getConfig(),
      userMessage,
      workingDir: session.workingDir,
      pinnedProviderId: runOptions.providerId,
      runMode: resolveCurrentRunMode(),
      isRegistered: (id) => providerRegistry.getProvider(id) !== undefined,
      logger,
      sessionId: session.id,
      sessionSize: localFirstSessionSize(
        traces.readContextUsage(session.id) ?? session.contextUsage,
        userMessage,
      ),
      ...(deps.inference.resolveLocalContextWindow !== undefined
        ? { localContextWindow: deps.inference.resolveLocalContextWindow }
        : {}),
      isCoolingDown: (id) => fallbackChain.turnHeadCoolingDown?.(session.id, id) ?? false,
      onLocalFirstHead: (headId) => {
        localFirstPolicy = localFirstTurnPolicy({
          fallback: getConfig().llm?.fallback,
          todayUsd: localFirst?.todaySpendUsd(),
          taskMaxCostUsd: runOptions.taskMaxCostUsd ?? getConfig().agent.task.maxCostUsd,
        });
        if (localFirstPolicy.escalate) localFirst?.escalation.begin(session.id, headId);
      },
    });
    if (runOptions.providerId === undefined) {
      fallbackChain.setTurnPrimary(session.id, routedProviderId ?? null);
    }
    // Resolved before the turn runs, from the live config: the model the
    // operator chose for this turn is what the session should remember,
    // not whatever the config says by the time the turn finishes — and
    // deliberately not the fallback chain's emergency substitute either.
    const llmResolved = resolveLlmConfig(getConfig());
    const llmEntry = llmResolved.providers.find(
      (p) => p.id === llmResolved.activeTextProvider,
    );
    // A turn on a project's own cloud model (ATO-1148) ran on that
    // provider and model, not the active one: that is what it records.
    const turnModel = runOptions.providerId !== undefined ? runOptions.model : undefined;
    const llmStamp: SessionLlmStamp = turnModel !== undefined
      ? { providerId: runOptions.providerId!, chatModel: turnModel }
      : {
          providerId: llmResolved.activeTextProvider,
          chatModel: llmEntry?.defaultChatModel ?? llmEntry?.model ?? null,
        };
    // What the store holds now: a different stamp at the turn's end was written mid-turn (`/model`).
    const storedStampAtStart = readStoredLlmStamp(sessionStore, session.id, session.metadata);
    // What this turn is served by, against what the session's previous
    // turn was: a switch of provider, model, run mode or fusion worker —
    // or a fallover still in force — is told to the model once, as
    // `### route`, because the transcript it reads names the old model
    // and repeats the old model's refusals (session-route.ts).
    const configuredRoute = resolveTurnRoute({
      resolved: llmResolved,
      runMode: resolveCurrentRunMode(),
      managedModelId: getConfig().localModels.managed.modelId ?? null,
      ...(runOptions.providerId !== undefined
        ? { pinnedProviderId: runOptions.providerId }
        : {}),
      // Not a stand-in the chain will pass over for the primary: the
      // turn starts on the primary then, and that is what it is told.
      fallbackOverrideId: fallbackChain.standingOverrideFor(session.id),
    });
    const turnRoute = turnModel === undefined
      ? configuredRoute
      : { ...configuredRoute, main: { ...configuredRoute.main, model: turnModel } };
    const previousRoute = readSessionRoute(session.metadata);
    const routeNote =
      previousRoute === null
        ? null
        : renderRouteChangeNote(previousRoute, turnRoute, {
            vision: resolveRouteVision(turnRoute.main.providerId),
          });
    if (routeNote !== null) {
      logger.info("serving route changed since the previous turn", {
        sessionId: session.id,
        from: previousRoute,
        to: turnRoute,
      });
    }
    // The session's trace records the model this turn runs on, not the
    // one in the stored metadata: that is the previous turn's until the
    // turn's save below, so after a switch the log named the old model.
    const recorder = ensureRecorder(session, {
      ...session.metadata,
      [SESSION_LLM_METADATA_KEY]: llmStamp,
      [SESSION_ROUTE_METADATA_KEY]: turnRoute,
    });
    recorder?.noteTurnRoute(turnRoute);
    // Pin this session for the duration of the turn. Without it a burst of
    // new sessions can push this one's recorder out mid-turn, after which
    // `emitAgentLoopEvent`'s `recorders.get(...)?.` silently drops every
    // remaining event of the turn and any tool call whose `pendingCalls`
    // entry went with it is logged with empty args.
    traces.pinSession(session.id);
    return turnContext.run({ sessionId: session.id }, async () => {
      // Registered before the mark and ended after the turn's end is
      // written, so `shutdown` waiting on it waits for the row to be right.
      const inFlight = turnsInFlight.begin(runOptions.signal);
      let endPrimaryPin: (() => void) | undefined;
      // The turn's progress marker: written with the mark, then with the
      // transcript after every completed step (ATO-1109).
      const progress = turnProgressFor(userMessage, runOptions, Date.now());
      markTurnRunning(session.id, progress.initial);
      try {
        // ATO-3920: the turn keeps the provider and model it started on
        // (the stamp above); a switch mid-turn applies to the next one.
        // A pinned turn's own pin already decides every request.
        endPrimaryPin = runOptions.providerId === undefined
          ? deps.inference.turnPrimaryPins?.begin(session.id, {
              providerId: llmStamp.providerId,
              chatModel: llmStamp.chatModel,
            })
          : undefined;
        turnModelModes.set(session.id, modelModePolicy);
        // Recorded for `fusion.delegate`, which quotes it to the workers.
        const turnRequest = pickOriginalRequest({
          current: userMessage,
          earlierTurns: session.turns,
        });
        if (turnRequest !== undefined) {
          turnRequests.set(session.id, turnRequest);
        }
        // What the user's message answers: the input guard reads its
        // question ("Replace sales.csv?") to scope a plain yes (ATO-860).
        const previousReply = previousReplyText(session.turns);
        if (previousReply !== undefined) {
          turnPreviousReplies?.set(session.id, previousReply);
        }
        const answerChannel = runOptions.answerChannel ?? answerChannelForOrigin(runOptions.origin);
        // `ask_user` only where a person can see and answer the question
        // (ATO-489). The desktop has no question card until ATO-1502, so
        // its turns do not get the tool; remove that hide when it lands.
        const showsQuestions = surfaceShowsQuestions({
          ...(runOptions.origin !== undefined ? { origin: runOptions.origin } : {}),
          ...(answerChannel !== undefined ? { answerChannel } : {}),
          ...(runOptions.questions !== undefined ? { questions: runOptions.questions } : {}),
        });
        // The board card tools only on a task's run (ATO-2497). A turn
        // that had no filter keeps its grammar bytes: the hide is
        // prompt-only there, and dispatch refuses the tools.
        const askFilter = withAskUserVisibility(runOptions.toolFilter, showsQuestions);
        const boardFilter = withBoardCardVisibility(askFilter, runOptions.checkpoint?.taskId !== undefined);
        const toolFilter = askFilter === undefined && boardFilter !== undefined
          ? promptOnlyToolFilter(boardFilter)
          : boardFilter;
        // A model that calls the hidden tool anyway gets an answer at
        // once rather than a question nobody can see (ask-user.ts).
        if (!showsQuestions) turnsWithoutQuestions?.add(session.id);
        // An explicit `maxSteps` from a caller (a durable task that pins
        // its own budget, `run --max-steps`) is a *ceiling* that caller
        // chose — honour it as one. Absent that, the config value is the
        // leg length and `agent.task.*` supplies the ceiling, so an
        // ordinary turn runs the task to completion instead of stopping
        // at the first checkpoint.
        // Carry on from what the session persisted, so a reopened thread
        // keeps adding to its own total (ATO-569).
        sessionUsage?.seed(session.id, session.sessionUsage);
        // Who the browser works for: a cron task or a bridge gets no
        // window under `browser.headless: "auto"` (ATO-959).
        const browserScope = {
          sessionId: session.id,
          attended: isAttendedTurn(runOptions.origin, runOptions.interactive),
        };
        deps.sessions.operations?.beginDurableTurn(session.id);
        const runLoop = (state: SessionState, message: string, promptHookText?: string) => runInBrowserScope(browserScope, () => loop.runTurn(state, {
          userMessage: message,
          modelModePolicy,
          // SessionStart text on every turn and continuation; UserPromptSubmit's on its own turn.
          ...(hookContext.session !== undefined ? { sessionHookContext: hookContext.session } : {}),
          ...(promptHookText !== undefined ? { hookContext: promptHookText } : {}),
          // The same record the workers' briefs quote, pinned into the
          // orchestrator's own prompt once the packer drops its carrier.
          ...(turnRequest !== undefined
            ? { originalRequest: turnRequest }
            : {}),
          ...(routeNote !== null ? { routeNote } : {}),
          // Read only from the caller's origin: a fusion worker turn has
          // `origin: "fusion"` and gets no block (its reply goes to the
          // orchestrator, not to a person).
          ...(answerChannel !== undefined ? { answerChannel } : {}),
          ...buildLoopTurnBudget({
            ...runOptions,
            ...(toolFilter !== undefined ? { toolFilter } : {}),
            ...localFirstCostCeiling(localFirstPolicy),
          }),
          onStepCheckpoint: (stepState, step) =>
            checkpointStep(stepState, progress.atStep(step)),
        }));
        // A Stop hook may send the agent back to work (ATO-2198).
        const result = await continueOnStopHooks(
          sessionHooks,
          await runLoop(session, userMessage, hookContext.turn),
          runOptions.signal,
          (state, message) => runLoop(state, message),
        );
        // ATO-2462: the `idle_prompt` Notification after 60 s with no new message.
        armIdlePrompt(sessionHooks, result, runOptions.origin, runOptions.signal);
        // Stamp the turn's window occupancy so the stored session can
        // restore the TUI's context gauge when it is reopened. A turn
        // that built no prompt (failed before step 1) leaves whatever
        // snapshot the previous turn persisted. The same save also
        // stamps what this turn ran on, so switching back into the
        // session later restores its provider/model (session-llm.ts).
        const usage = traces.readContextUsage(session.id);
        const spend = sessionUsage?.get(session.id);
        // ATO-1688: cut off by the host stopping, it ends as interrupted (`endedByStop`).
        const finished: SessionState = endedByStop({
          ...result.session,
          ...(usage === undefined ? {} : { contextUsage: usage }),
          ...(spend === undefined ? {} : { sessionUsage: spend }),
          metadata: {
            ...result.session.metadata,
            [SESSION_LLM_METADATA_KEY]: pickTurnEndLlmStamp({ turnStamp: llmStamp, storedAtStart: storedStampAtStart,
              storedAtEnd: readStoredLlmStamp(sessionStore, session.id, undefined) }),
            [SESSION_ROUTE_METADATA_KEY]: turnRoute,
          },
        }, runOptions);
        // The turn's end replaces its `running` mark (`beginTurn`).
        sessionStore.finishTurn(finished);
        deps.sessions.operations?.checkpointOperations(session.id);
        // Name the thread once, from its first prompt, after the first
        // turn that actually answered. Fire-and-forget on purpose: the
        // turn is already saved and already returned, and an unnamed
        // session simply keeps showing its prompt — which is what every
        // session showed before. It must never delay or fail a reply.
        // Not after a budget stop (ATO-1350): the naming call is billed
        // too, and a run that promised to stop at its cap must not make
        // one more paid call. The session stays unnamed until a later
        // turn answers within its budget.
        // Never for an incognito chat (ATO-586): no list shows its name,
        // and the late title save would write back a row its close deleted.
        if (
          getConfig().agent.nameSessions &&
          !stoppedForMoney(result.stopCause) &&
          !isIncognitoSession(finished) &&
          shouldNameSession(finished)
        ) {
          void nameSession(finished);
        }
        // Same contract as naming: fire-and-forget, never after a budget stop.
        if (!stoppedForMoney(result.stopCause)) {
          nextStep.maybeSuggest(finished, runOptions.origin);
        }
        // Self-learning (ATO-67): same contract, gated on the turn's
        // length, origin and ending inside the reviewer.
        deps.experienceReview?.maybeReview(finished, {
          result,
          origin: runOptions.origin,
          ...(runOptions.answerChannel !== undefined ? { answerChannel: runOptions.answerChannel } : {}),
          ...(runOptions.memoryReadOnly === true ? { memoryReadOnly: true } : {}),
        });
        // `finish` ended the whole session: its kept jobs go with it.
        if (finished.status === "completed") {
          shellJobs.endSession(session.id);
          // SessionEnd hooks (ATO-2462), fire-and-forget like naming.
          void sessionHooks?.endSession?.(session.id, "finished").catch(() => undefined);
        }
        return { ...result, session: finished };
      } catch (err) {
        // The loop hands back a state for every ending it can classify —
        // reply, finish, max steps, failed, cancelled — so this is a turn
        // that threw, or whose save did. Its row must not go on saying
        // `running`. A full disk ends on one plain sentence (ATO-2821).
        const surfaced = surfaceTurnError(err);
        releaseThrownTurn(session, surfaced, runOptions.signal, cutOffByStop(runOptions));
        throw surfaced;
      } finally {
        deps.sessions.operations?.endDurableTurn(session.id);
        inFlight.end();
        endPrimaryPin?.();
        turnModelModes.delete(session.id);
        // The turn is over, however it ended: the shell jobs it started
        // and did not `keep` are stopped here — the one choke point
        // every turn passes through (§"A turn is a task, not a step
        // budget").
        shellJobs.endTurn(session.id);
        traces.clearContextUsage(session.id);
        turnRequests.delete(session.id);
        turnPreviousReplies?.delete(session.id);
        turnsWithoutQuestions?.delete(session.id);
        traces.releaseSession(session.id);
        localFirst?.escalation.end(session.id);
        if (routedProviderId !== undefined) {
          fallbackChain.setTurnPrimary(session.id, null);
        }
      }
    });
  };

  /**
   * Public entry point for mid-turn steering. Deliberately does NOT
   * enqueue: the whole point is to reach the turn that is already
   * running, and going through `turnController` would put the message
   * behind it.
   *
   * One call, one decision. It deliberately does NOT pre-check
   * `turnController.isBusy`: that is a second fact which stops being
   * true at a different moment than "the loop will drain this again"
   * (the loop's final drain happens inside `runTurn`, `busy.delete`
   * later in the controller's `finally`). Guarding on it made this a
   * check-then-act with a real lost-update window — accepted here,
   * never delivered, and resurfacing at step 0 of some later turn under
   * a "while you were working" notice about a turn that had already
   * ended. `push` alone is authoritative: it accepts only while the
   * running turn's window is open, and that window is closed by the
   * same call that performs the final drain.
   */
  const steer = (sessionId: string, text: string): boolean =>
    steeringInbox.push(sessionId, text);

  // Goal mode (ATO-451): rounds of ordinary turns until the acceptance
  // list is green. Owned here so every frontend gets it through runTurn.
  const goals = createRuntimeGoalRunner({
    sessionStore,
    llmComplete,
    slotManager,
    resolveTransport: () => resolveActiveLlmSlice().transport,
    logger,
  });

  // ATO-646: every turn, whatever its origin, counted and timed for
  // `/metrics`. Timed from the queue's hand-over, so the wait behind
  // another turn on the same session is not counted as this one's.
  const timeTurn = async (
    sessionId: string,
    origin: TurnOrigin,
    run: () => Promise<RunTurnResult>,
  ): Promise<RunTurnResult> => {
    const metrics = deps.telemetry.metrics;
    if (!metrics) return run();
    const startedAt = Date.now();
    const record = (outcome: string): void =>
      metrics.recordTurn({ sessionId, origin, outcome, durationMs: Date.now() - startedAt });
    try {
      const result = await run();
      record(result.reason);
      return result;
    } catch (error) {
      record("error");
      throw error;
    }
  };

  const runTurn = async (
    session: SessionState,
    userMessage: string,
    runOptions: {
      maxSteps?: number;
      signal?: AbortSignal;
      eventHook?: TurnEventHook;
      origin?: TurnOrigin;
      providerId?: string;
      /** See `executeTurn`'s `model`. */
      model?: string;
      taskMaxDurationMs?: number;
      taskMaxCostUsd?: number;
      toolFilter?: (name: string) => boolean;
      /** See `RunTurnOptions.memoryReadOnly` (a `skill eval` run). */
      memoryReadOnly?: boolean;
      toolRole?: ToolRole;
      fusionReceipt?: { due: boolean; mode?: "result"; notice?: string };
      reasoningEffort?: ReasoningEffort;
      reasoningOverride?: ReasoningEffort;
      maxOutputTokens?: number;
      interactive?: boolean;
      checkpoint?: TurnCheckpointOptions;
      goal?: GoalSpec;
      onGoalProgress?: (goal: GoalState) => void;
      /** See `executeTurn`'s `answerChannel`. */
      answerChannel?: AnswerChannel;
      /** ATO-42: see the runtime contract's `project`. */
      project?: SessionProject | null;
      /** See `executeTurn`'s `questions`. */
      questions?: boolean;
    } = {},
  ): Promise<RunTurnResult> => {
    if (runOptions.goal !== undefined) {
      const { goal, onGoalProgress, ...turnOptions } = runOptions;
      return goals.run(
        session,
        userMessage,
        {
          goal,
          ...(runOptions.signal ? { signal: runOptions.signal } : {}),
          ...(runOptions.taskMaxDurationMs === undefined ? {} : { taskMaxDurationMs: runOptions.taskMaxDurationMs }),
          ...(runOptions.taskMaxCostUsd === undefined ? {} : { taskMaxCostUsd: runOptions.taskMaxCostUsd }),
          ...(onGoalProgress ? { onGoalProgress } : {}),
        },
        // Each round is an ordinary turn: queued, approved and saved alike.
        (roundSession, message, remainingMs, remainingUsd) =>
          runTurn(roundSession, message, {
            ...turnOptions,
            ...(remainingMs === undefined ? {} : { taskMaxDurationMs: remainingMs }),
            ...(remainingUsd === undefined ? {} : { taskMaxCostUsd: remainingUsd }),
          }),
      );
    }
    // Before the queue, so a bad pin rejects now rather than after
    // waiting behind whatever is running on the session.
    assertKnownProvider(runOptions.providerId, runOptions.model, runOptions.origin);
    const origin = runOptions.origin ?? "cli";
    // ATO-2519: why a scheduled turn woke, for /health's busyTurnOrigins.
    const wakeReason = origin === "scheduler" ? wakeReasonSource(session.metadata) : undefined;
    const submission = {
      sessionId: session.id,
      origin,
      ...(wakeReason ? { wakeReason } : {}),
      // Re-read the freshest stored session when the queue hands over
      // the lock, not when the caller enqueued: between those moments a
      // turn from another origin (scheduler, HTTP, a TUI thread the
      // operator backgrounded) can finish and save, and running on the
      // caller's snapshot would make whichever turn saves last clobber
      // the other's transcript. This is the contract's own rule — never
      // hold a stale `SessionState` between enqueue and run; re-read
      // inside the queued callback (§"Concurrency contract"). A session
      // the store cannot answer for (never persisted, or deleted while
      // parked) falls back to the caller's copy, the pre-existing
      // behaviour.
      run: () =>
        timeTurn(session.id, origin, () => {
          const fresh = sessionStore.load(session.id) ?? session;
          // ATO-42: on the copy the turn runs and saves, never before the lock.
          applySessionProject(fresh, runOptions.project);
          return executeTurn(fresh, userMessage, runOptions);
        }),
      ...(runOptions.eventHook ? { eventHook: runOptions.eventHook } : {}),
      ...(runOptions.signal ? { signal: runOptions.signal } : {}),
    } as const;

    // Product analytics: count only human-originated turns. Scheduler-
    // driven turns (durable tasks, cron, webhook ingress) are excluded
    // — they are not "a person sending a message". We measure the turn's
    // wall-clock duration (`latency_ms`) plus non-content shape metrics
    // (`step_count`, `outcome`), and emit whether the turn resolves or
    // throws — a failed/aborted turn is still a real "message sent"
    // attempt. On throw we have no result, so only `outcome: "failed"`
    // is known. `captureMessageSent` no-ops when analytics is disabled
    // and also fires the one-time `first_message_sent`.
    // A fusion worker turn is excluded for the same reason: it is the
    // orchestrator fanning out, not a person; the parent session's turn
    // is the one `message_sent` and the meter already count. A subagent
    // worker turn is the same kind of turn (ATO-1669).
    if (origin === "scheduler" || origin === "fusion" || origin === "subagent") {
      return turnController.enqueue(submission);
    }
    const startedAt = Date.now();
    // ATO-4565: what the turn was doing if it gets stopped (`cancel_phase`).
    const cancelWatch = createTurnCancelPhaseWatch();
    // ATO-4753: why the turn failed, if it does (`error_category`).
    const errorWatch = createTurnErrorCategoryWatch();
    const watchedSubmission = {
      ...submission,
      eventHook: (event: AgentLoopEvent) => {
        cancelWatch.observe(event);
        errorWatch.observe(event);
        runOptions.eventHook?.(event);
      },
    };
    // The provider the turn is meant for: its pin, else the active one.
    // Completions served by another link (a fallover) are counted.
    const intendedProviderId = runOptions.providerId ?? providerRegistry.activeText.id;
    turnUsageMeter.begin(session.id, intendedProviderId);
    // ATO-277: provider, model and engine name the link that actually
    // served the turn, read from the meter at settlement. Read at the end
    // rather than the start, because a fallback only shows up once a
    // completion has landed; a turn that served nothing reports the
    // provider it was meant for.
    const servedContext = () => {
      const { servedProviderId, ...usage } = turnUsageMeter.snapshot(session.id);
      const providerId = servedProviderId ?? intendedProviderId;
      const provider = providerRegistry.getProvider(providerId) ?? providerRegistry.activeText;
      const localEngine = resolveTurnLocalEngine(getConfig(), provider.id);
      return {
        provider: provider.name,
        model:
          runOptions.model !== undefined && provider.id === runOptions.providerId
            ? runOptions.model
            : resolveActiveModelName(provider.id),
        ...(localEngine ? { localEngine } : {}),
        ...usage,
      };
    };
    // ATO-4755: `app_closed` counts the person's turns in this TUI only; a
    // Telegram, Discord or HTTP turn running in the same process does not.
    // Taken right before the try, whose finally always releases it.
    const settleAppTurn = origin === "tui" ? observability.appSession?.beginTurn() : undefined;
    try {
      const result = await turnController.enqueue(watchedSubmission);
      // One snapshot only: snapshot() empties the turn's bucket, so the
      // analytics event and the caller's usage both read from `context`.
      const context = servedContext();
      const errorCategory = errorCategoryFieldsFor(result.reason, errorWatch);
      captureMessageSent(observability.getAnalytics(), analyticsStateStore, {
        ...context,
        latencyMs: Date.now() - startedAt,
        stepCount: result.stepCount,
        outcome: result.reason,
        toolCalls: countTurnToolCalls(result.session.turns),
        ...cancelFieldsFor(result.reason, runOptions.signal, cancelWatch),
        ...errorCategory,
      });
      settleAppTurn?.(result.reason, errorCategory.errorCategory);
      // The same totals reach the caller, e.g. the OpenAI-compatible
      // endpoint's `usage` (ATO-276).
      return context.promptTokens !== undefined && context.completionTokens !== undefined
        ? {
            ...result,
            usage: {
              promptTokens: context.promptTokens,
              completionTokens: context.completionTokens,
              ...(context.generation ? { generation: context.generation } : {}),
            },
          }
        : result;
    } catch (error) {
      // A turn stopped before it could resolve (aborted while queued) is
      // `cancelled`, like a resolved cancelled turn, not a failure.
      const outcome = thrownTurnOutcome(error, runOptions.signal);
      const errorCategory = errorCategoryFieldsFor(outcome, errorWatch, { error });
      captureMessageSent(observability.getAnalytics(), analyticsStateStore, {
        ...servedContext(),
        latencyMs: Date.now() - startedAt,
        outcome,
        ...cancelFieldsFor(outcome, runOptions.signal, cancelWatch),
        ...errorCategory,
      });
      settleAppTurn?.(outcome, errorCategory.errorCategory);
      throw error;
    } finally {
      // A no-op after a settle above; otherwise the turn is dropped
      // uncounted rather than left looking like it is still running.
      settleAppTurn?.(null);
    }
  };

  return { executeTurn, steer, runTurn, controlGoal: goals.control };
}

/**
 * Whether a turn ended because money ran out: its own budget, or the
 * provider account's credit (ATO-1350). No further paid side call
 * (the session namer) follows such a turn.
 */
export function stoppedForMoney(stopCause: RunTurnResult["stopCause"]): boolean {
  return stopCause === "cost_ceiling" || stopCause === "credit_exhausted";
}

/**
 * Which engine serves a turn on `providerId`, for `message_sent`'s
 * `local_engine`; undefined for a cloud provider. The managed engine only
 * answers for the synthesized `local-llama` entry in managed mode; any
 * other llama-server entry, or external mode, is a server the operator
 * runs. A fixed word, never a URL.
 */
export function resolveTurnLocalEngine(config: AtomicAgentConfig, providerId: string): LocalEngine | undefined {
  if (!providerIdIsLlamaServer(resolveLlmConfig(config), providerId)) return undefined;
  if (providerId !== "local-llama" || config.localModels.mode !== "managed") return "external";
  return config.localModels.managed.engine === "llama-server" ? "llama-server" : "atomic-core";
}

/** A local-first turn's cloud ceiling as a loop budget field (ATO-2434). */
function localFirstCostCeiling(
  policy: LocalFirstTurnPolicy | null,
): { taskMaxCostUsd?: number; taskMaxCostSetting?: string } {
  if (policy?.maxCostUsd === undefined) return {};
  return {
    taskMaxCostUsd: policy.maxCostUsd,
    // The stop message names the cap that fired (ATO-2802).
    ...(policy.maxCostSetting !== undefined ? { taskMaxCostSetting: policy.maxCostSetting } : {}),
  };
}
