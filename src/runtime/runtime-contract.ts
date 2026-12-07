import type { TurnCheckpointOptions } from "./turn-checkpoints.js";
import type { InterruptedTurns } from "./interrupted-turns.js";
import type { CompactionResult, SessionCompaction } from "../session/session-compaction.js";
import type { BuiltPrompt } from "../prompt/build-prompt-types.js";
import type { AtomicAgentConfig } from "../config/index.js";
import type { LlmStreamParams } from "../agent/step/step-contract.js";
import type { TurnController } from "./turn-controller.js";
import type { SteeringInbox } from "./steering-inbox.js";
import type { TurnEventHook, TurnOrigin } from "./turn-controller.js";
import type { AnswerChannel } from "../prompt/answer-style.js";
import type { ChannelStatus } from "./channel-status.js";
import type { TelegramChannel } from "../channels/telegram/index.js";
import type { DiscordChannel } from "../channels/discord/index.js";
import type { SwarmRegistry } from "../channels/swarm/index.js";
import type { ChannelRegistry } from "../channels/channel-registry.js";
import type { BotFactory } from "../channels/telegram/index.js";
import type { McpElicitationPort, McpManager } from "../mcp/index.js";
import type { CompletionResult, StreamChunk } from "../llm/llama-server-client.js";
import type { SlotManager } from "../llm/slot-manager.js";
import type { EgressSnapshot } from "../llm/offline-network.js";
import type { ApprovalGate } from "../approval/approval-gate.js";
import type { ApprovalLevel } from "../approval/approval-level.js";
import type { ApprovalHandler } from "../approval/approval-router.js";
import type { ToolRegistry } from "../tools/tool-registry.js";
import type { BackgroundJobsControl } from "../tools/os/index.js";
import type { BrowserBackend } from "../tools/browser/browser-backend.js";
import type { FileIndexApi } from "../tools/files/index.js";
import type { ShellJobHostControls } from "../tools/os/shell/shell-job-host.js";
import type { MentionServices } from "../mentions/index.js";
import type { ToolRole } from "../tools/tool-roles.js";
import type { ProviderRegistry } from "../llm/provider/index.js";
import type { ReasoningEffort } from "../llm/provider/completion-types.js";
import type { MemoryStore } from "../memory/memory-store.js";
import type { ProfileStore } from "../memory/profile-store.js";
import type { LessonStore } from "../memory/lessons/lesson-store.js";
import type { ProcedureStore } from "../memory/procedures/procedure-store.js";
import type { LinkStore } from "../memory/links/index.js";
import type { VoteStore } from "../memory/voting/index.js";
import type { SkillRegistry } from "../skills/skill-registry.js";
import type { CapabilitiesSummary, SkillCatalogEntry, ToolDescriptor } from "../prompt/stable-prefix.js";
import type { AgentLoop } from "../agent/agent-loop.js";
import type { AgentLoopEvent, RunTurnResult } from "../agent/agent-contract.js";
import type { GoalSpec, GoalState } from "../agent/goal/index.js";
import type { SessionStore, FusionWorkerMeta, SessionState } from "../session/index.js";
import type { SessionProject } from "../session/session-project.js";
import type { TaskRunner, TaskStore } from "../tasks/index.js";
import type { Scheduler } from "../scheduler/index.js";
import type { WebhookSessionStore } from "../http/webhook-session-store.js";
import type { StructuredLogger } from "../tracing/structured-logger.js";
import type { IncognitoDiscardOutcome } from "./incognito-sessions.js";
import type { LogSink } from "../tracing/structured-logger.js";
import type { MetricSink } from "../tracing/metrics-collector.js";
import type { AgentMetrics } from "../tracing/agent-metrics.js";
import type { TraceSink } from "../tracing/trace/index.js";
import type { ApprovalRequest } from "../approval/approval-gate.js";
import type { AnalyticsDisabledVia, AnalyticsSurface, AppClosedHow, UiActionVia, UpdateCheckedContext, UpdateInstalledContext } from "../analytics/index.js";
import type { BrokenPipePolicy, LoopbackResetPolicy } from "../error-reporting/index.js";


export interface RuntimeEventHandlers {
  /**
   * Global event sink, fired for every turn on every session. The
   * second argument names the session the event belongs to (from the
   * per-turn `AsyncLocalStorage` frame) so a host rendering a single
   * session — the TUI — can drop events from turns running in the
   * background instead of painting them into the wrong transcript. It
   * is absent for events emitted outside a turn frame.
   */
  onAgentEvent?: (event: AgentLoopEvent, sessionId?: string) => void;
  onApprovalRequest?: (request: ApprovalRequest) => void;
  /**
   * `entries` is the rebuilt catalog, `dropped` how many installed
   * skills `skills.catalogTokenBudget` left out of it. Hosts that
   * display a count need both: an install can push the catalog over the
   * budget, so the number they show has to be able to stop growing and
   * say why (issue #466). Handlers written against the one-argument
   * signature keep working — the extra argument is simply ignored.
   */
  onSkillRegistryChange?: (
    entries: SkillCatalogEntry[],
    dropped: number,
  ) => void;
  /**
   * Optional sink for remote-control channel lifecycle changes (e.g.
   * Telegram). Fires on every observable transition (`starting →
   * up`, `up → down`, `disabled → starting`, …). Hosts that ignore
   * this handler keep working — the runtime never blocks on it.
   */
  onChannelStatus?: (status: ChannelStatus) => void;
  /**
   * How an MCP server's `elicitation/create` (pick an account, confirm,
   * fill a small form) reaches a person (ATO-704). Only when set do MCP
   * clients advertise the `elicitation` capability. The port declares
   * its `surface`: `interactive` (desktop, TUI) waits until answered,
   * `remote-chat` (Telegram, Discord) declines after 5 minutes, `none`
   * (unattended task, headless) declines at once. The port is called
   * outside any turn frame, so the host decides who is there; every
   * failure is sent to the server as `decline` / `cancel`, never accept.
   */
  onMcpElicitation?: McpElicitationPort;
  logSinks?: LogSink[];
  metricSinks?: MetricSink[];
  /**
   * Extra destinations for `TraceEvent`s produced by the recorder. Always
   * combined with the default NDJSON sink (when tracing is active) — set
   * to an empty array to keep only the on-disk sink, or pass custom sinks
   * (e.g. `createTraceNdjsonSidecarSink`) to relay traces to embedding
   * hosts.
   */
  traceSinks?: TraceSink[];
}


export interface CreateAgentRuntimeOptions {
  workingDir: string;
  /**
   * Boot value for the approval ladder (1 = ask for everything … 5 =
   * approve everything). Entry points resolve it from the persisted
   * `agent.approvalLevel` plus `--no-approval` (which forces 5); the
   * live value afterwards is owned by the ApprovalGate.
   */
  approvalLevel: ApprovalLevel;
  handlers?: RuntimeEventHandlers;
  /**
   * Default activation state for tracing when
   * `config.tracing.trace.enabled` is `null` (the default). CLI / TUI /
   * serve entry points pass `true` so local debugging is observable by
   * default; the sidecar passes `false` so embedded hosts opt in via
   * config or by providing their own sinks.
   */
  traceDefault?: boolean;
  /**
   * Whether this runtime is being created for an interactive launch a
   * person actually performed, which is what `app_opened` counts.
   *
   * Defaults to `false` because `createAgentRuntime` is also the entry
   * point for headless work — scheduled/cron tasks, `run`, `serve`,
   * the sidecar. Those create a runtime with nobody at the keyboard, and
   * counting them would inflate the denominator of the activation
   * funnel: one user with an hourly task would look like 24 launches a
   * day. Only the TUI passes `true`.
   */
  interactiveLaunch?: boolean;
  /**
   * What this process does when the reader of its stdout or stderr goes
   * away (see `BrokenPipePolicy`). Default `exit`; `serve` passes `mute`,
   * so a server whose host died keeps going until its orphan watch ends
   * it through the teardown, instead of exiting at its next log line.
   * Process-wide and first-come: the handlers are installed once.
   */
  brokenPipe?: BrokenPipePolicy;
  /**
   * What an uncaught reset of a socket to this machine does (see
   * `LoopbackResetPolicy`). Default `exit`; `serve` passes `survive`, so
   * a local model server restarting does not end the desktop's agent
   * (ATO-2767). Process-wide and first-come, as `brokenPipe`.
   */
  loopbackReset?: LoopbackResetPolicy;
  /**
   * Analytics `surface` of the entry point (the TUI passes `tui`).
   * Headless entry points leave it unset so `ATOMIC_AGENT_SURFACE` from
   * the desktop app applies, else `cli`.
   */
  analyticsSurface?: AnalyticsSurface;
  /** Optional overrides — used by tests to inject fakes. */
  overrides?: {
    llamaComplete?: (params: LlmStreamParams) => Promise<CompletionResult>;
    /**
     * Streaming counterpart of `llamaComplete`. Tests inject a fake SSE
     * generator here; production wiring always hands a real
     * `LlamaServerClient.completeStream` through.
     */
    llamaCompleteStream?: (
      params: LlmStreamParams,
    ) => AsyncGenerator<StreamChunk, CompletionResult, void>;
    /**
     * When true, skip wiring the streaming client at all. Useful for the
     * HTTP/sidecar tests that still exercise the unary path.
     */
    disableStreaming?: boolean;
    browserBackend?: BrowserBackend;
    skipLlamaHealthCheck?: boolean;
    /**
     * Skip the blocking startup health probe and `/props` fetch but keep
     * the real `LlamaServerClient` + `ModelProfileManager` wired. The TUI
     * uses this so the chat UI renders instantly even when the managed
     * daemon has not finished starting yet; the profile manager will
     * hot-swap to the real profile on the first turn refresh once
     * `/props` starts answering.
     *
     * Mutually exclusive with `skipLlamaHealthCheck` (which also stubs
     * out the HTTP path for tests).
     */
    deferLlamaHealthCheck?: boolean;
    llamaProps?: Record<string, unknown>;
    llamaPropsError?: Error;
    /**
     * Test seam — replace the default grammy adapter used by the
     * Telegram channel. Production wiring leaves this undefined and
     * `TelegramChannel` falls back to `defaultGrammyBotFactory`.
     */
    telegramBotFactory?: BotFactory;
  };
}


/** Where memory's embedding attachment stands after `reconnectMemoryEmbeddings`. */
export interface MemoryEmbeddingReconnect {
  health: "ok" | "unreachable" | "disabled";
  /** The configured catalog model, `null` when embeddings are off. */
  modelId: string | null;
  /** Why the model is not attached, when `health` is `unreachable`. */
  why?: string;
  /** `false` when memory already used this model and nothing was reattached. */
  changed?: boolean;
}

/**
 * Live control of offline mode (ATO-1084, read by the ATO-1087 UI).
 * `setEnabled` persists `network.offline` and applies it at once.
 */
export interface OfflineModeControl {
  isEnabled(): boolean;
  /**
   * Turning on applies before it saves, so it rejects with
   * `OfflineModePersistError` when only the save failed and the process
   * is offline anyway. Turning off saves first.
   */
  setEnabled(enabled: boolean): Promise<void>;
  egress(): EgressSnapshot;
}

/**
 * Live control of Privacy Shield (ATO-1082). `setEnabled` persists
 * `privacy.shield.enabled` and applies it to the next cloud request.
 */
export interface PrivacyShieldControl {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): Promise<void>;
  /**
   * Distinct values masked: in this process (`masked`, over `sessions`
   * chats), and in `sessionId`'s chat when one is given (`session`, and
   * `lastRequest`, how many its latest cloud request carried).
   */
  stats(sessionId?: string): PrivacyShieldStats;
  /**
   * Whether the active chat provider goes through the shield at all
   * (ATO-3029): a vendor CLI or a ChatGPT sign-in does not, and the
   * Privacy tab must say so instead of promising masking.
   */
  coverage?(): PrivacyShieldCoverage;
  /**
   * Names, addresses and organisations found by a local model
   * (ATO-2527, `privacy.shield.localNames`). `setEnabled` persists the
   * key; the pass reads it per request.
   */
  readonly localNames?: PrivacyNamesControl;
}

export interface PrivacyNamesControl {
  status(): PrivacyNamesStatus;
  setEnabled(enabled: boolean): Promise<void>;
}

/** See `runtime-privacy-names-status.ts`. */
export interface PrivacyNamesStatus {
  enabled: boolean;
  state: "off" | "ready" | "no-local-model" | "provider-not-shielded";
  /** The local provider the pass would use, or `null` for none. */
  model: { provider: string; model: string | null } | null;
}

/** See `runtime-privacy-coverage.ts`. */
export interface PrivacyShieldCoverage {
  /** True when no link of the effective chain, primary included, is uncovered. */
  shielded: boolean;
  /** The active chat provider's id, or `null` when none resolves. */
  provider: string | null;
  /** The active chat provider's kind, or `null` when none resolves. */
  kind: string | null;
  /**
   * Ids of the chain's links Privacy Shield does not wrap, in chain order
   * (ATO-3947): the active provider first when it is one, then fallbacks.
   */
  uncovered: string[];
}

export interface PrivacyShieldStats {
  masked: number;
  sessions: number;
  session?: { masked: number; lastRequest: number };
}

export interface AgentRuntime {
  readonly config: AtomicAgentConfig;
  readonly loop: AgentLoop;
  readonly toolRegistry: ToolRegistry;
  readonly skillRegistry: SkillRegistry;
  readonly approvals: ApprovalGate;
  readonly slotManager: SlotManager;
  readonly sessionStore: SessionStore;
  /**
   * Single per-session turn-ownership primitive shared by every
   * caller of `runTurn` — CLI, TUI, HTTP, sidecar, and the future
   * scheduler. Exposed for introspection (`isBusy`,
   * `busySessionIds`) and direct enqueueing from out-of-band entry
   * points; the canonical user-facing path is `runTurn`, which
   * funnels through this controller internally.
   */
  readonly turnController: TurnController;
  /**
   * Out-of-band channel for messages sent to a session whose turn is
   * already running. `TurnController` is strictly FIFO by design, so a
   * mid-turn message would otherwise have to wait for the turn to
   * close; the inbox lets it reach the model at the next step boundary
   * instead. Prefer {@link AgentRuntime.steer} over touching this
   * directly — it is the same call with the intent documented.
   */
  readonly steeringInbox: SteeringInbox;
  /**
   * Fold `text` into the turn currently running on `sessionId`.
   *
   * Returns `false` — and queues nothing — when no running turn is
   * still able to pick the message up (no turn in flight, or the turn
   * has already done its final drain), when the text is blank, or when
   * the inbox for that session is full. A `false` return means "not
   * steered": the caller is expected to fall back to a normal
   * `runTurn`, or to its own message queue. `true` means the message is
   * either delivered at a step boundary or returned on
   * `RunTurnResult.undelivered` — never stranded. Never starts a turn
   * on its own.
   */
  steer(sessionId: string, text: string): boolean;
  /**
   * The sessions' background shell jobs (ATO-2436): a frontend that
   * shows a session takes that session's monitor notices here, so the
   * person sees the turn they start. Optional for hosts and test fakes
   * built without one.
   */
  readonly backgroundJobs?: BackgroundJobsControl;
  /**
   * The running fusion workers of `parentSessionId`'s fan-out, by task
   * id, and the person's two actions on one (ATO-66, ATO-942): `stop`
   * cancels that worker alone (`false` when it is not running);
   * `escalate` asks the configured escalation model to advise it and
   * resolves with one line saying what happened and what it cost
   * (`null` when it is not running); `steer` queues the person's note
   * for that worker alone (ATO-568), read at its next step boundary the
   * way {@link AgentRuntime.steer} is for the session, and returns
   * `false` (nothing queued) when the worker is not running, its turn
   * no longer takes steers, the text is blank or its inbox is full.
   * Every call is addressed by the parent session: a task id alone
   * never reaches another session's worker.
   */
  readonly fusionWorkers: {
    running(parentSessionId: string): string[];
    stop(parentSessionId: string, taskId: string): boolean;
    escalate(parentSessionId: string, taskId: string): Promise<string | null>;
    steer(parentSessionId: string, taskId: string, text: string): boolean;
  };
  /**
   * The agent's kept `os.shell.run` jobs as the person sees them
   * (ATO-2485): list, read output, type into an interactive one, resize,
   * stop. What is typed here never enters the session or the transcript.
   * Optional so embedders and test runtimes need not provide it.
   */
  readonly shellJobs?: ShellJobHostControls;
  /**
   * Fusion runs cut off by a crash, a quit or an update (ATO-617), read
   * from their checkpoints. `listResumable` names the runs nobody is
   * working on (of one session, or all); `resumeMessage` is the person's
   * turn that makes the orchestrator continue one (`null` when there is
   * none) — the re-dispatch itself is `fusion.delegate { resume }`;
   * `discard` drops one and returns its id. Without `runId`, the newest.
   * Optional so embedders and test runtimes need not provide it.
   */
  readonly fusionRuns?: {
    listResumable(sessionId?: string): ResumableFusionRun[];
    resumeMessage(sessionId: string, runId?: string): string | null;
    discard(sessionId: string, runId?: string): string | null;
  };
  /**
   * A chat turn a restart cut off (ATO-448), never continued on its own:
   * `pending` says whether `sessionId`'s last turn is one;
   * `resumeMessage` returns the message that continues it (a note
   * telling the model to check before repeating side effects, then the
   * request) and marks it "resume queued", so it is offered once; the
   * marker is replaced when the continuing turn starts. `release` gives
   * it back when the caller drops that message before it runs (a cleared
   * queue, a stop, a switch). The caller sends the message through
   * `runTurn`. Optional so embedders and test runtimes need not provide it.
   */
  readonly interruptedTurns?: InterruptedTurns;
  /**
   * Durable user-profile store. Present even when
   * `memory.profile.enabled` is `false`, because the store owns the
   * SQLite connection used by any future feature that reuses the same
   * file. Callers should respect the config flag before writing.
   */
  readonly profileStore: ProfileStore;
  /**
   * FTS5-backed freeform notes store. Present even when
   * `memory.notes.enabled` is `false`, for the same reason as
   * `profileStore`: the class owns a SQLite connection that shares a
   * file with other memory layers and must be disposed through
   * `shutdown()`.
   */
  readonly notesStore: MemoryStore;
  /**
   * Memory-v2 phase 5. Distilled lesson store. Always present (lives
   * alongside `notesStore` in `memory.sqlite`), regardless of
   * `memory.lessons.enabled` — the agent-facing tool registration is
   * gated, but the store itself is always open so `shutdown` can
   * close it cleanly.
   */
  readonly lessonStore: LessonStore;
  /**
   * Memory-v2 phase 7b. Procedure templates store. Always
   * constructed (handle ownership) — the agent-facing tool is
   * gated on `memory.procedures.enabled` and the consolidator
   * persists procedures only when the runner is configured with
   * `withProcedure=true`.
   */
  readonly procedureStore: ProcedureStore;
  /**
   * Memory-v2 phase 2. Typed link graph store. Always present (same
   * SQLite file as `notesStore`); recall expansion and link-generator
   * are gated on `memory.links.enabled`.
   */
  readonly linkStore: LinkStore;
  /**
   * Memory-v2 phase 7a. Curation vote store. `null` when
   * `memory.voting.enabled` is `false`. Shares its SQLite handle
   * with `notesStore`, so no separate dispose is required.
   */
  readonly voteStore: VoteStore | null;
  /**
   * Durable task queue. Always present, even when `tasks.enabled` is
   * false, because the store owns its SQLite connection and must be
   * disposed through `shutdown()`. Callers should respect the config
   * flag (or the runner — `TaskRunner.drainPending` is a no-op when
   * disabled) before submitting work.
   */
  readonly taskStore: TaskStore;
  readonly taskRunner: TaskRunner;
  /**
   * Periodic scheduler that drains due tasks off the `scheduled_for`
   * index. `null` when `tasks.enabled` or `tasks.schedulerEnabled` is
   * false — tests and ops tooling can still call `taskRunner.runDue`
   * directly for a one-shot tick.
   */
  readonly scheduler: Scheduler | null;
  /**
   * Persistent mapping of webhook name -> session id, used by the
   * `POST /api/webhooks/:name` route when `sessionMode=persistent`.
   * Always present — the store is a tiny on-disk JSON file whose
   * cost is negligible even when no webhooks are configured.
   */
  readonly webhookSessionStore: WebhookSessionStore;
  /**
   * Telegram remote-control channel. **Always non-null** post slice 3B
   * — the channel is constructed unconditionally so the live-control
   * TUI panel can flip `enabled=true` (or update token / owner) without
   * restarting the host. When `config.telegram.enabled === false` at
   * boot, `start()` is *not* invoked and the channel stays in
   * `disabled` state, idle and emitting no lifecycle events. When
   * enabled, the channel owns token resolution and transitions itself
   * through `starting → up | down` on `start()`; a missing
   * `TELEGRAM_BOT_TOKEN` lands as `state: "down"`. Status is
   * propagated to hosts via `RuntimeEventHandlers.onChannelStatus`.
   * The type stays `TelegramChannel | null` for forward compatibility
   * with potential subsystem-disable flags; callers should still
   * defensively check before calling.
   */
  readonly telegramChannel: TelegramChannel | null;
  /**
   * Offline mode, the network kill switch (ATO-1084). Optional so hand-
   * built runtimes (tests, embedders) keep compiling; `createAgentRuntime`
   * always sets it. See `createOfflineModeControl`.
   */
  readonly offlineMode?: OfflineModeControl;
  /**
   * Privacy Shield (ATO-1082). Optional so hand-built runtimes (tests,
   * embedders) keep compiling; `createAgentRuntime` always sets it. See
   * `createPrivacyShieldControl`.
   */
  readonly privacyShield?: PrivacyShieldControl;
  /**
   * Discord remote-control channel, or `null` when the build never
   * constructed one. Same contract as `telegramChannel`.
   */
  readonly discordChannel: DiscordChannel | null;
  /**
   * Extra Telegram / Discord bots (`config.swarm.units`), or `null` when
   * the build never constructed the registry. Same contract as the
   * primary channels: constructed unconditionally, units started only
   * when enabled with a token.
   */
  readonly swarm: SwarmRegistry | null;
  /**
   * Every chat channel behind the shared `Channel` surface (ATO-1169):
   * Telegram, Discord and the adapters from `channels/channel-catalog.ts`
   * (Slack, Signal, ...). `null` until `connectRuntimeChannels` runs.
   * Hosts list and report channels through it; the primaries keep their
   * typed handles above for pairing and owner settings.
   */
  readonly channels: ChannelRegistry | null;
  /**
   * MCP client manager. **Always non-null** — constructed even when
   * `config.mcp.servers[]` is empty so the live-control surface stays
   * uniform with the Telegram channel pattern. When no servers are
   * configured, this is a zero-cost no-op manager: `start()` returns
   * immediately, `listStatuses()` is empty, no resolver is installed.
   * Owns one `McpClient` per configured server and exposes the
   * aggregated tool / resource / prompt catalogs through
   * `runtime.mcpManager.listCatalogs()`. Shutdown is wired into the
   * runtime `shutdown()` so closing the runtime tears every client
   * down.
   */
  readonly mcpManager: McpManager;
  /**
   * Text LLM provider registry (local llama-server and cloud backends).
   * `activeText` is the provider wired into `llmComplete` / sub-calls.
   */
  readonly providerRegistry: ProviderRegistry;
  readonly capabilities: CapabilitiesSummary;
  readonly skillCatalog: readonly SkillCatalogEntry[];
  /**
   * Installed skills `skills.catalogTokenBudget` left out of
   * `skillCatalog`; `0` when every one fit. The agent loop gets this
   * count on `loopDeps` and turns it into the `### skills` truncation
   * marker (issue #466), but the prompt is not the only place the
   * catalog is counted: the `run` banner, `/api/capabilities`, the TUI
   * diagnostics line and `/skills dump` all report `skillCatalog.length` as
   * "installed". Without the count beside it every one of them states a
   * clipped number as the whole truth — the same misreading the prompt
   * marker exists to prevent, told to the operator instead of to the
   * model. Live getter for the same reason `skillCatalog` is one:
   * `refreshSkills()` can turn a catalog that fit into one that does
   * not, and a snapshot taken at boot would go stale on the first
   * install.
   */
  readonly skillCatalogDropped: number;
  readonly toolDescriptors: readonly ToolDescriptor[];
  readonly grammar: string;
  readonly logger: StructuredLogger;
  readonly metrics: AgentMetrics;
  /**
   * Create a fresh session state (id, workingDir, optional metadata),
   * persist it, and return it. User messages are fed through `runTurn`.
   *
   * `persist: false` keeps the state in memory only — no row, no trace
   * file — until something saves it, which for a chat session is its
   * first turn: `executeTurn` opens the recorder and saves the result.
   * The TUI mints its sessions that way because an allocation nobody
   * types into left a row the session rail hides (it lists threads that
   * have a first prompt), so there was no row to press `x` on and
   * nothing could ever delete it. Every caller that hands the id to
   * something else before that first turn takes the default: a durable
   * task writes `session_id` into `tasks.sqlite`, a webhook and a
   * Telegram chat remember a mapping, and each expects a later `load`
   * to answer.
   *
   * `incognito: true` opens an incognito chat (ATO-586,
   * `session/incognito.ts`): nothing from it is written to memory, no
   * list shows it, and `discardIncognitoSession` deletes it on close.
   */
  createSession(input?: {
    metadata?: Record<string, unknown>;
    persist?: boolean;
    incognito?: boolean;
  }): SessionState;
  /**
   * Close an incognito chat (ATO-586): delete its row, archived turns and
   * trace file — once its running turn has ended, if one is running. A
   * session that is not a stored incognito chat is left alone
   * (`"not_incognito"`). Optional so test runtimes need not provide it.
   */
  discardIncognitoSession?(sessionId: string): IncognitoDiscardOutcome;
  /**
   * Drive one chat turn: append the user message, run the agent loop
   * until the model emits `reply` (or `finish`), persist the resulting
   * state, and return the new session + reason.
   *
   * Always funnels through `turnController.enqueue`, so concurrent
   * invocations on the same `session.id` serialise FIFO while
   * different sessions run in parallel. Callers that need to observe
   * intermediate `AgentLoopEvent`s for their turn (HTTP SSE, sidecar
   * NDJSON, future scheduler) pass an `eventHook` — events are routed
   * to the hook of the currently-running submission for that session
   * only. `origin` is informational; defaults to `"cli"`.
   *
   * `providerId` pins every completion of the turn to one configured
   * provider and bypasses the fallback chain (a fusion worker on the
   * local leg); an id the registry does not know rejects before the
   * turn is queued — a pinned worker fails loudly rather than silently
   * running on the active provider. `taskMaxDurationMs` is the turn's
   * wall-clock ceiling (see `RunTurnOptions`).
   */
  runTurn(
    session: SessionState,
    userMessage: string,
    options?: {
      maxSteps?: number;
      signal?: AbortSignal;
      eventHook?: TurnEventHook;
      origin?: TurnOrigin;
      providerId?: string;
      /**
       * With `providerId`: the cloud chat model for this turn only
       * (`RunTurnOptions.model`, ATO-1148). Refused before the turn is
       * queued on a local provider or without `providerId`.
       */
      model?: string;
      taskMaxDurationMs?: number;
      /** Spend ceiling in USD (see `RunTurnOptions.taskMaxCostUsd`). */
      taskMaxCostUsd?: number;
      /**
       * Hide tools from this turn (see `RunTurnOptions.toolFilter`).
       * `fusion.delegate` narrows a worker's catalog with it.
       */
      toolFilter?: (name: string) => boolean;
      /**
       * Read memory, write none of it (see `RunTurnOptions.memoryReadOnly`):
       * no reflection, no lesson bump, the `memory.*` write tools hidden.
       * `skill eval` runs with it so its variants cannot leak into each other.
       */
      memoryReadOnly?: boolean;
      /** The turn's tool role (see `RunTurnOptions.toolRole`); a worker is a `builder`. */
      toolRole?: ToolRole;
      /** See `RunTurnOptions.reasoningEffort` — a fusion worker's setting. */
      reasoningEffort?: ReasoningEffort;
      /** See `RunTurnOptions.reasoningOverride` — the chat's level (ATO-490). */
      reasoningOverride?: ReasoningEffort;
      /** See `RunTurnOptions.maxOutputTokens` — a fusion worker's cap. */
      maxOutputTokens?: number;
      /**
       * A person is watching this chat and can answer a question (the
       * TUI's chat, the desktop's): the turn asks before restarting a
       * local model that ran out of memory (`RunTurnOptions.localOutOfMemory`,
       * ATO-334). Absent: unattended, the window is halved without asking.
       */
      interactive?: boolean;
      /**
       * What the turn's progress marker records beyond the message: the
       * durable task it runs for, resumes already spent, the request
       * when the message carries a resume note (ATO-1109).
       */
      checkpoint?: TurnCheckpointOptions;
      /**
       * Goal mode (ATO-451, `RunTurnOptions.goal`): run rounds of
       * ordinary turns until the acceptance list is green, a person is
       * needed or a limit is reached. The goal is stored with the session
       * (`metadata.goal`); the same list resumes a stored goal.
       */
      goal?: GoalSpec;
      /** Called after every goal state change, for a live goal line. */
      onGoalProgress?: (goal: GoalState) => void;
      /**
       * The surface showing the reply when `origin` cannot tell it (an
       * HTTP extensions client is the desktop app). Picks the reply's
       * `### answer-style` and its polish (ATO-966, ATO-967).
       */
      answerChannel?: AnswerChannel;
      /**
       * ATO-42: the client's project for this chat, stamped on the
       * freshly loaded session inside the turn lock before the turn runs
       * (`session/session-project.ts`). null clears it; absent keeps it.
       */
      project?: SessionProject | null;
      /**
       * The client declared whether it can show a question card, so the
       * turn is offered `ask_user` (ATO-489). Absent: the TUI, the CLI
       * and Telegram get it; the desktop (sidecar or an HTTP extensions
       * client) does not until ATO-1502, nor does any other origin.
       */
      questions?: boolean;
    },
  ): Promise<RunTurnResult>;
  /**
   * Ask the goal running on a session to stop after its current round:
   * `pause` keeps it stored as paused, `clear` removes it. `false` when no
   * goal runs there (the caller then edits `metadata.goal` itself).
   * Optional so embedders and test doubles need not implement it.
   */
  controlGoal?(sessionId: string, verb: "pause" | "clear"): boolean;
  /**
   * Inline counterpart to `runTurn` — runs the agent loop and
   * persists the result without acquiring the per-session lock. Use
   * this only from a `run` callback already passed to
   * `turnController.enqueue` for the same `session.id`; calling it
   * outside a controller-managed frame defeats the concurrency
   * contract and may race other turns on the session.
   *
   * The intended use case is a frontend (sidecar, HTTP) that needs
   * to perform extra work *under* the per-session lock — re-reading
   * a session mirror, updating local state — without re-entering
   * the controller and deadlocking.
   */
  executeTurn(
    session: SessionState,
    userMessage: string,
    options?: {
      maxSteps?: number;
      signal?: AbortSignal;
      providerId?: string;
      /** See `runTurn`'s `model`. */
      model?: string;
      taskMaxDurationMs?: number;
      /** Spend ceiling in USD (see `RunTurnOptions.taskMaxCostUsd`). */
      taskMaxCostUsd?: number;
      toolFilter?: (name: string) => boolean;
      /** See `runTurn`'s `memoryReadOnly`. */
      memoryReadOnly?: boolean;
      toolRole?: ToolRole;
      reasoningEffort?: ReasoningEffort;
      reasoningOverride?: ReasoningEffort;
      maxOutputTokens?: number;
      /** See `runTurn`'s `interactive`. */
      interactive?: boolean;
      /** See `runTurn`'s `checkpoint`. */
      checkpoint?: TurnCheckpointOptions;
      /**
       * Where the turn came in. `runTurn` passes its own; a frontend
       * calling this directly (the desktop sidecar) names itself so the
       * reply gets that surface's `### answer-style` (ATO-966).
       */
      origin?: TurnOrigin;
      /** See `runTurn`'s `answerChannel`; wins over `origin`. */
      answerChannel?: AnswerChannel;
      /** See `runTurn`'s `questions`. */
      questions?: boolean;
    },
  ): Promise<RunTurnResult>;
  /**
   * Mint an in-memory fusion worker session stamped with `meta`. Unlike
   * `createSession` — whose deferred form is saved by its first turn —
   * a worker is never persisted and opens no trace recorder; a
   * turn run on it is `ephemeral` (no memory recall, reflection or
   * lesson bump) and is never saved, so the id never reaches the session
   * list. The orchestrator reads the returned transcript and discards
   * it. See `src/session/fusion-worker-session.ts`.
   */
  createEphemeralSession(meta: FusionWorkerMeta, workingDir?: string, inheritWorkspace?: boolean): SessionState;
  /** Session-scoped cloud skills/instructions; null retains the legacy local view. */
  getSessionWorkspace(session: SessionState | string): import("../session/workspace-context.js").SessionWorkspace | null;
  /**
   * Maintain context without creating a turn or a transcript message.
   * `instructions` (ATO-661) says what the summary must keep; it is data
   * inside the summary prompt, trimmed and capped at 2000 characters.
   */
  compactSession(sessionId: string, options?: { signal?: AbortSignal; instructions?: string }): Promise<CompactionResult>;
  getSessionCompaction(sessionId: string): SessionCompaction | null;
  cancelSessionCompaction(sessionId: string): boolean;
  /**
   * One refinement pass over a composer draft (the TUI's `/enhance`).
   * A sub-call under its own `enhance:` fallback partition, output bound
   * and deadline: it creates no turn, writes nothing to the session, and
   * the caller keeps the draft on any failure. Optional so hosts and test
   * doubles that never offer it need not implement it.
   */
  enhancePrompt?(
    draft: string,
    options?: { sessionId?: string; signal?: AbortSignal },
  ): Promise<import("./prompt-enhancer.js").PromptEnhanceResult>;
  /**
   * `/btw <question>` (ATO-1152): answer a side question with the
   * conversation as read-only context. A sub-call under its own `btw:`
   * fallback partition, with no tools, output bound and deadline: it
   * creates no turn and writes nothing to the session. Optional so hosts
   * and test doubles that never offer it need not implement it.
   */
  askSideQuestion?(
    question: string,
    options?: { sessionId?: string; signal?: AbortSignal },
  ): Promise<import("./side-question.js").SideQuestionResult>;
  /**
   * One plain request to the current model, no tools (`POST /api/complete`,
   * the desktop Studio's "Improve prompt"). A sub-call under its own
   * `complete:` fallback partition with an output bound and a deadline:
   * no turn, nothing written to any session. Optional like `enhancePrompt`.
   */
  completePlain?(
    input: import("./plain-complete.js").PlainCompleteInput,
  ): Promise<import("./plain-complete.js").PlainCompleteResult>;
  /**
   * `run --output-schema` (ATO-2440): put a finished answer into a JSON
   * Schema with one side call, grammar-constrained on a local link and
   * structured output on a cloud one (`structured-answer.ts`). No turn,
   * no tools, nothing written to the session. Optional like `enhancePrompt`.
   */
  shapeStructuredAnswer?(
    input: import("./structured-answer.js").StructuredAnswerInput,
  ): Promise<import("./structured-answer.js").StructuredAnswerResult>;
  /**
   * Build — never run, never persist — the prompt the next turn would
   * open with, for a composer's context readout before any message is
   * sent (the desktop's `POST /api/context-preview`). `sessionId` null
   * means a fresh thread in this workspace: an unpersisted state with a
   * throwaway id, so nothing lands in sessions.sqlite. An unknown id
   * throws a `SessionNotFoundError`. Pure: no recall / memory-index
   * prefetch runs, so those two sections are empty here and only appear
   * once a real turn has built them.
   */
  previewPrompt(input: { sessionId: string | null; userMessage?: string }): BuiltPrompt;
  /** Refresh the skill registry after install/uninstall and rebuild the catalog. */
  refreshSkills(): Promise<void>;
  /**
   * Rebuild the GBNF grammar and the `### tools` prompt catalog from
   * the current `McpManager` state. Called by the TUI MCP panel after
   * `mcpManager.addServerLive(...)` / `removeServerLive(...)` so the
   * model can see (or stops seeing) the qualified MCP tool names on
   * the next inference without a runtime restart. Mutates the
   * `grammar` / `toolDescriptors` fields visible through the live
   * AgentLoop closure; safe to call from any thread of control —
   * `AgentLoop` reads both via late-binding getters set by bootstrap.
   *
   * KV-cache invalidation is intentional: the stable prefix changes
   * the moment the tool catalog does. This is semantically equivalent
   * to a runtime restart, just without the process churn.
   */
  refreshMcp(): Promise<void>;
  /** Merge newly-added `config.llm.providers` entries into the registry. */
  reloadLlmProviders(): Promise<void>;
  /** Rebuild one provider from the current config (TUI configure flow). */
  reloadLlmProvider(id: string): Promise<void>;
  /**
   * Re-read the local model's `/props` now (profile, vision, context
   * window, slot pool) instead of at the next local turn. The TUI calls
   * it after every managed daemon (re)start — by hand, by the
   * supervisor, after a port move — so the capabilities a restart
   * changed land on the live provider before anything asks for them.
   * Never throws; a failed probe keeps the prior profile.
   */
  refreshLocalModelProfile(): Promise<void>;
  /**
   * Reattach memory to the embedding model the config names now (ATO-351).
   * The TUI calls it after the operator picks, pulls or toggles an
   * embedding model, and after a managed daemon restart. A no-op when
   * memory already embeds with that model. Otherwise it stops the
   * backfill, detaches, probes the new model and attaches it (with a
   * backfill for notes it has no vector for), or stays on keyword recall
   * when it does not answer. Never throws. Optional so test doubles and
   * older hosts need not implement it.
   */
  reconnectMemoryEmbeddings?(): Promise<MemoryEmbeddingReconnect>;
  /**
   * The "My files" index (ATO-1621): the folders the person added and
   * the background indexing of them, behind `/api/files/*` and
   * `files.search`. Optional so test doubles and older hosts need not
   * have one; the routes answer 501 without it.
   */
  fileIndex?: FileIndexApi;
  /**
   * `@` mentions (ATO-2472): the expansion every surface sends with a
   * message (`@file`, `@diff`, `@git:N`, ranges, folders, links,
   * `@problems`) and the problems behind `GET /api/problems`. Optional
   * so test doubles and older hosts need not have it.
   */
  mentions?: MentionServices;
  /**
   * Register `handler` as the approval sink for `sessionId`. Every
   * `ApprovalRequest` whose `sessionId` matches will be routed to
   * `handler` instead of the host's `onApprovalRequest` fallback.
   * Returns an `unsubscribe` callback that removes the registration —
   * the unsubscribe is a no-op if a later registration has already
   * replaced this one (see `ApprovalRouter` for the locked
   * invariants). Channels that own a session (Telegram today) call
   * this so an approval prompt lands on the surface that originated
   * the turn.
   */
  setApprovalHandlerForSession(
    sessionId: string,
    handler: ApprovalHandler,
  ): () => void;
  /**
   * Hot-toggle anonymous analytics + error reporting (they share the
   * single `config.analytics.enabled` opt-out). Rebuilds the in-memory
   * PostHog / Sentry clients so the change applies without a restart.
   * Persisting the flag to `config.json` is the caller's responsibility
   * (the TUI settings tab). Idempotent. Turning it off first sends
   * `analytics_disabled` with `via` (default `settings`).
   */
  setAnalyticsEnabled(
    enabled: boolean,
    via?: AnalyticsDisabledVia,
  ): Promise<void>;
  /**
   * Report that the first-run flow reached `step` (a closed
   * `OnboardingStep` name, never free text). `outcome` is passed only on
   * the terminal step. A no-op while analytics is off. The TUI owns the
   * flow, so it is the caller; the runtime owns the client.
   */
  reportOnboardingStep(step: string, outcome?: string): void;
  /**
   * Report that a provider was verified and saved — the install has a
   * working backend. Fires at most once per install (state-store
   * guarded); a no-op while analytics is off.
   */
  reportModelConfigured(provider: string, kind: "local" | "cloud"): void;
  /**
   * Report that the local engine could not be installed or started and
   * the operator was offered the way forward (`local_engine_failed`).
   * `stage` and `reasonCode` are fixed words from the engine's error, never
   * a message or a path. A no-op while analytics is off. Optional so test
   * doubles and older hosts need not implement it.
   */
  reportLocalEngineFailed?(context: {
    engine: "atomic-core" | "llama-server";
    stage: string;
    reasonCode: string;
  }): void;
  /**
   * Count a built-in TUI slash command (`ui_action`, ATO-1465). `action`
   * is the command name only (`/report`), never its arguments; the TUI
   * passes only names from the built-in registry. A no-op while
   * analytics is off. Optional so test doubles and older hosts need not
   * implement it.
   */
  reportUiAction?(action: string, via: UiActionVia): void;
  /**
   * Say how the app is ending (ATO-4755): `quit`, `ctrl_c`,
   * `window_closed` or `signal`. The first call wins. Shutdown then sends
   * `app_closed` once, after stopped turns settle and before analytics is
   * flushed. A host that never calls it sends no `app_closed`. Optional
   * so test doubles and older hosts need not implement it.
   */
  reportAppClosing?(how: AppClosedHow): void;
  /**
   * Count the TUI's empty chat drawing its starter suggestions
   * (`starter_suggestion_shown`, ATO-4566), no properties. A no-op while
   * analytics is off. Optional so test doubles and older hosts need not
   * implement it.
   */
  reportStarterSuggestionShown?(): void;
  /**
   * Count one successful startup update check (`update_checked`,
   * ATO-1007): the latest release and whether this install is on it or
   * must leave its version. A no-op while analytics is off. Optional so
   * test doubles and older hosts need not implement it.
   */
  reportUpdateChecked?(context: UpdateCheckedContext): void;
  /**
   * Count one successful in-app update of the terminal (`update_installed`):
   * the release archive it downloaded is not a new install, and the metrics
   * digest subtracts it from the GitHub download count. A no-op while
   * analytics is off. Optional so test doubles need not implement it.
   */
  reportUpdateInstalled?(context: UpdateInstalledContext): void;
  /**
   * The interview invite's view of analytics (ATO-1467): the anonymous
   * shared install id and the whole days since install, or `null` while
   * analytics is off (by config or the environment). Optional so test
   * doubles and older hosts need not implement it.
   */
  interviewInviteIdentity?(): {
    installId: string;
    daysSinceInstall: number | undefined;
  } | null;
  /**
   * Send `interview_invite_shown` / `_clicked` / `_dismissed` with fixed
   * words only (`via`, `reason`). A no-op while analytics is off.
   */
  reportInterviewInvite?(
    kind: "shown" | "clicked" | "dismissed",
    props: { via?: string; reason?: string },
  ): void;
  /**
   * Send one terminal product event (ATO-4571): approvals answered, the
   * working folder, tasks, Telegram / Discord / MCP / skill setup. Same
   * event and property names as the desktop; fixed words and counts only,
   * each checked against its list. A no-op while analytics is off.
   * Optional so test doubles and older hosts need not implement it.
   */
  reportProductEvent?(
    event: import("../analytics/index.js").TerminalProductEvent,
  ): void;
  /**
   * Send `post_reply_offer_shown` / `_accepted` / `_dismissed`
   * (ATO-4569, ATO-4570) with fixed words only (`offer`, `cadence`,
   * `reason`). A no-op while analytics is off.
   */
  reportPostReplyOffer?(
    kind: "shown" | "accepted" | "dismissed",
    props: { offer: string; cadence?: string; reason?: string },
  ): void;
  /**
   * Register what restarts the managed local model with a smaller context
   * window after it ran out of memory (ATO-334), or `null` to clear it.
   * The process that owns the model registers one (the TUI); with none, a
   * turn that hits out of memory ends at once with the window to restart
   * with instead of restarting. Optional so test doubles and older hosts
   * need not implement it.
   */
  setLocalModelRestarter?(
    restarter:
      | ((contextWindow: number, signal: AbortSignal) => Promise<boolean>)
      | null,
  ): void;
  /**
   * Live approval level (1 = every gated action asks … 5 = approve
   * everything). Reads the gate, not the boot-time config snapshot, so
   * it reflects `--no-approval` boots and later `setApprovalLevel`
   * calls. With a `sessionId`, the level that chat runs at: its own
   * (ATO-4205) when it chose one, else the standing level.
   */
  getApprovalLevel(sessionId?: string): ApprovalLevel;
  /**
   * Move the approval ladder without a restart, in either direction.
   * Out-of-range input is clamped to [1, 5]. Level 2 stops asking for
   * file writes inside the session working directory; level 3 adds
   * home-directory file operations (Trash, archive extraction) and
   * HTTP; level 4 adds guarded shell commands, skill scripts, and
   * process kills; level 5 approves everything, including browser
   * navigation to non-web URLs. Hardline shell-guard rules still block
   * outright at every level (they fire before the gate). Persisting
   * `agent.approvalLevel` to `config.json` is the caller's
   * responsibility. Idempotent; pending prompts
   * are not resolved retroactively. With a `sessionId`, moves only that
   * chat's own level (ATO-4205, the desktop's per-chat mode chip); the
   * standing level and every other chat are untouched.
   */
  setApprovalLevel(level: number, sessionId?: string): void;
  /**
   * Plan mode: read-only until further notice.
   *
   * Orthogonal to the approval ladder, and deliberately so — the ladder
   * answers "does this need to ask first", plan mode answers "is this
   * the kind of thing we are doing right now". Every mutating tool is
   * refused with a message telling the model to present a plan instead;
   * every read-only tool still runs. See `agent/plan-mode.ts`.
   *
   * Session state rather than config: a "look but do not touch" that
   * survived a restart would be a mystery rather than a memory. With a
   * `sessionId`, the flag that chat chose for itself (ATO-4205); a chat
   * that chose none follows the standing flag.
   */
  getPlanMode(sessionId?: string): boolean;
  setPlanMode(on: boolean, sessionId?: string): void;
  /**
   * ATO-1688: the host is about to stop (before `serve` drops its
   * connections, which aborts the turns on them). A turn that ends
   * cancelled from here on was cut off, and is recorded as interrupted,
   * so the chat offers to continue it. Optional: `shutdown` implies it.
   */
  beginShutdown?(): void;
  /** Close all resources (browser, sqlite, llama client). Safe to call twice. */
  shutdown(options?: RuntimeShutdownOptions): Promise<void>;
}

/** Why the runtime is being shut down, where it matters to what it leaves behind. */
export interface RuntimeShutdownOptions {
  /**
   * The process is ending itself because it is unhealthy (the serve
   * memory guard, exit code 86), not because it was asked to stop. Task
   * runs it interrupts are left as crashed, so a task that brings the
   * agent down every time is resumed at most `agent.task.maxResumes`
   * times (ATO-1419).
   */
  crashed?: boolean;
}

/** One unfinished fusion run, as `AgentRuntime.fusionRuns` lists it. */
export interface ResumableFusionRun {
  readonly runId: string;
  readonly sessionId: string;
  readonly updatedAt: number;
  /** One plain line: what is done, what is left. */
  readonly summary: string;
}
