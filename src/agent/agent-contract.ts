import type { LocalServerIdentity } from "../llm/reliability/local-server-not-answering.js";
import type { ContextCompactionControl, CompactionEvent } from "./compaction-control.js";
import type { SessionUsageState } from "../session/usage-meter.js";
import type { ToolRole } from "../tools/tool-roles.js";
import type { WorkerTaskStatus } from "../tools/fusion/worker-result.js";
import type { CompletionResult, StreamChunk } from "../llm/llama-server-client.js";
import type { SlotManager } from "../llm/slot-manager.js";
import type { ReasoningEffort, ToolCallTransport } from "../llm/provider/completion-types.js";
import type { ToolCallAdapter } from "../llm/provider/adapters/tool-call-adapter.js";
import type { ModelProfile } from "../llm/model-profile.js";
import type { ModelProfileManager } from "../llm/model-profile-manager.js";
import type { LocalBackendGate } from "../llm/local-backend-gate.js";
import type { ToolRegistry } from "../tools/tool-registry.js";
import type { FailureCauseId, FailureVerdict } from "../llm/reliability/failure-catalog.js";
import type { ProviderWaitCause, ProviderWaitFailure } from "../llm/reliability/provider-wait-cause.js";
import type { LlmFailureCategory, TruncationCause } from "../llm/index.js";
import type { SessionState } from "../session/session-state.js";
import type { CapabilitiesSummary, SkillCatalogEntry, ToolDescriptor } from "../prompt/stable-prefix.js";
import type { MemoryEntry, MemoryIndexEntry } from "../memory/memory-store.js";
import type { LessonIndexEntry } from "../memory/lessons/lesson-store.js";
import type { ProcedureIndexEntry } from "../memory/procedures/procedure-store.js";
import type { ProfileFact } from "../memory/profile-store.js";
import type { ReflectionRunner } from "../memory/reflection/index.js";
import type { MemoryHealthWarning } from "../memory/health/index.js";
import type { LlmStreamParams, StepApprovalPostureSource } from "./step/step-contract.js";
import type { StepEvent } from "./step-events.js";
import type { TruncationRetry } from "./turn/truncation-recovery.js";
import type { AgentMetrics } from "../tracing/agent-metrics.js";
import type { StructuredLogger } from "../tracing/structured-logger.js";
import type { ProfileClippedEvent } from "./profile-clip-warning.js";
import type { PrefixDriftEvent, PrefixInvalidationLedger } from "./prefix-drift-warning.js";
import type { HistoryTrimmedEvent } from "./history-trim-warning.js";
import type { ToolDisabledEvent } from "./tool-disabled-notice.js";
import type { CliOutdatedEvent } from "./cli-outdated-notice.js";
import type { ReviewStallSignal } from "./review-stall.js";

/**
 * See `AgentLoopDependencies.localEngineState`. `atomic_chat_app`: the link
 * is served by the Atomic Chat desktop app, a process nothing here starts.
 */
export type LocalEngineState = "alive" | "dead" | "unknown" | "atomic_chat_app";

/**
 * A `LocalEngineState` with the fixed word for why it reads so (ATO-1432):
 * the liveness branch (`lock_held`, `pid_dead`, `pid_unreadable`, ...) or
 * why the engine was not looked at (`not_local_link`, `not_active_provider`,
 * `not_managed`). Fixed words only: it travels in error reports.
 */
export interface LocalEngineVerdict {
  state: LocalEngineState;
  reason?: string;
  /**
   * Whether a model process exists, read from the pid file alone, when the
   * engine reads `unknown` because its operation lock is held (ATO-1434).
   * `none` under a held lock for `LOCAL_ENGINE_NO_PROCESS_CEILING_MS` ends
   * the turn. Absent: not asked.
   */
  modelProcess?: "none" | "running" | "unknown";
}

/**
 * The verdicts the outage wait decided "wait or not" on in one outage: the
 * first and the latest (ATO-1432). Reported with `loop_failed`'s `outage`.
 */
export interface EngineWaitVerdicts {
  first: LocalEngineVerdict;
  last: LocalEngineVerdict;
}

/**
 * The answers to "the local model ran out of memory" (ATO-334): restart
 * it with half the context window, stop so the person can pick a smaller
 * model, or stop.
 */
export type LocalOutOfMemoryChoice = "restart_smaller" | "pick_smaller_model" | "cancel";

/** The question put to the person when the local model ran out of memory. */
export interface LocalOutOfMemoryQuestion {
  /** Answered through the approval surface under this id (`POST /api/approval/resolve`). */
  questionId: string;
  sessionId: string;
  /** The window the model ran out of memory with. */
  contextWindow: number;
  /** The window a restart would use. */
  nextContextWindow: number;
  /** The sentence to show. */
  message: string;
}

/**
 * The runtime's half of recovering from a managed local model that ran
 * out of memory (`AgentLoopDependencies.localOutOfMemory`). Recovery reads
 * no files and starts no processes itself.
 */
export interface LocalOutOfMemoryPort {
  /**
   * The managed local model behind `providerId` has logged out of memory
   * in its current run: the context window that run was started with
   * (`0` when it is not known). `null` for every other link, an external
   * server, or a run with no such fault.
   */
  detect(providerId: string | undefined): { contextWindow: number } | null;
  /**
   * Something in this process can restart the model (the TUI that owns
   * it). `false` in a headless `serve`, where the desktop owns the model.
   */
  canRestart(): boolean;
  /** Ask the person. Only called for a turn that has one to ask. */
  ask(question: LocalOutOfMemoryQuestion, signal: AbortSignal): Promise<LocalOutOfMemoryChoice>;
  /**
   * Stop the model and start it again with `contextWindow`, for this run
   * only (the config is not written). Resolves `true` once it answers.
   */
  restart(contextWindow: number, signal: AbortSignal): Promise<boolean>;
}

export interface AgentLoopDependencies {
  prepareWorkspace?: (session: SessionState, cloud: boolean, signal?: AbortSignal, options?: import("../session/workspace-context.js").WorkspacePrepareOptions) => import("../session/workspace-context.js").SessionWorkspace;
  /** Trusted path-scoped project rules of the session folder, for local steps (ATO-2443). */
  preparePathRules?: (session: SessionState, signal?: AbortSignal) => readonly import("../session/workspace-context.js").PathRule[];
  /** Save model-visible cloud messages before inference, under the turn owner. */
  persistContext?: (state: SessionState) => void;
  compaction?: ContextCompactionControl;
  registry: ToolRegistry;
  /**
   * Plan mode, read per call. A getter rather than a boolean so a mode
   * the operator flips mid-session is observed by the next tool call
   * rather than by the next process — the same reasoning the approval
   * gate uses for `approvalRequired`. Asked with the turn's session id:
   * plan mode is chosen per chat (ATO-4205).
   */
  isPlanMode?: (sessionId?: string) => boolean;
  /**
   * The live approval gate, read by the step when a batch of
   * approval-gated calls arrives: if nothing in it would ask a human
   * (e.g. `--no-approval`), the batch runs in emitted order instead of
   * being trimmed to its first call. Absent (embedders, tests) keeps the
   * trim.
   */
  approvalPosture?: StepApprovalPostureSource;
  /**
   * Whether the run mode resolves to fusion right now. Read per turn,
   * for the reason `isPlanMode` is read per call: the operator can flip
   * the mode between turns and the next turn should honour it. Absent
   * (embedders, tests) means "not fusion", which gates nothing.
   */
  isFusionMode?: () => boolean;
  /**
   * What the runtime rebuilt on purpose (skills refreshed, MCP catalog
   * rebuilt), so a prefix change it explains is labelled expected
   * rather than warned about (ATO-316). Absent: every change that is
   * not a model or route switch reads as unexpected.
   */
  prefixInvalidations?: PrefixInvalidationLedger;
  /**
   * Drop the fan-out approval a previous turn on this session earned.
   * See `approval/fanout-scope.ts`: the answer is scoped to one job.
   */
  clearFanoutTurnGrant?: (sessionId: string) => void;
  /**
   * Forget the calls the user declined on this session (see
   * `ApprovalGate.forgetDeclined`): the gate refuses a repeat of one
   * for the rest of the turn, and a new turn or a steer is a new answer.
   */
  forgetDeclinedApprovals?: (sessionId: string) => void;
  /**
   * Forget the outside content the session read in its last turn
   * (`ApprovalGate.clearUntrustedContent`, ATO-618). Called when a turn
   * starts only: a steer leaves the outside text in the context.
   */
  clearUntrustedContent?: (sessionId: string) => void;
  /**
   * Deny every approval `sessionId` is waiting on, as nobody's decision
   * (`ApprovalGate.denyPendingForSession`). The loop calls it once a
   * task's time limit passes during a step (ATO-1367).
   */
  denyPendingApprovals?: (sessionId: string, reason: string) => void;
  slotManager: SlotManager;
  grammar: string;
  llmComplete: (params: LlmStreamParams) => Promise<CompletionResult>;
  /**
   * Optional streaming sibling of `llmComplete`. When wired, live
   * `reasoning_delta` and `assistant_delta` step events flow to
   * `onEvent` while the model is still generating.
   */
  llmCompleteStream?: (
    params: LlmStreamParams,
  ) => AsyncGenerator<StreamChunk, CompletionResult, void>;
  /** Stable tool catalog used in the prompt prefix. Pass the same array on every step. */
  toolDescriptors: readonly ToolDescriptor[];
  /** Stable capabilities summary, computed once at session start. */
  capabilities: CapabilitiesSummary;
  /** Model-specific reasoning behaviour derived from llama-server /props. */
  profile?: ModelProfile;
  /**
   * Context window resolved from the model catalogue, for providers with
   * no `/props` probe. Read per step so a mid-session model swap is
   * reflected without restarting the loop.
   */
  contextWindow?: () => number | null;
  /**
   * The local worker leg's request-slot count as the server reported it
   * (`SlotManager.observedPoolSize`), `null` until a `/props` answer has
   * sized the pool. Read per step; it reaches the `### fusion` machine
   * facts for an external llama-server whose `--parallel` the config
   * cannot state. Moves once — when the pool is first observed — and the
   * prefix moves with it, the same cost as a config write.
   */
  liveWorkerSlots?: () => number | null;
  /**
   * What past fusion runs on this machine showed (ATO-949): the outcome
   * log's summary as `sessionId` started with it, for the `### fusion`
   * facts. Held per session, so stable for that session's prefix.
   */
  fusionPastRuns?: (sessionId: string) => readonly string[];
  /**
   * The model server just revealed its real context window: a reply
   * stopped `context_window`-truncated after this many prompt + reply
   * tokens. Bootstrap records it per provider/model so the next prompt
   * is packed to fit (`contextWindow` above then returns it). Absent in
   * test / legacy wiring, where a window truncation ends the turn.
   * `providerId` names the link that revealed it when the turn was not
   * served by the active provider (a pinned Fusion worker, a sticky
   * fallback), so its window is not filed under the active model.
   */
  onContextWindowObserved?: (contextWindow: number, providerId?: string) => void;
  /**
   * A completion just succeeded with prompt + reply tokens above the
   * window the runtime believes in. Whatever taught it that window was
   * wrong (a provider clamping output, a stale observation); bootstrap
   * forgets the learned value so the prompt is not packed to a number
   * the server just disproved.
   */
  onContextWindowExceeded?: (tokens: number) => void;
  /**
   * The managed local engine's process state behind the link that just
   * failed (ATO-772), asked by the outage wait before it parks a turn.
   * `dead`: that link is the managed local model and its process is
   * certainly gone (pid dead or none recorded, no start or load under way),
   * so the turn ends with `LocalEngineDownError` after a short restart
   * grace (`LOCAL_ENGINE_RESTART_GRACE_MS`) instead of waiting out the
   * whole budget. `atomic_chat_app`: that link is the Atomic Chat app's
   * server (ATO-1278), so a refused connection (`ECONNREFUSED`) that lasts
   * through a short start grace (`ATOMIC_CHAT_START_GRACE_MS`) ends the
   * turn with `AtomicChatNotRunningError`; any other failure there keeps
   * the wait. `alive` and `unknown` keep the wait. `providerId` is the
   * failing link (`readFailingLink`), `undefined` when the error does not
   * say. Absent (embedders, tests) means `unknown` for every link.
   */
  localEngineState?: (providerId: string | undefined) => LocalEngineState;
  /**
   * Whether the link a turn failed on is a cloud provider (ATO-1578):
   * not a `llama-server` entry and not a server on this machine (LM
   * Studio, Ollama). `undefined` means the active text provider. Read
   * when the model answered empty twice in a row: on the cloud the
   * failure then offers another model instead of "Retry". Absent
   * (embedders, tests): every link reads as not cloud, so "Retry" stays.
   */
  isCloudLink?: (providerId: string | undefined) => boolean;
  /**
   * Which local server app a link is, Ollama or LM Studio on this machine
   * (ATO-4038). `undefined` means the active text provider; null for any
   * other link. A refused connection to one is then reported by name
   * with how to start it, while the turn waits and after. Absent
   * (embedders, tests): the plain transport error, as before.
   */
  describeLocalServer?: (providerId: string | undefined) => LocalServerIdentity | null;
  /**
   * `localEngineState` with the reason as a fixed word (ATO-1432). Asked
   * in its place by the outage wait when given, so the turn can report
   * what it decided on. Absent: the plain state, with no reason.
   */
  explainLocalEngineState?: (providerId: string | undefined) => LocalEngineVerdict;
  /**
   * The managed local model ran out of memory (ATO-334). A server error
   * from it is then not an outage to wait out: the turn restarts the
   * model with half the context window (asking first when
   * `RunTurnOptions.localOutOfMemory` is `ask`) and retries the step.
   * Absent (embedders, tests): a server error keeps the ordinary wait.
   */
  localOutOfMemory?: LocalOutOfMemoryPort;
  /** Defaults to `grammar` when omitted (test / legacy wiring). */
  toolTransport?: ToolCallTransport;
  toolCallAdapter?: ToolCallAdapter | null;
  supportsSlotAffinity?: boolean;
  /**
   * Whether the active native-tools provider can emit parallel tool
   * calls. Defaults to `true` when omitted (legacy / grammar-only
   * wiring). Combined with `agent.maxParallelToolCalls` to decide the
   * `parallel_tool_calls` wire flag (issue #104).
   */
  supportsParallelTools?: boolean;
  /**
   * Whether the active model declares `supportsTools: "strict"`, so the
   * native-tools request should constrain the decode to the tool
   * schemas. Defaults to `false`: the level is opt-in per model and
   * every tool the adapter cannot express strictly ships unchanged.
   */
  strictTools?: boolean;
  /**
   * Resolve the wire slice for a provider a turn is pinned to
   * (`RunTurnOptions.providerId`). The global fields above describe
   * the ACTIVE provider; a fusion worker turn runs on a different one
   * (the local leg) inside the same process, so its steps must be built
   * for that link's transport, adapter and slot affinity, not the
   * orchestrator's. Resolved once per pinned turn. Absent, a pinned turn
   * falls back to the global fields (test / legacy wiring).
   */
  resolveLlmSlice?: (providerId: string, model?: string) => ResolvedTurnLlmSlice;
  /** Sticky fallback expected to serve this session; an explicit turn pin wins. */
  contextProviderId?: (sessionId: string) => string | undefined;
  /**
   * Estimated USD spend of one step's completion, for the task spend
   * ceiling and `RunTurnResult.spendUsd` (ATO-1108). Cache-aware
   * (`estimateUsageCostUsd`); `undefined` or `0` for an unpriced model or
   * a completion without usage. `providerId` is the link the step was
   * routed to (`undefined`: the active provider). Absent (tests,
   * embedders): every step counts $0, so no spend ceiling can fire.
   */
  priceCompletion?: (
    completion: CompletionResult,
    providerId: string | undefined,
  ) => number | undefined;
  /**
   * Optional hot-swap supervisor. When provided, the loop re-probes
   * `/props` at the start of every turn and inspects the `modelId` of
   * each completion; if the operator swaps the model behind
   * `llama-server`, the profile and grammar are refreshed before the
   * next step so the prompt no longer drifts out of template. When
   * absent, the static `profile`/`grammar` deps above are used verbatim
   * for the lifetime of the loop (test-mode wiring).
   */
  profileManager?: ModelProfileManager;
  /**
   * Gate for the `profileManager` probes above (issue #112). The manager
   * talks to the local llama-server, so on a cloud turn its refreshes
   * are pure `/props` noise against a backend nothing is routed to —
   * `isActive()` false skips them. `ensureProbed()` covers the reverse
   * case: the operator switched back to a local provider after a cloud
   * boot that deferred the probes, and this turn is the first local one.
   * It returns `true` when it just ran them, which already includes a
   * fresh `/props` — the loop then skips its own refresh rather than
   * probing twice. Absent (test / legacy wiring) means "always local",
   * preserving the pre-#112 behaviour.
   */
  localBackend?: LocalBackendGate;
  /** Skill catalog (name + description only), rebuilt on install/uninstall. */
  skillCatalog: readonly SkillCatalogEntry[];
  /**
   * Installed skills `skills.catalogTokenBudget` left out of
   * `skillCatalog`, rebuilt alongside it. Renders the `### skills`
   * truncation marker (issue #466).
   */
  skillCatalogDropped?: number;
  /**
   * Invoked once per step to produce the current user-profile snapshot.
   * The resulting array is rendered into the `### profile` section of
   * the prompt tail. `undefined` suppresses the section entirely — wire
   * this only when the memory fabric is enabled. Bootstrap wires
   * `profileStore.listForPrompt()`, so a name the user never wrote
   * (ATO-199) is not in it.
   */
  profileFactsProvider?: () => readonly ProfileFact[];
  /**
   * Optional pre-step memory hook. Invoked before the first step and
   * refreshed after non-terminal tool results to populate the ephemeral
   * `recalledNotes` / `memoryIndex` fields on the session state. Those
   * are rendered into the `### recalled` and `### memory-index`
   * sections of every step's prompt without touching the stable prefix.
   *
   * The provider is expected to:
   *  - Run BM25 recall for the top-K notes against `userMessage` plus
   *    recent tool-result summaries when present.
   *  - List the compact memory index (most recent pointers).
   *  - Deduplicate: entries returned in `recalled` must not reappear in
   *    `index`, and vice versa — the renderer does no dedup itself.
   *
   * Errors and timeouts are the provider's responsibility; the loop
   * never awaits longer than a few hundred ms in practice and will
   * silently skip injection if the provider throws.
   */
  memoryContextProvider?: MemoryContextProvider;
  /**
   * Optional end-of-turn memory reflection. When present, the loop
   * fires `reflect({ sessionId, userMessage, assistantReply })` in
   * the background once the reply is ready — never awaited, never
   * allowed to throw. Race protection between fires on the same
   * session is enforced INSIDE `ReflectionRunner.runOne` (the new
   * reflect call aborts the previous controller for the same
   * sessionId before starting), so the agent loop does NOT call
   * `abortPending` per turn — see commit message / [PR ref] for the
   * abort-race fix. Shutdown still calls `abortPending()` with no
   * sessionId to drain everything in flight.
   * The loop knows nothing about prompts, grammars, or slot IDs; all of
   * that lives in `src/memory/reflection/`.
   */
  reflectionRunner?: ReflectionRunner;
  /**
   * v2.5 (Phase B — config v18). Sliding-window
   * reflection segmentation. When present and `enabled`, the loop
   * fires `reflectionRunner.reflect(...)` only every
   * `triggerEveryTurns` turns (or unconditionally on `reason: "finish"`
   * — the final-flush invariant). Each fire packs the last
   * `windowTurns` user/assistant pairs into `ReflectionInput.transcript`
   * so the model can extract durable signal across topic-cohesive
   * episodes instead of per-pair micro-reflections.
   *
   * When absent or `enabled === false`, the loop falls back to the
   * legacy per-reply trigger and the single-pair prompt (byte-stable
   * with pre-config-v18 callers).
   */
  reflectionSegmentation?: ReflectionSegmentationConfig;
  /**
   * Memory-v2 phase 6 — lesson lifecycle hook.
   *
   * Invoked exactly once at the end of every `runTurn` with the
   * union of lesson ids that were surfaced into `### lessons`
   * across the turn (`state.recalledLessons` may be refreshed
   * per-step) and the terminal reason. Cross-phase invariants:
   *
   *  - **Once per turn, deduplicated.** Even if the same lesson
   *    surfaced on multiple steps, the bump fires exactly once.
   *  - **No bump for cancelled / max_steps.** Those are neither
   *    success nor failure signals; phase 7a may revisit
   *    `max_steps` as a soft negative once vote curation lands.
   *  - **Fire-safe.** The hook is invoked synchronously after
   *    `turn_finished` is emitted; errors are swallowed by the
   *    caller so a sqlite hiccup never derails the return path.
   *
   * Pinned by `agent-loop-lesson-lifecycle.test.ts`.
   */
  lessonLifecycle?: LessonLifecycleHook;
  onEvent?: (event: AgentLoopEvent) => void;
  /**
   * Out-of-band channel for user messages that arrive while this turn is
   * already running (`SteeringInbox`). Drained at the top of every step
   * and folded into that step's `### notice`; see §"Mid-turn steering"
   * in README.md. Absent in tests and in surfaces that do not offer
   * steering, in which case the loop behaves exactly as before.
   */
  steeringInbox?: SteeringChannel;
  metrics?: AgentMetrics;
  logger?: StructuredLogger;
}

/**
 * v2.5 (Phase B — config v18). Runtime knobs for
 * sliding-window reflection segmentation. `triggerEveryTurns` is the
 * cadence (every Nth turn fires; the rest are deferred), `windowTurns`
 * is the size of the user/assistant pair window packed into the
 * reflection prompt. Both must be `>= 1`.
 */
export interface ReflectionSegmentationConfig {
  enabled: boolean;
  triggerEveryTurns: number;
  windowTurns: number;
}

/**
 * The per-link wire shape a pinned turn is built for — the same facts
 * `AgentLoopDependencies` carries for the active provider, resolved
 * for the pinned one instead. See `AgentLoopDependencies.resolveLlmSlice`.
 */
export interface ResolvedTurnLlmSlice {
  contextWindow?: number | null;
  toolTransport: ToolCallTransport;
  toolCallAdapter: ToolCallAdapter | null;
  supportsSlotAffinity: boolean;
  supportsParallelTools: boolean;
  strictTools: boolean;
  /**
   * Whether the pinned link is the local `llama-server` — i.e. whether
   * the `/props` profile in hand describes the model that will serve
   * this turn. Only the pin can answer it: `localBackend.isActive()`
   * describes the ACTIVE provider, which on a pinned Fusion worker turn
   * is the orchestrator's cloud leg. Optional so legacy / test wiring
   * that predates it still type-checks; absent falls back to the active
   * provider's answer, which is what every single-leg run already did.
   */
  isLlamaServer?: boolean;
}

export interface MemoryContextProviderInput {
  sessionId: string;
  userMessage: string | null;
  toolResultSummaries?: readonly string[];
  signal: AbortSignal;
  /**
   * v2.5 (Phase A — config v18). Trailing
   * user/assistant exchanges projected from `SessionState.turns`,
   * supplied by the agent loop. Decorators (e.g. the heuristic-gated
   * query rewriter under `src/memory/retrieve/`) read this field to
   * resolve referential follow-ups against the recent context.
   *
   * The default provider ignores this field — older callers stay
   * byte-stable. The list does NOT include the just-arrived user
   * message — that is in `userMessage` instead.
   */
  recentTurns?: readonly { role: "user" | "assistant"; text: string }[];
}

export interface MemoryContext {
  recalled: readonly MemoryEntry[];
  index: readonly MemoryIndexEntry[];
  /**
   * Memory-v2 phase 5. Top-K pointer rows from `LessonStore` for the
   * current turn. Optional so phase 1A/B/2/3/4 providers stay
   * source-compatible — missing field is treated as "no lessons".
   */
  lessons?: readonly LessonIndexEntry[];
  /**
   * Memory-v2 phase 7b. Top-K pointer rows from `ProcedureStore`
   * for the current turn. Optional so older providers stay
   * source-compatible. Rendered as `### procedures` between
   * `### lessons` and `### memory-index` in the variable tail.
   */
  procedures?: readonly ProcedureIndexEntry[];
}

export interface MemoryContextProvider {
  buildMemoryContext(
    input: MemoryContextProviderInput,
  ): Promise<MemoryContext> | MemoryContext;
}

/**
 * Memory-v2 phase 6. Outcome signal for `LessonLifecycleHook`.
 * `reply` and `finish` are positive; `failed` is negative;
 * `cancelled` / `max_steps` are filtered out by the caller before
 * invoking the hook (so implementations only see informative
 * outcomes).
 */
export type LessonLifecycleOutcome = "success" | "failure";

export interface LessonLifecycleHook {
  /**
   * Bump `success_count` / `failure_count` for each surfaced lesson
   * id, once per turn. Implementations must be idempotent — the
   * loop deduplicates ids before invoking the hook, but a
   * paranoid implementation is welcome to dedupe again.
   */
  recordTurnOutcome(args: {
    sessionId: string;
    surfacedLessonIds: readonly number[];
    outcome: LessonLifecycleOutcome;
  }): void;
}

/**
 * The turn's side of the steering inbox. Declared structurally (like
 * {@link MemoryContextProvider}) so `src/agent/` does not import from
 * `src/runtime/`, which imports it.
 *
 * The loop owns the window in which steering is accepted: `open` when
 * the turn starts, `drain` at every step boundary, `closeAndDrain`
 * exactly once on the way out. `closeAndDrain` is what makes "the turn
 * can still pick messages up" and "the last drain has happened" the
 * same fact — see the comment on `SteeringInbox.accepting`.
 */
export interface SteeringChannel {
  open(sessionId: string): void;
  drain(sessionId: string): readonly string[];
  closeAndDrain(sessionId: string): readonly string[];
}

/**
 * Why a task stopped without the model closing it. The ceilings are the
 * loop's own; `credit_exhausted` is the provider's — the account cannot
 * pay for the next request, so the turn parks where it is and resumes
 * after a top-up, the same way as after a ceiling. `cost_ceiling` is the
 * task's spend budget (`taskMaxCostUsd`): it ends the task through the
 * same reserved summary step as `time_ceiling`.
 */
export type TaskStopCause =
  | "step_ceiling"
  | "time_ceiling"
  | "cost_ceiling"
  | "no_progress"
  | "credit_exhausted";

export interface RunTurnOptions {
  /** Frozen policy for this turn, its workers and background reflection. */
  modelModePolicy?: import("../llm/model-mode.js").ModelModePolicy;
  /**
   * Steps in one leg — the checkpoint interval, not the end of the work.
   * The loop reports progress here and carries on; what ends a task is
   * `taskMaxSteps` / `taskMaxDurationMs` (or the model finishing).
   */
  maxSteps: number;
  /**
   * Hard ceiling on steps for this task. Defaults to
   * `config.agent.task.maxSteps`; a durable task record passes its own.
   */
  taskMaxSteps?: number;
  /** Wall-clock ceiling. Defaults to `config.agent.task.maxDurationMs`. */
  taskMaxDurationMs?: number;
  /**
   * Spend ceiling in USD (ATO-1108). Defaults to
   * `config.agent.task.maxCostUsd`; `0` means no cap. Checked after each
   * step's completion is priced (`AgentLoopDependencies.priceCompletion`):
   * once the turn's spend reaches it, the next step is the reserved
   * summary step and the task stops with `stopCause: "cost_ceiling"`.
   * Unpriced completions (a local model) count as $0.
   */
  taskMaxCostUsd?: number;
  /**
   * The setting `taskMaxCostUsd` came from, named by a `cost_ceiling`
   * stop as the one to raise (ATO-2802). Absent:
   * `agent.task.maxCostUsd`. A local-first turn's cloud ceiling
   * (`llm.fallback.localFirstMaxTurnUsd` / `localFirstMaxDayUsd`) sets it.
   */
  taskMaxCostSetting?: string;
  /**
   * Re-plan cadence in steps (ATO-609). Defaults to
   * `config.agent.task.replanEveryNSteps`; `0` is off. See
   * `src/agent/plan/replan-cadence.ts`.
   */
  replanEveryNSteps?: number;
  /**
   * Carry on past a leg boundary while the work progresses. Defaults to
   * `config.agent.task.autoContinue`; `false` restores the historical
   * "stop at `maxSteps`" behaviour for a caller that wants one leg only.
   */
  autoContinue?: boolean;
  /**
   * Wait out a provider outage instead of failing the turn. Defaults to
   * `config.agent.providerWait.enabled`; `false` is the old behaviour.
   */
  providerWaitEnabled?: boolean;
  /** Wait budget for one outage. Defaults to `config.agent.providerWait.maxWaitMs`. */
  providerWaitMaxMs?: number;
  signal: AbortSignal;
  /** Optional new user message to append before stepping. */
  userMessage?: string;
  /**
   * The operator's request behind this turn, as the runtime records it
   * for the workers' briefs (`pickOriginalRequest`). Reaches every step's
   * prompt as `### request` once the packer has dropped the user turn
   * that carried it, so a repair turn still sees the spec. Absent in
   * test / legacy wiring, where nothing is pinned.
   */
  originalRequest?: string;
  /**
   * The serving route changed since this session's previous turn: the
   * runtime's note saying so (`prompt/route-change-note.ts`). Reaches
   * every step of this turn as `### route`; the runtime computes it
   * once per change, so the next turn carries none.
   */
  routeNote?: string;
  /**
   * What the user's UserPromptSubmit hooks printed for this
   * turn (ATO-2198, `hooks/session-hook-engine.ts`). Reaches every step of
   * this turn as `### hook-context`, after the conversation; the next turn
   * carries only what its own hooks print.
   */
  hookContext?: string;
  /**
   * What the user's SessionStart hooks printed for this session (ATO-2198).
   * Passed on every turn of the session, rendered as `### hook-session-start`
   * after the conversation; unlike `hookContext` it is not retracted when
   * the next turn starts.
   */
  sessionHookContext?: string;
  /**
   * The surface that shows this turn's reply (terminal, desktop,
   * Telegram, Discord), from the turn's origin. Reaches every step's
   * stable prefix as `### answer-style` (`prompt/answer-style.ts`).
   * Absent, no block.
   */
  answerChannel?: import("../prompt/answer-style.js").AnswerChannel;
  /**
   * Reasoning effort for every completion of this turn, mapped per
   * provider family by the body builder. A fusion worker's
   * `workerReasoning`; absent, the provider's default.
   */
  reasoningEffort?: ReasoningEffort;
  /**
   * The reasoning level a person picked for this chat (ATO-490, the
   * desktop composer's switch). Beats `reasoningEffort` and the model's
   * `params` on a cloud model that reasons, and sets the think budget of
   * a local grammar-served one (`reasoning-levels.ts`). Absent ("Auto"),
   * every completion is built as before.
   */
  reasoningOverride?: ReasoningEffort;
  /**
   * Output ceiling for every completion of this turn, below the
   * provider's own. A fusion worker's `workerMaxOutputTokens`; the
   * truncation retry's per-step cap still wins over it.
   */
  maxOutputTokens?: number;
  /**
   * Pin every completion of this turn to one configured provider id.
   * The step is built for that link's transport (via
   * `AgentLoopDependencies.resolveLlmSlice`) and the request bypasses
   * the fallback chain (see `LlmStreamParams.providerId`). A fusion
   * worker turn sets this to the local leg while the orchestrator turn
   * on the parent session keeps the active (cloud) provider.
   */
  providerId?: string;
  /**
   * With `providerId`: the chat model this turn asks that provider for,
   * instead of the one its config entry names (ATO-1148: a project's own
   * cloud model). Cloud links only; the runtime refuses it on a local
   * one, whose model is one per agent. Nothing is written to the config
   * and the active provider does not move, so chats running at the same
   * time keep their own model. Ignored without `providerId`.
   */
  model?: string;
  /**
   * The turn leaves no durable trace in the memory fabric: no recall or
   * per-step memory refresh, no end-of-turn reflection, no lesson
   * lifecycle bump. For fusion worker sessions — throwaway state whose
   * transcript the orchestrator reads once and discards; letting it
   * reflect would write the worker's half-context into the operator's
   * long-term memory. Mid-turn steering is unaffected.
   */
  ephemeral?: boolean;
  /**
   * Memory is read as usual (recall, the profile in the prompt) but the
   * turn writes nothing to it: no end-of-turn reflection (notes, lessons,
   * procedures), no lesson lifecycle bump, and the `memory.*` write tools
   * are hidden (`memoryReadOnlyToolFilter`, applied by the runtime turn
   * service). For `skill eval` (ATO-1098): a run with a skill and a run
   * without it must not reach each other through the person's memory.
   */
  memoryReadOnly?: boolean;
  /**
   * Hide tools from this turn. Applied to the descriptors handed to every
   * step, composed with the finalization-step filter, so under native
   * tools the hidden tool also leaves the wire payload — the step builds
   * `tools` from the same descriptors. The two terminal tools are the
   * exception: the OpenAI adapter appends `reply` / `finish` to the wire
   * unconditionally, so filtering them only hides them from the prompt
   * catalog. Used to keep a worker from delegating further, scheduling,
   * or writing memory.
   */
  toolFilter?: (name: string) => boolean;
  /**
   * The turn's tool role (`src/tools/tool-roles.ts`): which tools the
   * prompt describes in full, the native wire carries and the local
   * grammar admits without a `tool.view` first. A fusion worker passes
   * `builder`. Absent, an orchestrator turn in fusion mode is
   * `orchestrator` and every other turn is `full` — the whole catalog,
   * byte-identical to before roles existed.
   */
  toolRole?: ToolRole;
  fusionReceipt?: { due: boolean; mode?: "result"; notice?: string; resultWrite?: import("../tools/tool-registry.js").ResultWrite };
  /**
   * What the turn does when the managed local model runs out of memory
   * (ATO-334): `ask` the person first (a chat they are watching), or
   * restart it with a smaller window on its own (`auto`, the default: a
   * scheduled task, a Telegram or Discord chat, a headless run, where
   * there is nobody to answer).
   */
  localOutOfMemory?: "ask" | "auto";
  /**
   * Called after every completed step that does not end the turn, with
   * the session as it now stands (ATO-1109). The runtime writes it to
   * the session store with the turn's progress marker, so a crash or a
   * kill mid-turn loses at most the step in flight. A throw is logged
   * and ignored (`turn/turn-checkpoint.ts`).
   */
  onStepCheckpoint?: (session: SessionState, step: StepCheckpoint) => void;
  /**
   * Goal mode (ATO-451): keep working, round after round, until the
   * acceptance list is green. Not read by the loop itself: the runtime
   * wraps the loop's turns in the goal controller (`./goal/`), which runs
   * `checks` after each round, asks a judge about `criteria`, and starts
   * the next round with what is still open, up to `maxRounds` rounds and
   * `maxTokens` tokens (ATO-1036; `0` or absent, no token cap).
   */
  goal?: import("./goal/goal-types.js").GoalSpec;
}

/** One completed step, as `RunTurnOptions.onStepCheckpoint` reports it. */
export interface StepCheckpoint {
  /** Index of the step that just completed. */
  stepIndex: number;
  /** Steps completed in this turn so far, this one included. */
  stepsTaken: number;
}

/** Why a `runTurn` invocation returned. */
export type AgentLoopReason =
  "reply" | "finish" | "max_steps" | "cancelled" | "failed";

export type AgentLoopEvent =
  | CompactionEvent
  /**
   * The session's spend or the account's rate-limit reading changed
   * (ATO-569). Emitted by the runtime after each completion that reported
   * usage or limits; carries the whole snapshot, so a consumer only ever
   * replaces what it holds. Scoped by `sessionId` like the compaction
   * events: the runtime may emit it for a session other than the one a
   * surface is showing.
   */
  | { type: "usage_updated"; sessionId: string; usage: SessionUsageState }
  | { type: "user_message"; text: string }
  /**
   * A message the user sent mid-turn was folded into the prompt for
   * step `stepIndex`. Distinct from `user_message`, which marks the
   * message that *started* the turn — UIs render this one inline in the
   * running turn rather than as the opening of a new one.
   */
  | { type: "steer_applied"; text: string; stepIndex: number }
  | { type: "turn_started"; turnIndex: number }
  /**
   * A one-line guess at what the user will want next, written after the
   * turn ended (ATO-995). Surfaces show it greyed in an empty composer;
   * Tab puts it in the buffer. Never sent to the model by itself.
   */
  | { type: "next_step_suggestion"; text: string }
  | {
      type: "turn_finished";
      turnIndex: number;
      reason: AgentLoopReason;
      stepCount: number;
      durationMs: number;
    }
  | {
      /**
       * The provider stopped answering and the turn is parked rather
       * than failed: the same step will be retried after `nextRetryMs`.
       * Fired once per wait, so a UI can show a live "waiting" state
       * instead of nine mystery failures in a row.
       */
      type: "provider_waiting";
      attempt: number;
      waitedMs: number;
      maxWaitMs: number;
      nextRetryMs: number;
      reason: string;
      /**
       * What the failure was, from the error itself rather than its
       * message — the part a UI may word. `reason` stays the raw line
       * for logs and traces.
       */
      cause?: ProviderWaitCause;
      /**
       * The errno-like code the transport left on the failure's `cause`
       * chain (`ECONNREFUSED`, `ETIMEDOUT`, `ENOTFOUND`, `ECONNRESET`,
       * `UND_ERR_SOCKET`, …), as `readErrnoCode` reads it. `reason` is
       * often a bare `fetch failed`, which looks the same for a local
       * server that is not running (refused) and a network that is down
       * (unreachable, timed out); this is the fact that tells them apart
       * in a trace or a log. Absent when the transport left no code.
       */
      causeCode?: string;
      /**
       * The provider link the turn is waiting on: the one whose failure
       * parked it. With a fallback chain that is the last link tried,
       * often not the provider the user picked (a stopped local server
       * the chain appended after a cloud one). Absent when the failure
       * did not come through the chain or a pinned link.
       */
      providerId?: string;
      /**
       * The links that failed before the one waited on, in the order
       * they were tried, each with its own cause. The provider the user
       * picked is usually the first, and why it failed (an account out
       * of funds, a refused key) is the part a UI says before the link
       * it waits on (item 40). Absent when nothing failed before it.
       */
      fallbackFailures?: readonly ProviderWaitFailure[];
    }
  | {
      /** The provider answered again; the parked turn is running on. */
      type: "provider_recovered";
      waitedMs: number;
    }
  | {
      /**
       * The managed local model ran out of memory (ATO-334). `asking`:
       * the person is asked (`questionId` is answered through the
       * approval surface, `options` are the answers); `restarting`: the
       * model is being restarted with `nextContextWindow`; `restarted`:
       * it is back and the step is retried; `stopped`: the turn ends
       * with `message`. `message` is the sentence for the chat.
       */
      type: "local_model_out_of_memory";
      phase: "asking" | "restarting" | "restarted" | "stopped";
      /** The window the model ran out of memory with; `0` when unknown. */
      contextWindow: number;
      /** The window a restart uses; `null` when none is left to try. */
      nextContextWindow: number | null;
      /** Restarts this turn, counting this one. */
      attempt: number;
      maxAttempts: number;
      message: string;
      questionId?: string;
      options?: readonly LocalOutOfMemoryChoice[];
    }
  | {
      /**
       * The provider's error body says the account cannot pay
       * (`credit_balance_exhausted`, `insufficient_credits`, a 402
       * naming credit). The turn stops where it is, resumable after a
       * top-up — `loop_completed` follows with `max_steps` and the
       * session records `task_stopped:credit_exhausted`. `provider` is
       * the link that said so.
       */
      type: "credit_exhausted";
      provider: string;
      code: string;
      message: string;
    }
  | {
      /**
       * The provider refused the request for step `stepIndex` as too
       * large for its context window, and the same step is being
       * retried with the conversation fitted to `contextWindow`
       * (`source: "provider"`: the number the server named;
       * `"estimate"`: most of the refused prompt's estimate). Either the
       * native-tools repack (which also remembers the window) or the
       * turn's one overflow compaction (which remembers only a window
       * the server named) fired it. Once per step; a second refusal
       * fails the turn.
       */
      type: "prompt_repacked";
      stepIndex: number;
      contextWindow: number;
      source: "provider" | "estimate";
      promptTokens: number;
    }
  | {
      /**
       * The completion for step `stepIndex` came back cut off, and the
       * same step is being retried with a different request: a notice
       * asking for a shorter reply plus a larger reply cap, a held cap,
       * or a prompt re-packed to the context window the server just
       * revealed. Fired once per retry; once the step's or the turn's
       * retries are spent (`planTruncationRetry`), the next cut fails
       * the turn with the cause in the message.
       */
      type: "completion_truncated";
      stepIndex: number;
      cause: TruncationCause;
      completionTokens: number;
      promptTokens: number;
      /** The cap the cut request carried; absent when it carried none. */
      requestedMaxTokens?: number;
      /** The cut reply was a loop (`TruncationDetail.repetitive`). */
      repetitive?: true;
      retry: TruncationRetry;
    }
  | {
      /**
       * The completion for step `stepIndex` could not be parsed into
       * tool calls, and the turn is spending another step on it instead
       * of ending: the next prompt carries a `### notice` naming the
       * rejection. Fired once per recovery; `attempt` counts them within
       * the turn, `budget` is the ceiling after which the turn fails.
       */
      type: "parse_failure_recovered";
      stepIndex: number;
      attempt: number;
      budget: number;
      reason: string;
    }
  | {
      /**
       * A provider time limit ended a long reply to step `stepIndex` and
       * the step is being retried with a notice asking for a shorter
       * one. Not an outage: the provider is answering. `attempt` counts
       * within the step, `budget` is the ceiling after which the turn
       * fails.
       */
      type: "reply_time_limit_retried";
      stepIndex: number;
      attempt: number;
      budget: number;
      reason: string;
    }
  | {
      /**
       * The completion for step `stepIndex` came back with nothing in
       * any channel, and the turn is spending another step on it rather
       * than ending: the next prompt carries a `### notice` saying the
       * reply was empty. Its own type rather than a
       * `parse_failure_recovered` with an odd reason — there was no
       * output to reject, and the operator line has to say so.
       */
      type: "empty_completion_recovered";
      stepIndex: number;
      attempt: number;
      budget: number;
    }
  | {
      /**
       * A leg of the task finished and the work is continuing. Fired at
       * every `maxSteps` boundary that does not end the task, so a long
       * job reports itself instead of going quiet for an hour.
       */
      type: "task_continued";
      stepsTaken: number;
      elapsedMs: number;
      stepCeiling: number;
    }
  | {
      /**
       * A long tool call reporting how far it got (`video.generate`: a
       * clip takes minutes). Emitted by the tool through the runtime in
       * the session's frame, throttled by the tool; not produced by
       * `AgentLoop` itself. `label` is one plain line for the running
       * card; `fraction` is 0..1 and, for a cloud clip, only Core's
       * time-based guess.
       */
      type: "tool_progress";
      tool: string;
      fraction: number;
      elapsedMs: number;
      label: string;
      /**
       * ATO-2444: one slide `os.fs.write_pptx` has laid out, for a host
       * to draw as a thumbnail while the deck is built (and while its
       * approval card is open). Absent for every other tool.
       */
      slide?: ToolProgressSlide;
    }
  | {
      /**
       * One leg of a fusion turn started, ran a tool, ended, or was cut
       * short. Emitted by `fusion.delegate` in the PARENT session's
       * frame, never a worker's: a worker session has no recorder, no
       * event hook and no UI, so an event tagged with its id would reach
       * nobody. This is the only window the operator has into a fan-out
       * that can occupy the orchestrator's turn for minutes.
       *
       * Not produced by `AgentLoop` itself — it rides this union because
       * the runtime's event fan-out and every UI reducer are typed on it.
       */
      type: "fusion_worker";
      taskId: string;
      title: string;
      /**
       * `usage` is not a line: it carries a fresh `contextTokens` for the
       * live worker row and the feed renders nothing for it.
       */
      phase:
        | "started"
        | "tool"
        | "usage"
        | "escalated"
        | "finished"
        | "failed"
        | "cancelled";
      /**
       * Which leg this line is about. `worker` when absent, so the
       * event's original shape still reads correctly. The orchestrator
       * uses it to claim its own `fusion.delegate` call: without it the
       * whole fan-out block reads as if nothing but workers ran.
       */
      role?: "worker" | "orchestrator";
      /**
       * The model this leg is running — `runMode.workerModel` /
       * `.orchestratorModel`, falling back to the provider id when the
       * resolver has no label. Never a guess: a UI that invented a name
       * here would be attributing spend to the wrong model.
       */
      model?: string;
      /**
       * `phase: "usage"` only: how full this worker's context is, as its
       * last completion counted it — `timing.promptTokens`, the figure
       * the composer's context chip takes from `llm_completed` (llama.cpp
       * `prompt_n + tokens_cached`, so a warm KV cache is not
       * under-counted). Measured, never estimated.
       */
      contextTokens?: number;
      /**
       * `phase: "usage"`: tokens this worker has spent so far (prompt +
       * reply, every completion), and what they cost when its model is
       * priced — escalations included (ATO-947 / TUI row).
       */
      tokens?: number;
      spentUsd?: number;
      /**
       * `phase: "usage"`: the reply part of `tokens` — what this worker
       * generated, every completion summed (ATO-78). The prompt part is
       * re-read on every step, so `tokens` alone mostly measures context.
       */
      tokensOut?: number;
      /**
       * The step budget this worker runs under (`maxSteps`, clamped), on
       * `started`, `usage` and the end line, so the row can say
       * `12/40 steps` (ATO-1364).
       */
      stepBudget?: number;
      /**
       * Distinct files this worker has written so far, on `usage` and
       * the end line (ATO-1364, `worker-files-written.ts`).
       */
      filesWritten?: number;
      /**
       * End lines (`finished` / `failed` / `cancelled`): the task's own
       * status, so the row can say why it came back — `needs_orchestrator`,
       * `max_steps`, `timeout` — where the phase only says it ended.
       */
      status?: WorkerTaskStatus;
      /** `phase: "tool"` only: the tool this leg just started. */
      tool?: string;
      /**
       * The orchestrator's estimate for this task, in seconds, when it
       * gave one (`tasks[].etaSeconds`). Advisory: the live readout
       * puts it beside the elapsed time so "42s" can be read as fast or
       * slow. Nothing is scheduled or timed out against it.
       */
      etaSeconds?: number;
      /** Steps completed: the end line's total, and live on `usage`. */
      stepCount?: number;
      durationMs?: number;
      /** One line about the outcome; the worker's reply, clipped. */
      summary?: string;
      /**
       * `phase: "escalated"`: what that escalation cost, when the
       * escalation model is priced (ATO-942).
       */
      costUsd?: number;
      /**
       * `phase: "started"` only (ATO-1754): the message this worker's
       * turn was started with, as it was sent (`renderWorkerBrief` plus
       * any suffix), clipped at `FUSION_WORKER_BRIEF_EVENT_CHARS`. Lets
       * a UI show what the orchestrator actually asked of the worker.
       */
      brief?: string;
      /**
       * `phase: "started"` only (ATO-1754): why the task did not run on
       * the model it asked for (a role with no model configured, a second
       * local model this machine is not marked to hold), the same words
       * the orchestrator's result row carries. Absent when it ran where
       * it asked to.
       */
      modelNote?: string;
    }
  /** `### profile` was clipped at `memory.profile.maxTokens` (issue #407). */
  | ProfileClippedEvent
  /**
   * The stable prefix differs from the previous step of the same
   * session (ATO-316): which sections, and whether the runtime caused it.
   */
  | PrefixDriftEvent
  /** The packer left older history out of the prompt (ATO-295). */
  | HistoryTrimmedEvent
  /**
   * A tool was left out of this turn's requests: the server refused its
   * JSON schema (ATO-1417). Once per tool per turn.
   */
  | ToolDisabledEvent
  /**
   * The subscription CLI that answered is older than Atomic Agent
   * supports (ATO-2523). Once per session and CLI.
   */
  | CliOutdatedEvent
  | { type: "step_started"; stepIndex: number }
  | {
      type: "step_finished";
      stepIndex: number;
      summary: string;
      durationMs: number;
      /**
       * The turn's estimated USD spend so far (ATO-1108), present once a
       * priced step has run. Lets a watcher show spend against a
       * `taskMaxCostUsd` budget without pricing completions itself.
       */
      spendUsd?: number;
      /**
       * The step kept a `reply` batched with work tools as a progress
       * note and the turn went on (`progress-note-reply.ts`).
       */
      progressNote?: true;
      /**
       * The step ran under a stalled Fusion review (`review-stall.ts`):
       * `steps` read-only steps had passed without a fan-out, and the
       * step carried the notice (`notice`) or admitted only
       * `fusion.delegate` / `reply` / `finish` (`cut`).
       */
      reviewStall?: ReviewStallSignal;
    }
  | { type: "llm_event"; event: StepEvent }
  | {
      /**
       * Fired once per detected no-progress run. Carries the tool name and
       * the length of the identical-step streak. The runtime will inject a
       * one-shot notice into the next prompt; UIs can use this event to
       * flag the turn visually.
       */
      type: "loop_detected";
      tool: string;
      count: number;
      stepIndex: number;
      /** Graduated severity from the `ToolLoopTracker`. */
      level?: "warn" | "critical" | "breaker";
      /**
       * `breaker` only: the shared failure-catalog entry for the stop
       * (`same_call_repeated` / `loop_detected`), so a host words it and
       * picks its button from the same list as `loop_failed` (ATO-384).
       */
      failure?: FailureVerdict;
      /** Which sub-detector fired. */
      detector?:
        | "generic_repeat"
        | "no_progress"
        | "wandering"
        | "test_repeat"
        | "read_repeat"
        | "outcome_repeat";
      /**
       * `read_repeat` only: the resolved file, the range that read
       * returned, and the fingerprint on either side of it (equal ⇒ the
       * content did not change, which is what makes the read redundant).
       * Line numbers and a path — never file content.
       */
      read?: {
        path: string;
        startLine: number;
        endLine: number;
        previousFingerprint: string;
        fingerprint: string;
      };
    }
  | {
      type: "loop_completed";
      reason: AgentLoopReason;
    }
  /**
   * Terminal failure for the turn. `category` follows the canonical
   * LLM-failure taxonomy (see `src/llm/reliability/`); downstream
   * consumers never need to classify the error themselves.
   * `outage` is the provider-outage wait the turn had spent when it
   * failed (zero when it never parked); error reporting tags it. Its
   * `engineVerdicts` are the local engine readings the wait decided on,
   * first and last (ATO-1432), when it read any.
   * `failure` is the shared failure-catalog entry (ATO-384): a stable
   * `cause` id, a plain `phrase` to show, and the `action` button that
   * helps. Set by the agent loop on every failure; optional only so an
   * older emitter stays valid.
   */
  | {
      type: "loop_failed";
      error: Error;
      category: LlmFailureCategory;
      outage?: { waitedMs: number; attempts: number; engineVerdicts?: EngineWaitVerdicts };
      failure?: FailureVerdict;
    }
  /**
   * The provider fallback chain changed the active provider for this
   * turn. `direction: "away"` = the primary was unreachable and we
   * switched to a fallback; `direction: "back"` = a throttled probe found
   * the primary healthy again and we returned to it. Emitted at most once
   * per state transition (never on sticky turns). See ../llm/docs/fallback.md.
   */
  | {
      type: "provider_switched";
      direction: "away" | "back";
      from: string;
      to: string;
      reason: string;
      /** The failure's kind, read off the error (`falloverCause`). */
      cause?: "billing" | "auth" | "spend-limit" | "other";
      /** The failure-catalog cause behind an "away" (ATO-483). */
      failure?: FailureCauseId;
      /** The fallback link's model, when its entry names one. */
      toModel?: string;
    }
  /**
   * A memory sub-call (reflection, link generation, voting, query
   * rewriting) timed out or failed several times in a row for this
   * session. Emitted by the runtime, not the loop — those sub-calls run
   * fire-and-forget — and at most once per session and sub-call kind.
   * `message` is the operator notice; `setting` the config key it names.
   * See ../memory/docs/formation.md for sub-call ownership.
   */
  | ({ type: "memory_health_warning" } & MemoryHealthWarning);

export interface RunTurnResult {
  session: SessionState;
  reason: AgentLoopReason;
  stepCount: number;
  /**
   * Set when a ceiling — not the model — ended the task: always on
   * `max_steps`, and on a `reply` / `finish` produced by the forced
   * finalization step (the last step the step or time ceiling allows,
   * where only the terminal tools are offered). A reply written there
   * summarises how far the work got; it is not evidence the work
   * finished. Absent when the model ended the turn on an ordinary step,
   * and on `cancelled` / `failed`. A fusion worker reads it to report
   * `max_steps` rather than `ok` for a worker that ran out of steps and
   * said so in its reply.
   */
  stopCause?: TaskStopCause;
  /**
   * Steering messages that were pushed but never reached a step — the
   * turn ended (or was cancelled) before the loop could drain them.
   * Callers MUST re-route these, normally onto their own message queue,
   * otherwise a message the user watched being accepted vanishes. Empty
   * on every ordinary turn.
   */
  undelivered?: readonly string[];
  /**
   * Tokens the turn's LLM calls reported, summed by the runtime's turn
   * usage meter. Set by `runtime.runTurn` on a person's turn when the
   * provider reported usage; absent on scheduler and fusion turns and
   * when no call reported any, so a missing figure never reads as zero.
   */
  usage?: {
    promptTokens: number;
    completionTokens: number;
    /**
     * The turn's streamed generation time and the output tokens it
     * produced (`TurnUsageSnapshot.generation`, ATO-1186): the reply
     * speed. Absent when no completion was timed.
     */
    generation?: { completionTokens: number; durationMs: number };
  };
  /**
   * Estimated USD the turn's own step completions cost (ATO-1108),
   * priced through `AgentLoopDependencies.priceCompletion`. `0` when
   * nothing priced ran (a local model); absent when no pricing seam is
   * wired. Sub-calls outside the step loop (memory, compaction) and
   * fusion workers' own turns are not included.
   */
  spendUsd?: number;
  /**
   * Where the goal stands after a goal-mode run (`RunTurnOptions.goal`):
   * its status, per-criterion marks and rounds used. Absent on an
   * ordinary turn and when the operator cleared the goal mid-run.
   */
  goal?: import("./goal/goal-types.js").GoalState;
}

/**
 * ATO-2444: a slide of the deck `os.fs.write_pptx` is building, as a
 * host draws it small: its place, the layout it got, and its text
 * already clipped for a thumbnail (`pptx-slide-progress.ts`).
 */
export interface ToolProgressSlide {
  /** 0-based. */
  index: number;
  count: number;
  layout: string;
  title: string;
  subtitle?: string;
  /** The first bullets kept on the slide, clipped; sub-points start with two spaces per level. */
  bullets: string[];
  /** The slide's picture, table or chart, when it has one. */
  visual?: "image" | "table" | "chart";
  /** Bullets moved to the speaker notes to fit. */
  moved: number;
  theme: string;
  /** Six hex digits, when the deck names an accent colour. */
  accent?: string;
}
