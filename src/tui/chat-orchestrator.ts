import { homedir } from "node:os";
import { join } from "node:path";

import type { ProfileFact } from "../memory/profile-store.js";
import { takeCommandTurnModel } from "../session/command-turn-models.js";
import { nameGroundingMarker } from "../memory/profile-name-keys.js";
import type { SkillCatalogEntry } from "../prompt/stable-prefix.js";
import { formatSkillCatalogOmittedNote } from "../skills/index.js";
import type { AgentRuntime } from "../runtime/bootstrap.js";
import { describeMemoryEmbeddingReconnect } from "./local-models/describe-memory-embedding-reconnect.js";
import { startWorktreeSession, sweepIdleWorktrees } from "./session-worktree-start.js";
import {
  isFailedSessionStatus,
  recordPlan,
  type SessionState,
} from "../session/session-state.js";
import { planHasOpenItems } from "../agent/plan/plan-snapshot.js";
import { seedPlanFromReply } from "../agent/plan/plan-seed.js";
import { previousReplyText as lastAssistantReplyText } from "../prompt/request-section.js";
import { EXECUTE_PLAN_MESSAGE } from "./coding-mode/plan-handoff.js";
import type { SessionSummary } from "../session/session-summary.js";
import {
  sessionSummaryCursorAfter,
  type SessionSummaryCursor,
} from "../session/session-summary-page.js";
import { readSessionArchived } from "../session/session-archived.js";
import { readSessionTrashed } from "../session/session-trashed.js";
import { runSessionsTrash, type SessionsTrashRequest } from "./session-trash/session-trash-command.js";
import { applyVersionSwitch } from "./message-versions/apply-version-switch.js";
import { pickNewerSession } from "./message-versions/newer-session.js";
import {
  listMessageVersions,
  type QuestionVersions,
  type SwitchVersionRequest,
} from "../session/session-message-versions.js";
import { readSessionTitle } from "../session/session-title.js";
import { isIncognitoSession } from "../session/incognito.js";
import {
  planLastTurnRollback,
  type LastTurnRollbackOptions,
} from "../session/session-truncate.js";
import { listRewindPoints, type RewindRefusal } from "../session/session-rewind.js";
import {
  applySessionRewind,
  previewSessionRewind,
  sessionRewindDeps,
  type RewindScope,
} from "../runtime/session-rewind-service.js";
import {
  REWIND_CHECK_FAILED_TEXT,
  REWIND_FAILED_TEXT,
  rewindChoiceFacts,
  rewindDoneText,
} from "./rewind/rewind-messages.js";
import { getConfig } from "../config/index.js";
import { resolveLlmConfig } from "../llm/provider/registry/index.js";
import {
  readSessionLlmStamp,
  SESSION_LLM_METADATA_KEY,
  type SessionLlmStamp,
} from "../session/session-llm.js";
import {
  describeModelRestore,
  planModelRestore,
} from "./session-model-restore.js";
import {
  checkForAppUpdate,
  runAppUpdate,
  canSelfUpdate,
  detectInstallSource,
} from "../update/index.js";
import { clearTtyScreen } from "./clear-tty-screen.js";
import {
  blocksNewChat,
  REQUIRED_UPDATE_REFUSAL,
  type RequiredUpdate,
} from "./update/required-update.js";
import {
  DetachedTurns,
  droppedPreview,
  formatBackgroundTurnFailed,
  formatBackgroundTurnFinished,
  formatDetachedTurnNotice,
  formatDroppedQueueOnSwitchNotice,
  formatDroppedSteersNotice,
  formatReplayGapNotice,
  SWITCHED_AWAY_APPROVAL_REASON,
  TurnEventBuffer,
} from "./detached-turns.js";
import { captureAndWriteDebugBundle } from "./debug-bundle/index.js";
import { LlmHealthPoller } from "./llm-health/llm-health-poller.js";
import { LocalModelsOrchestrator } from "./local-models/local-models-orchestrator.js";
import { TasksOrchestrator } from "./tasks/tasks-orchestrator.js";
import { SkillsOrchestrator } from "./skills/skills-orchestrator.js";
import { ProjectTrustOrchestrator } from "./project-trust/project-trust-orchestrator.js";
import { AppendLocalQuestionOrchestrator } from "./append-local-question/append-local-question-orchestrator.js";
import { PostReplyOfferOrchestrator } from "./post-reply-offer/post-reply-offer-orchestrator.js";
import { MemoryOrchestrator } from "./memory/memory-orchestrator.js";
import { McpOrchestrator } from "./mcp/mcp-orchestrator.js";
import { ImportOrchestrator } from "./import/import-orchestrator.js";
import { ProvidersOrchestrator } from "./providers/providers-orchestrator.js";
import { FallbackOrchestrator } from "./llm-panel/fallback/fallback-orchestrator.js";
import { RunModeOrchestrator } from "./run-mode/run-mode-orchestrator.js";
import { TuiTelegramOrchestrator } from "./telegram/tui-telegram-orchestrator.js";
import { PrivacyOrchestrator } from "./privacy/privacy-orchestrator.js";
import { IntegrationsOrchestrator } from "./integrations/integrations-orchestrator.js";
import { SwarmOrchestrator } from "./swarm/swarm-orchestrator.js";
import { PluginsOrchestrator } from "./plugins/plugins-orchestrator.js";
import { IssueReportOrchestrator } from "./issue-report/index.js";
import {
  RAIL_PAGE_SIZE,
  SessionRailOrchestrator,
  configSessionRailLayoutStore,
  type SessionRailLayoutStore,
} from "./session-rail/index.js";
import type { LastTurnRollbackOutcome, TuiEventBus } from "./tui-app.js";
import { formatAgentErrorForChat } from "./chat/format-agent-error-for-chat.js";
import { isInterruptedGoal, readGoalState, type GoalState } from "../agent/goal/index.js";
import type { GoalCommand } from "./commands/goal-command.js";
import { writeChatExport, type ChatExportRequest } from "./commands/export-command.js";
import { activeGoalSpec, createGoalProgressReporter, runGoalCommand } from "./goal/goal-commands.js";
import {
  ChatPullMirror,
  evaluateLocalTurnGate,
  readLocalTurnGateFacts,
  type LocalTurnGateFacts,
} from "./local-turn-gate.js";
import { turnsToMessages } from "./chat/turns-to-messages.js";
import { formatSessionFusionNotice } from "./fusion-resume-notice.js";
import { INTERRUPTED_TURN_NOTICE } from "./interrupted-turn-notice.js";
import { isInterruptedTurnResumeMessage } from "../session/interrupted-chat-turn.js";
import { createHeapGuard } from "../runtime/heap-guard.js";
import type { SessionPickerEntry, TuiState } from "./tui-state.js";
import { claimTurnProgress } from "../agent/step/turn-progress-opt-in.js";
import { TurnCancelledError, type TurnCancelBy } from "../agent/turn-cancel-reason.js";
import type { ReasoningLevel } from "../llm/reasoning-levels.js";
import type { ReasoningEffort } from "../llm/provider/completion-types.js";
import { reasoningOverrideFor } from "./commands/think-command.js";
import { moveQueuedMessage } from "./queue-order.js";
import type { MonitorWake } from "../tools/os/index.js";
import { isChannelGuestSession } from "../session/channel-guest-session.js";
import { formatMonitorWakeLine } from "./monitor-wake-line.js";
import { StarterAutostart } from "./onboarding/starter-autostart-controller.js";

const DEBUG_BUNDLE_TRACE_LIMIT = 10;
const DEBUG_BUNDLE_DIR_NAME = "atomic-agent-debug";

/**
 * A line `notify` puts in the transcript, plus — for the ones that are
 * about another thread — the id of that thread.
 *
 * Only notices whose own words send the operator somewhere carry it:
 * "switch back to watch or stop it", "open it from the sidebar to read
 * the reply". The transcript turns that id into a `[switch back]`
 * button (`ChatMessage.switchToSessionId`), so the sentence and the way
 * to act on it arrive together. A notice about lost work — dropped
 * steers, a denied approval — names its session too, but going there
 * undoes none of it, so it stays a plain line.
 */
interface TranscriptNotice {
  text: string;
  switchToSessionId?: string;
}

/**
 * Hard cap on messages parked behind the running turn.
 *
 * Nothing bounded this before because nothing could reach it: the editor
 * was dead for the duration of a turn, so the queue was a de-facto
 * zero-length buffer. Now that typing stays live, a leaned-on Enter or a
 * multi-line paste can pile up an arbitrary backlog, and every parked
 * message is later replayed as a full `runTurn` — an unbounded queue is
 * an unattended agent run nobody asked for.
 *
 * Twenty is past any backlog a human types while watching one turn
 * stream, small enough that draining it stays comprehensible, and it
 * keeps `emitQueue`'s whole-array copy bounded at 20 elements per push.
 */
export const MAX_QUEUED_MESSAGES = 20;

export interface ChatOrchestratorOptions {
  /**
   * The operator's `--max-steps`: a hard ceiling for each task. Absent —
   * the normal case — turns pass no `maxSteps`, so the runtime runs legs
   * of `agent.maxSteps` up to the `agent.task.maxSteps` ceiling.
   */
  maxSteps?: number;
  /** Initial llama-server base URL for the footer health poller. */
  llamaUrl: string;
  /**
   * Facts source for the pre-turn local-model gate. Injectable so tests
   * stay hermetic — the default reads live config + disk, and a test
   * that never passes this would silently depend on the developer's own
   * `~/.atomic-agent` state.
   */
  readGateFacts?: () => LocalTurnGateFacts;
  /**
   * Where the rail's layout — manual order and pinned ids — is read
   * from and written to. Injectable for the same reason as
   * `readGateFacts`; the default is `tui.sessionRail` in the user's
   * config file.
   */
  sessionRailLayout?: SessionRailLayoutStore;
}

/** Multiline text for the chat transcript (`/memory`); feed still gets `runtime_info` lines. */
function formatProfileSystemMessage(facts: readonly ProfileFact[]): string {
  if (facts.length === 0) {
    return "user profile: (empty) — use memory.profile.set to record cross-session facts";
  }
  const sorted = [...facts].sort((a, b) => a.key.localeCompare(b.key));
  const header = `user profile (${sorted.length} fact${sorted.length === 1 ? "" : "s"})`;
  const lines = sorted.map((f) => `  - ${formatProfileFactLine(f)}`);
  return [header, ...lines].join("\n");
}

/** `key: value`, with the ATO-199 marker on a name the user never wrote. */
function formatProfileFactLine(fact: ProfileFact): string {
  const grounding = nameGroundingMarker(fact);
  return `${fact.key}: ${fact.value}${grounding !== null ? ` (${grounding})` : ""}`;
}

/**
 * Multiline text for the chat transcript (`/skills dump`); feed still
 * gets `runtime_info` lines. Bare `/skills` opens the Skills tab, which
 * renders `skillRegistry.listAll()` and is honest already — the flat
 * dump is the one that reads the prompt's catalog.
 *
 * `dropped` is what `skills.catalogTokenBudget` cut out of `catalog`.
 * The entry list is the prompt's list, so without the trailing note
 * `/skills dump` answers "which skills do I have?" with the clipped
 * half and no sign of the rest — the operator-facing form of issue #466, where
 * the model did the same to the user. At zero the note is absent and
 * the message is byte-identical to the pre-fix output.
 */
function formatSkillCatalogSystemMessage(
  catalog: readonly SkillCatalogEntry[],
  dropped: number,
): string {
  if (catalog.length === 0) {
    return "skill catalog: (none installed)";
  }
  const header = `skill catalog (${catalog.length} entr${catalog.length === 1 ? "y" : "ies"})`;
  const lines = catalog.map(
    (e) => `  - ${e.name} (${e.source}): ${e.description}`,
  );
  const omitted = dropped > 0 ? [skillCatalogOmittedFeedLine(dropped)] : [];
  return [header, ...lines, ...omitted].join("\n");
}

/**
 * The omission note as a catalog row: indented like the entries it
 * follows, ellipsis instead of the `-` bullet so it cannot be mistaken
 * for a skill named "4 more not shown". Shared by the transcript
 * message and the Feed lines so the two cannot disagree.
 */
function skillCatalogOmittedFeedLine(dropped: number): string {
  return `  … ${formatSkillCatalogOmittedNote(dropped)}`;
}

/** Shown when `/incognito` opens a chat (ATO-586). */
export const INCOGNITO_OPENED_NOTICE =
  "incognito chat: nothing from it is saved to memory, it is not listed, and it is deleted when you leave it or quit";

/** Shown when the operator leaves an incognito chat. */
export const INCOGNITO_CLOSED_NOTICE =
  "the incognito chat was closed and deleted; nothing from it was saved to memory";

/**
 * Owns the single live chat session. Each call to `sendMessage` queues a
 * macro-turn through `runtime.runTurn`; only one turn is in flight at any
 * time so the user can keep typing without racing the agent loop. Abort
 * cancels the current turn and discards whatever is parked behind it,
 * but keeps the session alive — that is what sets chat mode apart from
 * the legacy goal-runner.
 *
 * The Tasks tab surface (list/detail/create/cancel/run-now) is delegated
 * to `TasksOrchestrator`, which is constructed here and exposed via
 * `tasks` so `tui-command.ts` can wire its callbacks without reaching
 * into runtime internals.
 */
export class ChatOrchestrator {
  private session: SessionState | null = null;
  private currentController: AbortController | null = null;
  private quitting = false;
  private started = false;
  /** Latest release version captured by `checkForUpdate`, used by `runUpdate`. */
  private pendingUpdateVersion: string | null = null;
  /** ATO-1125: what the release policy says about the running version. */
  private requiredUpdate: RequiredUpdate = null;
  private readonly queue: string[] = [];
  private readonly pendingCompactions = new Set<string>();
  /**
   * The running `/enhance`, if any. One at a time (a second would race
   * the first for the buffer); aborted on send, Esc, switch, new and quit.
   */
  private promptEnhance: AbortController | null = null;
  /**
   * The running `/btw` side question, if any (ATO-1152). One at a time;
   * aborted on switch, new and quit so an answer never lands in a chat
   * it was not asked in. Sending or aborting the main turn leaves it be:
   * asking beside a running turn is the point.
   */
  private sideQuestion: AbortController | null = null;
  /**
   * Messages refused since the queue last had room, so a burst reads as
   * one escalating counter instead of N identical lines. Reset by the
   * first push that fits again.
   */
  private droppedWhileFull = 0;
  /**
   * How many leading `queue` entries are steering re-routes for the turn
   * currently in flight. New re-routes are spliced in at this index, so
   * they stay ahead of ordinary backlog (they are corrections to the turn
   * the operator is watching) while keeping their own typing order. Reset
   * whenever a turn starts — a message aimed at the previous turn is
   * ordinary backlog from the next one's point of view.
   */
  private steeredAhead = 0;
  /** `/think` (ATO-490): sent on every turn started from here; absent for `auto`. */
  private reasoningOverride: ReasoningEffort | undefined = undefined;
  /**
   * Abort handles of turns the operator switched away from — see
   * `detachRunningTurn`. Switching back re-attaches the handle; quit
   * aborts everything still parked here.
   */
  private readonly detachedTurns = new DetachedTurns();
  /**
   * Rolling log of the agent events emitted by this orchestrator's
   * running turns, keyed by session — what a switch-back replays so a
   * re-attached thread shows its own prompt and feed instead of the
   * empty stored snapshot. Fed by the bus tap in the constructor,
   * started per turn in `runOneTurn`, dropped when the turn ends.
   */
  private readonly turnEvents = new TurnEventBuffer();
  /**
   * Guards the bus tap against recording its own replay — without it a
   * second switch-back would replay every event twice.
   */
  private replayingTurnEvents = false;
  /**
   * The visible turn was re-attached by a switch-back mid-run and the
   * replay could not repaint all of it (the ring cap took its head), so
   * when it finishes the transcript is re-emitted from the saved session
   * instead of trusting the stream.
   */
  private reattachedMidTurn = false;
  /**
   * Live view of the model/backend pull the reducer also tracks
   * (`localModelsPanel.pull`), fed from the same bus events. The
   * pre-turn gate reads it to print real percent + bytes instead of a
   * bare "not downloaded" while the fix is already in flight.
   */
  private readonly chatPull = new ChatPullMirror();
  /** ATO-4564: the starter model fetched on a fresh install; a message sent meanwhile waits for it. Read with ?. : tests build the orchestrator without the constructor. */
  readonly starter: StarterAutostart;
  public exitCode = 0;
  public readonly tasks: TasksOrchestrator;
  public readonly skills: SkillsOrchestrator;
  public readonly projectTrust: ProjectTrustOrchestrator;
  public readonly appendLocalQuestion: AppendLocalQuestionOrchestrator;
  public readonly postReplyOffers: PostReplyOfferOrchestrator;
  public readonly memory: MemoryOrchestrator;
  public readonly mcp: McpOrchestrator;
  public readonly import: ImportOrchestrator;
  public readonly providers: ProvidersOrchestrator;
  public readonly fallback: FallbackOrchestrator;
  public readonly runMode: RunModeOrchestrator;
  public readonly localModels: LocalModelsOrchestrator;
  public readonly llmHealth: LlmHealthPoller;
  public readonly telegram: TuiTelegramOrchestrator;
  public readonly privacy: PrivacyOrchestrator;
  public readonly integrations: IntegrationsOrchestrator;
  public readonly swarm: SwarmOrchestrator;
  public readonly plugins: PluginsOrchestrator;
  public readonly issueReport: IssueReportOrchestrator;
  private readonly sessionRail: SessionRailOrchestrator;
  private readonly stopWatchingRoute: (() => void) | null;
  /** Removes this chat's monitor-notice handler (ATO-2436). */
  private readonly stopTakingMonitorWakes: (() => void) | null;

  constructor(
    private readonly runtime: AgentRuntime,
    private readonly bus: TuiEventBus & { emit(action: unknown): void },
    private readonly options: ChatOrchestratorOptions,
  ) {
    this.tasks = new TasksOrchestrator(runtime, bus, {
      getCurrentSessionId: () => this.session?.id ?? null,
      switchSession: (id) => this.switchSession(id),
      isCurrentSessionIncognito: () => isIncognitoSession(this.session),
    });
    this.skills = new SkillsOrchestrator(runtime, bus, { currentSession: () => this.session });
    this.projectTrust = new ProjectTrustOrchestrator({
      config: () => runtime.config, workingDir: () => runtime.capabilities.workingDir,
      emit: (action) => bus.emit(action),
      refresh: async () => { await runtime.refreshSkills(); this.skills.refresh(); },
    });
    this.memory = new MemoryOrchestrator(runtime, bus);
    this.mcp = new McpOrchestrator(runtime, bus);
    this.import = new ImportOrchestrator(runtime, bus, {
      refreshTasks: () => this.tasks.refresh(),
      refreshSessions: () => this.refreshRecentSessions(),
    });
    this.providers = new ProvidersOrchestrator(runtime, bus);
    this.fallback = new FallbackOrchestrator(bus);
    this.appendLocalQuestion = new AppendLocalQuestionOrchestrator({
      config: () => runtime.config,
      emit: (action) => bus.emit(action),
      refreshFallback: () => this.fallback.refresh(),
    });
    this.llmHealth = new LlmHealthPoller(bus, options.llamaUrl);
    this.localModels = new LocalModelsOrchestrator(bus, {
      onManagedModelSelected: (modelId) => {
        this.llmHealth.notifyCatalogModel(modelId);
      },
      // Every start path lands here — `/llm restart`, the supervisor's
      // death and wedge restarts, the launch start, a port move — so the
      // refresh a new server needs is done once, for all of them: the
      // tray label, and the runtime's `/props` profile the local
      // provider's capabilities (vision, context window) are read from.
      onManagedDaemonRestarted: () => {
        void this.llmHealth.refreshModelLabel();
        void runtime.refreshLocalModelProfile?.();
        this.starter?.noteDaemonReady();
        void this.resumeModelQueue();
        // The embedding daemon starts with chat: a memory that booted
        // before it, or lost it, attaches now. A no-op when memory
        // already uses the configured model, so it stays silent.
        void runtime.reconnectMemoryEmbeddings?.();
      },
      // The operator picked, pulled, removed or toggled an embedding
      // model: memory follows now instead of after a restart (ATO-351).
      onEmbeddingModelChanged: () => {
        void runtime.reconnectMemoryEmbeddings?.().then((result) => {
          const line = describeMemoryEmbeddingReconnect(result);
          if (line) bus.emit({ type: "runtime_info", line });
        });
      },
      onManagedPortMoved: async (url) => {
        // Same three steps as saving a URL by hand: the provider's base
        // URL was frozen at boot, the header and the poller read it too.
        await runtime.reloadLlmProvider("local-llama");
        bus.emit({ type: "llama_url_changed", url });
        this.llmHealth.updateUrl(url);
      },
      onManagedModelActivated: () => {
        // The operator put a model live and it actually serves — the
        // local equivalent of a verified cloud key. Deliberately NOT on
        // `onManagedDaemonRestarted`: that also fires from the
        // launch-time `autoStartIfReady`, which would report an ordinary
        // app start as a first-time setup. `llama.cpp` is the runner,
        // never the model id — a local model name is an arbitrary
        // operator string.
        runtime.reportModelConfigured("llama.cpp", "local");
      },
      // A background download that lands must not restart the daemon under a turn.
      isTurnRunning: () =>
        this.currentController !== null ||
        this.detachedTurns.size > 0 ||
        (this.runtime.turnController?.busySessionIds?.().length ?? 0) > 0,
      // Atomic Core could not be installed or started: fixed words only
      // (stage, reason code), never the message, which may hold a path.
      onLocalEngineFailed: (failure) => {
        runtime.reportLocalEngineFailed?.({ engine: "atomic-core", stage: failure.stage, reasonCode: failure.reasonCode });
      },
      // ATO-4754: the desktop's model download events, sent from the TUI.
      onModelDownloadEvent: (event) => runtime.reportProductEvent?.(event),
      // "Set up Telegram to get pinged": the hub is synced first so the
      // row exists to land on, then the tab is opened on that row.
      openIntegration: (id, message) => {
        this.integrations.refresh();
        bus.emit({ type: "ui_mode_set", mode: "debug" });
        bus.emit({ type: "tab_changed", tab: "integrations" });
        bus.emit({ type: "integrations_selected", id });
        bus.emit({ type: "integrations_opened" });
        bus.emit({ type: "integrations_action_settled", message });
      },
    });
    // A route moved onto the managed daemon mid-session adopts it the
    // way launch does (`adoptDaemonForRoute`) — every hot swap of the
    // active provider goes through the registry, whichever pane,
    // command or channel asked for it.
    this.stopWatchingRoute =
      runtime.providerRegistry?.onActiveTextChanged?.((id) => {
        this.localModels.adoptDaemonForRoute(id);
        this.skills.refresh();
      }) ?? null;
    // ATO-2436: monitor notices for the open chat run here, in view.
    this.stopTakingMonitorWakes =
      runtime.backgroundJobs?.onMonitorWake((wake) => this.takeMonitorWake(wake)) ?? null;
    this.runMode = new RunModeOrchestrator({
      runtime,
      bus,
      providers: this.providers,
      localModels: this.localModels,
    });
    this.telegram = new TuiTelegramOrchestrator(runtime, bus);
    this.postReplyOffers = new PostReplyOfferOrchestrator({
      runtime,
      emit: (action) => bus.emit(action),
      startTelegramSetup: () => this.telegram.advanceConnect(),
      upgradePromptUp: () => this.localModels?.starterUpgrade?.promptUp === true,
    });
    this.privacy = new PrivacyOrchestrator(runtime, bus);
    // The hub drives Telegram through its existing orchestrator rather
    // than reimplementing pairing / restart / enable.
    this.integrations = new IntegrationsOrchestrator(
      runtime,
      bus,
      this.telegram,
      undefined,
      undefined,
      // ATO-1630: Monid's row signs in through the MCP tab's own flow.
      {
        startSignIn: (name) => this.mcp.startSignIn(name),
        signOut: (name) => this.mcp.forgetSignIn(name),
      },
    );
    this.swarm = new SwarmOrchestrator(runtime, bus);
    this.plugins = new PluginsOrchestrator(bus);
    this.issueReport = new IssueReportOrchestrator(runtime, bus, {
      currentSessionId: () => this.session?.id ?? null,
    });
    this.sessionRail = new SessionRailOrchestrator(
      options.sessionRailLayout ?? configSessionRailLayoutStore,
      () => this.refreshRecentSessions(),
      // A pinned thread must show whatever its age: when it is off the
      // end of the pages `railSessions` has loaded — which, now that
      // the rail reads one page at a time, is most of the table — the
      // rail fetches it by id and builds the row the page would have.
      (sessionId) => {
        const state = this.runtime.sessionStore.load(sessionId);
        if (!state) return null;
        // ATO-1150: an archived chat stays off the rail, pinned or not.
        if (readSessionArchived(state.metadata) && state.id !== this.session?.id) return null;
        // ATO-2474: so does a chat in Trash; `listSummaryPage` leaves it out too.
        if (readSessionTrashed(state.metadata) && state.id !== this.session?.id) return null;
        // The rail's rows come from a SQL projection now (#367); a
        // pinned thread fetched by id is projected the same way here.
        return toPickerEntry(summariseSessionState(state));
      },
    );
    // Tap the bus rather than the runtime handler: what the reducer was
    // offered is exactly what a switch-back may need to replay, session
    // tags included. `record` no-ops for sessions without a running
    // TUI turn, so scheduler/HTTP-origin events cost one Map miss.
    bus.subscribe((action) => {
      if (this.replayingTurnEvents) return;
      if (action.type !== "agent_event" || action.sessionId === undefined) {
        return;
      }
      this.turnEvents.record(action.sessionId, action.event);
    });
    // A model picked while a thread is open belongs to that thread:
    // stamp it immediately so switching away before the next turn runs
    // does not lose the choice. `providers_select_chat_model` carries
    // both ids; `providers_set_active_text` names only the provider,
    // whose current default model the config still knows (setActiveText
    // does not change it, so reading here is not racing the write).
    bus.subscribe((action) => {
      if (action.type === "providers_select_chat_model") {
        this.stampSessionModel({
          providerId: action.providerId,
          chatModel: action.modelId,
        });
      } else if (action.type === "providers_set_active_text") {
        const resolved = resolveLlmConfig(getConfig());
        const entry = resolved.providers.find((p) => p.id === action.id);
        this.stampSessionModel({
          providerId: action.id,
          chatModel: entry?.defaultChatModel ?? entry?.model ?? null,
        });
      }
    });
    this.chatPull.attach(bus);
    this.starter = new StarterAutostart(bus, this.localModels);
  }

  /**
   * Boots the long-running side-channels (LLM health poller, Telegram
   * channel, recent-sessions sidebar) but **does not** allocate a chat
   * session — that is deferred to the first `sendMessage` so opening
   * the TUI to glance at sessions / settings does not litter the store
   * with empty rows. `newSession()` and `sendMessage()` are the only
   * paths that mint a fresh `SessionState`.
   */
  start(): void {
    if (this.started) return;
    this.started = true;
    // The rail's first page and the unreadable-row count are the boot's
    // only reads of the session table. A store that cannot answer must not abort the
    // rest of the boot — the chat, the poller and the channels work
    // without a session list.
    //
    // `refreshRecentSessions` reports its own failure now, so it needs no
    // guard; what is left to cover is `countUnreadable()`. Both speak on
    // the same `session list unavailable:` line, so a store that fails
    // BOTH reads — `database disk image is malformed` is the one that
    // does — must still say it once, the way it did before the rail grew
    // a guard of its own.
    const noticesBeforeRail = this.sessionListNotices;
    this.refreshRecentSessions();
    try {
      const unreadable = this.runtime.sessionStore.countUnreadable();
      if (unreadable > 0) {
        this.bus.emit({
          type: "runtime_info",
          line: `${unreadable} unreadable session(s) skipped`,
        });
      }
    } catch (err) {
      if (this.sessionListNotices === noticesBeforeRail) {
        const message = err instanceof Error ? err.message : String(err);
        this.noteSessionListUnavailable(message);
      }
    }
    this.llmHealth.start();
    this.telegram.start();
    this.privacy.refresh();
    // Boot the tasks orchestrator on TUI mount so the always-on
    // sidebar's Tasks pane has fresh data without waiting for the
    // operator to open the Tasks debug tab. Idempotent — opening the
    // Tasks tab later just re-uses the same interval.
    this.tasks.startAutoRefresh();
  }

  /**
   * A monitored background job has news for a chat (ATO-2436). Only the
   * open chat is shown here: it steers the running turn or starts the
   * next one the way a typed message would, under a line saying why.
   * Any other chat, or a moment this chat cannot take it, answers
   * `false` and the runtime steers that session or queues a task.
   */
  private takeMonitorWake(wake: MonitorWake): boolean {
    if (this.quitting || this.composerRoutePending) return false;
    const session = this.session;
    if (session === null || session.id !== wake.sessionId) return false;
    if (this.runtime.steer(session.id, wake.text)) {
      this.bus.emit({ type: "runtime_info", line: formatMonitorWakeLine(wake) });
      return true;
    }
    // A channel's guest session (ATO-2221): a turn started here would not
    // carry the guest restrictions; leave it to a running guest turn.
    if (isChannelGuestSession(session)) return false;
    if (this.currentController && this.queue.length >= MAX_QUEUED_MESSAGES) return false;
    // The line goes first, so it reads above the turn it starts.
    this.bus.emit({ type: "runtime_info", line: formatMonitorWakeLine(wake) });
    if (this.currentController) {
      this.queueAsSteer(wake.text);
      this.emitQueue();
    } else {
      void this.runOneTurn(wake.text);
    }
    return true;
  }

  /**
   * Allocates a fresh `SessionState` if none is active yet and notifies
   * listeners. Idempotent — callers can invoke before any operation
   * that needs a live session id (`sendMessage`, opening the working
   * dir for skill scripts, …).
   *
   * Deferred (`persist: false`): the row is written by the first turn,
   * not by the allocation. A session nobody typed into used to leave a
   * row the rail hides — it lists threads that have a first prompt — so
   * there was no row to press `x` on and it could never be deleted.
   * Nothing on this side needs the row earlier: `runTurn` falls back to
   * the caller's copy when the store cannot answer for the id, and
   * `executeTurn` opens the trace recorder itself.
   */
  private ensureSession(): SessionState {
    if (this.session) return this.session;
    this.session = this.runtime.createSession({ persist: false });
    this.bus.emit({ type: "session_created", sessionId: this.session.id });
    this.skills.refresh();
    this.refreshRecentSessions();
    return this.session;
  }

  /** Update the llama-server URL tracked by the footer health poller. */
  updateLlamaUrl(nextUrl: string): void {
    this.llmHealth.updateUrl(nextUrl);
  }

  /**
   * Fire-and-forget startup version check. When GitHub Releases report a
   * newer version (and the running binary can self-update), emit
   * `update_available` so the TUI can offer the in-app update. Any
   * failure (offline, rate-limited, dev build) is swallowed — the check
   * must never disturb a normal launch.
   */
  async checkForUpdate(): Promise<void> {
    if (!this.runtime.config.update.checkOnStartup) return;
    if (!canSelfUpdate()) return;
    // A deb, rpm or AUR install follows the system's updates; the offer
    // would only run an installer that refuses (install-source.ts).
    if (detectInstallSource()) return;
    try {
      const result = await checkForAppUpdate({
        repo: this.runtime.config.update.repo,
      });
      // ATO-1007: share of installs on the current version.
      this.runtime.reportUpdateChecked?.({
        latestVersion: result.latestVersion,
        updateAvailable: result.updateAvailable,
        requiredReason: result.requiredReason,
      });
      if (!result.updateAvailable) return;
      this.pendingUpdateVersion = result.latestVersion;
      this.requiredUpdate = result.requiredReason;
      this.bus.emit({
        type: "update_available",
        current: result.currentVersion,
        latest: result.latestVersion,
        required: result.requiredReason,
      });
    } catch {
      // Silent: a failed update check is never user-facing noise.
    }
  }

  /**
   * Run the canonical installer (`install.sh` on POSIX, `install.ps1` on
   * Windows) to upgrade the installed binary in place. Streams installer
   * output to the feed and emits `update_finished` when it settles. The
   * running process is not restarted — the reducer's success message asks
   * the user to relaunch.
   */
  private composerRoutePending = false;

  async chooseComposerEngine(engine: "atomic-core" | "llama-server", leg?: "orchestrator" | "worker"): Promise<void> {
    if (this.currentController || this.detachedTurns.size > 0 || this.runtime.turnController?.busySessionIds?.().length || this.composerRoutePending) {
      this.bus.emit({ type: "composer_notice", text: "Wait for the current work or model change to finish." });
      return;
    }
    const stillWanted = this.localModels.captureStopGuard();
    this.composerRoutePending = true;
    try {
      const rm = this.runMode.current();
      if (leg && (rm.effective !== "fusion" || (leg === "worker" ? rm.orchestratorProviderId : rm.workerProviderId) === "local-llama")) {
        this.bus.emit({ type: "composer_notice", text: "The other role uses the local engine. Swap the roles to move it." });
        return;
      }
      // The composer's local row carries the selected engine, so picking it is quiet when nothing changes.
      if (!await this.localModels.chooseEngine(engine, { quietIfSelected: true }) || !stillWanted()) return;
      if (leg) await this.runMode.setMode("fusion", { stillWanted, fusion: {
        orchestratorProvider: leg === "orchestrator" ? "local-llama" : rm.orchestratorProviderId!,
        workerProvider: leg === "worker" ? "local-llama" : rm.workerProviderId!,
      }});
      if (!stillWanted()) return;
      this.bus.emit({ type: "composer_switch_opened", kind: leg === "worker" ? "workers" : "model" });
    } catch (err) {
      this.bus.emit({ type: "composer_notice", text: err instanceof Error ? err.message : String(err) });
    } finally { this.composerRoutePending = false; void this.resumeModelQueue(); }
  }

  async chooseComposerFusionModel(leg: "orchestrator" | "worker", modelId: string): Promise<void> {
    if (this.currentController || this.detachedTurns.size > 0 || this.runtime.turnController?.busySessionIds?.().length || this.composerRoutePending) {
      this.bus.emit({ type: "composer_notice", text: "Wait for the current work or model change to finish." });
      return;
    }
    const stillWanted = this.localModels.captureStopGuard();
    this.composerRoutePending = true;
    try {
      const rm = this.runMode.current();
      if (rm.effective !== "fusion") return;
      const id = leg === "worker" ? rm.workerProviderId : rm.orchestratorProviderId;
      // ATO-1563: a foreign llama.cpp server serves what it loaded; a pick
      // there would only be a label, so none is written.
      const kind = resolveLlmConfig(getConfig()).providers.find((p) => p.id === id)?.kind;
      if (id !== "local-llama" && kind === "llama-server") {
        this.bus.emit({ type: "composer_notice", text: "This server runs the model it has loaded. Change the model on the server itself." });
        return;
      }
      if (id === "local-llama") {
        if (getConfig().localModels.managed.modelId === modelId) {
          if (!await this.localModels.startDaemon()) return;
        }
        // The composer's fusion worker pick: a selector, for the download it may start.
        else await this.localModels.setActive(modelId as import("../local-llm/index.js").LocalModelId, { trigger: "selector" });
        if (!stillWanted() || getConfig().localModels.managed.modelId !== modelId) return;
      }
      await this.runMode.setMode("fusion", { stillWanted, fusion: {
        orchestratorProvider: rm.orchestratorProviderId!, workerProvider: rm.workerProviderId!,
        ...(leg === "worker" ? { workerModel: modelId } : { orchestratorModel: modelId }),
      }});
    } catch (err) {
      this.bus.emit({ type: "composer_notice", text: err instanceof Error ? err.message : String(err) });
    } finally { this.composerRoutePending = false; void this.resumeModelQueue(); }
  }

  runUpdate(): void {
    // Replacing the binary under a running turn is the one mid-run slash
    // command with no safe outcome — now reachable because the editor
    // stays live. Refuse it instead of racing the installer.
    if (this.currentController || this.detachedTurns.size > 0) {
      this.notify(
        "update: refused while a turn is running (foreground or background) — abort it or let it finish first",
      );
      return;
    }
    this.bus.emit({ type: "update_started" });
    void (async () => {
      try {
        await runAppUpdate({
          repo: this.runtime.config.update.repo,
          onLine: (line) =>
            this.bus.emit({ type: "runtime_info", line: `[update] ${line}` }),
        });
        this.runtime.reportUpdateInstalled?.({
          version: this.pendingUpdateVersion,
          via: "tui",
        });
        this.bus.emit({
          type: "update_finished",
          ok: true,
          ...(this.pendingUpdateVersion
            ? { version: this.pendingUpdateVersion }
            : {}),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.bus.emit({ type: "update_finished", ok: false, error: message });
      }
    })();
  }

  openSessionPicker(): void {
    // Same list the rail shows. The menu's `N recent` badge counts the
    // rail's entries, so a picker with its own idea of the set would
    // open contradicting the number that advertised it.
    this.bus.emit({
      type: "session_picker_opened",
      sessions: this.railSessions(),
    });
  }

  /**
   * The rail lists threads, not allocations. A session exists the moment
   * `+ new` mints it — and a scheduled task, a webhook or a Telegram
   * chat persists its own immediately, because something else holds the
   * id before the first turn — but an unnamed row is noise: it says
   * "(empty)" until someone types, and two of them are
   * indistinguishable.
   *
   * So the list shows sessions that have been *spoken to*. The catch is
   * timing: the first user turn only reaches SQLite when the whole turn
   * finishes (`executeTurn` saves after the loop returns), so a
   * store-backed refresh at prompt time still sees nothing. These
   * entries bridge that window with a row built from the submitted
   * text, each retiring as soon as the store can answer for its id.
   *
   * A map, not a single slot: with a turn detached in the background,
   * the NEXT thread's first prompt would otherwise evict the detached
   * thread's stand-in — making the one session the operator most needs
   * to find again invisible in the rail and the picker until its turn
   * finishes. Bounded by construction: one entry per session whose
   * first turn has not been saved yet, i.e. at most the visible thread
   * plus the detached ones.
   */
  private readonly pendingRows = new Map<string, SessionPickerEntry>();

  /**
   * A rail repaint is never a turn's outcome, so it must not be able to
   * end one. `runOneTurn` calls this from its `finally`, where a throw
   * replaces the turn's result and skips the whole tail after the block
   * — the background-turn notice, the mid-turn re-attach re-emit, and
   * `this.queue.shift()` — and since every one of the three `runOneTurn`
   * call sites is a bare `void this.runOneTurn(...)`, including the
   * queue-drain recursion inside `runOneTurn` itself, the rejection is
   * unhandled and lands in the crash reporter.
   *
   * The throw that actually happens is the shutdown race: `shutdown()`
   * aborts the running turn and then closes the session store without
   * waiting for the turn's tail, so a tail landing after teardown reads
   * a dead SQLite handle — better-sqlite3 answers any statement after
   * `db.close()` with `TypeError: The database connection is not open`
   * (the memory decorators hit the same wall, see PR #496). That one is
   * expected: skip the emit, leave a line at `log.level=debug` — the
   * shipping default is `info`, so it costs an operator nothing — and let
   * the process finish exiting.
   *
   * Anything else is a real rail fault and stays visible, under the same
   * `session list unavailable:` line `start()` has always used for a
   * store that cannot list — a repaint that silently stops is how a rail
   * goes stale and lies about which threads exist.
   *
   * The guard sits here rather than in `railSessions()` or the SQL because
   * this method is the funnel: nine call sites in this file (seven direct,
   * plus the two callbacks handed to `ImportOrchestrator` and
   * `SessionRailOrchestrator`, which call it from four places of their
   * own) and every one of them only wants a repaint.
   */
  refreshRecentSessions(): void {
    let sessions: SessionPickerEntry[];
    try {
      sessions = this.railSessions();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isStoreGoneError(err)) {
        this.runtime.logger.debug("tui: rail refresh skipped, store is gone", {
          error: message,
        });
        return;
      }
      this.noteSessionListUnavailable(message);
      return;
    }
    // Built before the flag is read, not inline with it: `railTailReached`
    // is what the walk inside `railSessions` learned, so reading it first
    // would answer for the walk before this one.
    this.bus.emit({
      type: "recent_sessions_updated",
      sessions,
      morePages: !this.railTailReached,
    });
  }

  /**
   * How many `session list unavailable:` lines this orchestrator has
   * emitted. Only `start()` reads it, to tell whether the rail already
   * spoke for a store that is about to fail its second boot read too.
   */
  private sessionListNotices = 0;

  private noteSessionListUnavailable(message: string): void {
    this.sessionListNotices += 1;
    this.bus.emit({
      type: "runtime_info",
      line: `session list unavailable: ${message}`,
    });
  }

  /**
   * Pages of the store the rail has asked for so far. One at boot; one
   * more each time the cursor reaches the end of what is loaded.
   */
  private railPages = 1;

  /**
   * Did the last walk run out of rows? The store answering short is the
   * only honest end-of-table signal, and once it has answered short
   * there is nothing left to fetch.
   */
  private railTailReached = false;

  /**
   * The operator reached the bottom of the loaded list: take one more
   * page. No-op at the end of the table, so holding ↓ down on the last
   * row costs nothing.
   */
  loadMoreSessions(): void {
    if (this.railTailReached) return;
    this.railPages += 1;
    this.refreshRecentSessions();
  }

  /** Stored threads that have a first prompt, plus the pending ones. */
  private railSessions(): SessionPickerEntry[] {
    /* ATO-1150: chats archived (from the desktop's sidebar, or
       `POST /api/sessions/{id}/archived`) are left out of the rail and the
       session picker, which list the same set. The open chat stays, so
       archiving it elsewhere does not pull the row out from under it. */
    const openId = this.session?.id;
    const stored = this.railPage()
      .filter((row) => !row.archived || row.id === openId)
      .map((row) => toPickerEntry(row));
    // The manual order applies whether or not there are stand-ins.
    if (this.pendingRows.size === 0) return this.sessionRail.arrange(stored);
    const storedIds = new Set(stored.map((entry) => entry.sessionId));
    const pending: SessionPickerEntry[] = [];
    for (const [sessionId, entry] of this.pendingRows) {
      // The store caught up: drop the stand-in rather than render the
      // same session twice (the rail keys rows by session id).
      if (storedIds.has(sessionId)) {
        this.pendingRows.delete(sessionId);
        continue;
      }
      pending.push(entry);
    }
    // Newest stand-in first, matching the store's recency order.
    pending.reverse();
    // The manual order (if any) goes over the whole list: stand-ins are
    // ids the order has never seen, so they stay on top.
    return this.sessionRail.arrange([...pending, ...stored]);
  }

  /**
   * The rows the rail has asked for: `railPages` pages of the store,
   * walked by keyset cursor.
   *
   * A bounded window is only safe because the store no longer hands
   * back the unnamed rows that `+ new` and every scheduled task mint —
   * `listSummaryPage` filters them in SQL. That is what answers the
   * objection this read used to carry no LIMIT for: with blanks in the
   * result a window would fill up with rows the rail then hides, and
   * real conversations would be pushed off the end of it. They cannot
   * squat a window they are never in.
   *
   * Re-walked from the top on every refresh rather than appended to,
   * because the table moves under it: the turn that just finished put
   * its own thread back on top, and appending would list the rows it
   * displaced a second time. At `railPages === 1` — boot, every turn,
   * every switch, which is every refresh the operator did not ask for
   * by scrolling — that is exactly one page read.
   */
  private railPage(): SessionSummary[] {
    const rows: SessionSummary[] = [];
    let after: SessionSummaryCursor | undefined;
    for (let page = 0; page < this.railPages; page += 1) {
      const batch = this.runtime.sessionStore.listSummaryPage({
        limit: RAIL_PAGE_SIZE,
        ...(after ? { after } : {}),
      });
      rows.push(...batch);
      if (batch.length < RAIL_PAGE_SIZE) {
        this.railTailReached = true;
        return rows;
      }
      after = sessionSummaryCursorAfter(batch) ?? undefined;
    }
    this.railTailReached = false;
    return rows;
  }

  /**
   * Shift+↑/↓ or a row drag in the rail: put `sessionId` on slot
   * `toIndex` of the list as displayed, remember the order, re-emit.
   */
  moveSession(sessionId: string, toIndex: number): void {
    this.sessionRail.moveSession(sessionId, toIndex);
  }

  /**
   * `p` or the row's `↑` in the rail: pin `sessionId` to the top block,
   * or release it. A config write only — the session row is untouched,
   * so a pin never bumps `updatedAt`.
   */
  togglePinned(sessionId: string): void {
    this.sessionRail.togglePinned(sessionId);
  }

  /**
   * Put the current session on the rail the instant its first prompt is
   * sent, named by that prompt. Called from `runOneTurn`, which is the
   * one funnel every first turn passes through — `sendMessage` and
   * `steerMessage` both land there, and hooking either alone would miss
   * `/steer <text>` as an opening prompt.
   */
  private noteFirstPrompt(text: string): void {
    const session = this.session;
    if (!session) return;
    if (this.pendingRows.has(session.id)) return;
    if (hasFirstPrompt(session)) return;
    this.pendingRows.set(session.id, {
      sessionId: session.id,
      workingDir: session.workingDir,
      turnCount: 1,
      stepCount: 0,
      updatedAt: Date.now(),
      preview: text,
      pinned: false,
    });
    this.refreshRecentSessions();
  }

  /**
   * Remove a session for good, from the rail's `x` (confirmed).
   *
   * Deleting the thread the operator is *in* would leave the app
   * pointed at a row that no longer exists, so that case rolls straight
   * into a fresh session — the same landing `/new` gives. Deleting any
   * other thread only refreshes the list.
   *
   * Refused mid-turn for the same reason switching is: the running turn
   * writes its transcript back to the store when it finishes, which
   * would resurrect the row that was just deleted.
   */
  deleteSession(sessionId: string): void {
    if (this.quitting) return;
    // Scoped to the thread being deleted: a running turn elsewhere is
    // no reason to refuse. The visible controller covers the window
    // before the queued turn reaches `isBusy`; `detachedTurns` covers
    // the same window for a backgrounded one.
    if (this.currentController && this.session?.id === sessionId) {
      this.bus.emit({
        type: "system_message",
        text: "cannot delete this session while its turn is running — press esc to stop it first",
        variant: "warn",
      });
      return;
    }
    if (this.detachedTurns.has(sessionId)) {
      this.bus.emit({
        type: "system_message",
        text: "cannot delete that session — its turn is still running in the background (switch to it and press esc to stop it)",
        variant: "warn",
      });
      return;
    }
    // …and not only OUR turn. The same store is written by turns this
    // orchestrator never sees: a scheduled task, a Telegram message, an
    // HTTP call. Deleting a session while one of those is mid-turn does
    // not stick — `executeTurn` saves the finished session afterwards,
    // and `save()` is an upsert, so the thread reappears on the rail
    // with its whole transcript. The turn controller is the one place
    // that knows about every origin.
    if (this.runtime.turnController.isBusy(sessionId)) {
      this.bus.emit({
        type: "system_message",
        text: "cannot delete that session — a turn is running on it (a scheduled task, Telegram, or the HTTP API)",
        variant: "warn",
      });
      return;
    }
    const deletingCurrent = this.session?.id === sessionId;
    this.pendingRows.delete(sessionId);
    this.runtime.sessionStore.delete(sessionId);
    this.bus.emit({
      type: "system_message",
      text: `session deleted${deletingCurrent ? " — started a fresh one" : ""}`,
    });
    if (deletingCurrent) {
      this.newSession();
      return;
    }
    this.refreshRecentSessions();
  }

  switchSession(sessionId: string): void {
    if (this.quitting) return;
    this.cancelPromptEnhance();
    this.cancelSideQuestion();
    if (this.currentController && this.session?.id === sessionId) {
      // Enter on the picker row that is already open, mid-run.
      // Re-loading would replace the live transcript with the stale
      // stored copy (a running turn saves only when it finishes), and
      // detaching first would drop the queue and deny the approval for
      // nothing — so this is a no-op, not a round-trip.
      this.bus.emit({ type: "session_picker_closed" });
      this.bus.emit({
        type: "runtime_info",
        line: `already on session ${sessionId}`,
      });
      return;
    }
    // A thread backgrounded mid-FIRST-turn has no row yet — the TUI's
    // sessions are deferred and the first turn saves only when it
    // finishes — so the store cannot answer for it. The detached turn
    // parked the live session object; it stands in until the row lands.
    const loaded =
      this.runtime.sessionStore.load(sessionId) ??
      this.detachedTurns.sessionFor(sessionId);
    if (!loaded) {
      this.bus.emit({
        type: "runtime_info",
        line: `session ${sessionId} not found`,
      });
      return;
    }
    const notices = this.leaveCurrentSession();
    this.session = loaded;
    this.skills.refresh();
    // Switching back into a thread whose turn we backgrounded earlier
    // re-attaches the abort handle: Esc aborts, Enter steers, exactly
    // as if the operator had never left.
    const resumed = this.detachedTurns.take(sessionId);
    if (resumed) this.currentController = resumed;
    // The FIFO also owns between-turn maintenance. Only a persisted turn
    // mark or a reattached controller makes this an agent turn; otherwise
    // compaction would leave a fake running turn after its own events end.
    const running =
      resumed !== null || (this.runtime.turnController.isBusy(sessionId) && loaded.status === "running");
    this.bus.emit({
      type: "session_switched",
      sessionId: loaded.id,
      workingDir: loaded.workingDir,
      messages: turnsToMessages(loaded.turns),
      running,
      // Restore the context gauge this session persisted with its last
      // turn (absent on threads that never ran one — the reducer then
      // resets the chip rather than keeping the old thread's figure).
      ...(loaded.contextUsage ? { contextUsage: loaded.contextUsage } : {}),
      // The live checklist this thread persisted (ATO-486).
      ...(loaded.plan ? { plan: loaded.plan } : {}),
      ...(loaded.sessionUsage ? { sessionUsage: loaded.sessionUsage } : {}),
    });
    // The stored snapshot above misses everything the still-running
    // turn has said (a turn saves only when it finishes — for a thread
    // mid-first-turn the snapshot is EMPTY, prompt included). Repaint
    // from the event log before anything else lands in the transcript.
    // A replay that covered the whole turn leaves the screen exactly as
    // if the operator had never left, so only a lossy one asks for the
    // end-of-turn repaint from the saved session.
    if (resumed) this.reattachedMidTurn = !this.replayTurnEvents(loaded.id);
    this.refreshRecentSessions();
    this.bus.emit({
      type: "runtime_info",
      line: `switched to session ${loaded.id} (${loaded.turnCount} turn${loaded.turnCount === 1 ? "" : "s"})${
        running ? " — a turn is still running here" : ""
      }`,
    });
    // Each thread keeps the model it ran on: entering one whose stamp
    // differs from the active provider/model re-applies it.
    this.restoreSessionModel(loaded);
    const storedGoal = readGoalState(loaded.metadata);
    this.showGoal(storedGoal);
    // A goal a restart cut off waits for the person (ATO-1038).
    if (storedGoal !== null && isInterruptedGoal(storedGoal) && !running) {
      this.bus.emit({
        type: "system_message",
        text: "this chat's goal was running when the agent stopped. It will not continue on its own: /goal resume continues it, /goal clear drops it",
      });
    }
    // After `session_switched`, so they land in the new transcript
    // rather than the one that was just replaced.
    for (const notice of notices) this.notify(notice);
    // A fusion run of this thread that a restart cut off (ATO-617).
    const fusionNotice = formatSessionFusionNotice(
      this.runtime.fusionRuns?.listResumable(loaded.id) ?? [],
    );
    if (fusionNotice !== null) {
      this.bus.emit({ type: "system_message", text: fusionNotice });
    } else if (
      !running &&
      (this.runtime.interruptedTurns?.pending(loaded.id) ?? null) !== null
    ) {
      // A chat turn of this thread that a restart cut off (ATO-448):
      // offered, never continued on its own. A fusion run's own offer
      // above already covers a cut-off fan-out.
      this.bus.emit({ type: "system_message", text: INTERRUPTED_TURN_NOTICE });
    }
    // A turn parked on an approval in THIS thread asked its question
    // while another transcript was on screen, where it surfaced only as
    // a pointer notice (approval keys never answer for an off-screen
    // thread). Its owner is visible now — re-raise the actual prompt.
    const parkedApproval = this.runtime.approvals.pendingRequestForSession(
      loaded.id,
    );
    if (parkedApproval) {
      this.bus.emit({ type: "approval_requested", request: parkedApproval });
    }
  }

  /**
   * Re-apply the model the target session last ran on, when it differs
   * from the active one (`planModelRestore` decides). Goes through the
   * LLM panel's own bus actions so config persistence, provider reload
   * and panel refresh all happen in the one place that already owns
   * them. A stamped provider that has since been removed changes
   * nothing and says so.
   */
  private restoreSessionModel(loaded: SessionState): void {
    const plan = planModelRestore(
      readSessionLlmStamp(loaded.metadata),
      resolveLlmConfig(getConfig()),
    );
    const line = describeModelRestore(plan);
    if (line) this.bus.emit({ type: "runtime_info", line });
    if (plan.kind === "select") {
      this.bus.emit({
        type: "providers_select_chat_model",
        providerId: plan.providerId,
        modelId: plan.modelId,
      });
    } else if (plan.kind === "activate") {
      this.bus.emit({
        type: "providers_set_active_text",
        id: plan.providerId,
      });
    }
  }

  /**
   * Seed the live plan from the plan-mode reply the operator just
   * approved (ATO-486). Only for the "run it" message, only when the
   * reply holds a list, and never over a plan the model is already
   * keeping open: that one is newer than the prose. The session is
   * saved only when it is already persisted; a deferred one carries the
   * seed into its first save.
   */
  private seedPlanForExecution(text: string): void {
    const session = this.session;
    if (!session || text !== EXECUTE_PLAN_MESSAGE) return;
    if (planHasOpenItems(session.plan)) return;
    const reply = lastAssistantReplyText(session.turns);
    if (reply === undefined) return;
    const seeded = seedPlanFromReply(reply, Date.now());
    if (seeded === null) return;
    this.session = recordPlan(session, seeded);
    if (this.runtime.sessionStore.load(session.id) !== null) {
      this.runtime.sessionStore.save(this.session);
    }
    this.bus.emit({
      type: "agent_event",
      sessionId: session.id,
      event: {
        type: "llm_event",
        event: { type: "plan_updated", plan: seeded, stepIndex: -1 },
      },
    });
  }

  /**
   * Write the provider/model stamp onto the open session and persist
   * it. No-op without a live session — the choice then simply stays the
   * global default the next session inherits.
   */
  private stampSessionModel(stamp: SessionLlmStamp): void {
    const session = this.session;
    if (!session) return;
    this.session = {
      ...session,
      metadata: { ...session.metadata, [SESSION_LLM_METADATA_KEY]: stamp },
    };
    this.runtime.sessionStore.save(this.session);
  }

  /**
   * Re-offer the re-attached turn's buffered events to the reducer.
   * They are tagged with the now-visible session, so they apply; live
   * events continue from where the buffer ends. When the ring cap ate
   * the head of the turn the gap is announced rather than papered over
   * — and the end-of-turn re-emit from the saved session restores the
   * authoritative transcript then. Returns whether the replay was whole.
   */
  private replayTurnEvents(sessionId: string): boolean {
    const waiting = this.waitingModelMessages.get(sessionId);
    if (waiting !== undefined) this.bus.emit({ type: "message_waiting_for_model", sessionId, text: waiting });
    const buffered = this.turnEvents.snapshot(sessionId);
    if (!buffered) return false;
    this.replayingTurnEvents = true;
    try {
      if (buffered.dropped > 0) {
        this.bus.emit({
          type: "system_message",
          text: formatReplayGapNotice(buffered.dropped),
          variant: "warn",
        });
      }
      for (const event of buffered.events) {
        this.bus.emit({ type: "agent_event", event, sessionId });
      }
    } finally {
      this.replayingTurnEvents = false;
    }
    return buffered.dropped === 0;
  }

  /**
   * Book the visible session out before another takes its place, and
   * return the notices to show once the new transcript is up.
   *
   * With a turn in flight this is a DETACH, not an abort: the
   * concurrency contract gives every session its own FIFO and runs
   * sessions in parallel (see ../runtime/docs/lifecycle.md), so the
   * turn keeps executing against its own session and saves its
   * transcript there. What must not follow the operator to the new
   * thread:
   *
   * - the abort handle — Esc in the new thread must abort nothing;
   *   parked in `detachedTurns` and restored on switch-back;
   * - parked queue messages — aimed at the old thread; announced drop
   *   with previews, same shape as the abort path, never silent;
   * - a pending approval — the modal closes with the transcript it
   *   asks about, so the request is denied at the gate with an
   *   explicit reason; left unresolved it would park the turn forever
   *   on `await request()`;
   * - session grants — deferred, not dropped: the running turn keeps
   *   the exceptions the operator granted it, and `runOneTurn` clears
   *   them when the backgrounded turn finishes. Yanking them here
   *   would make the background turn re-prompt from off screen.
   *
   * With no turn of OURS in flight, the approval deny and the grant
   * clear still apply — scoped to the thread being left. The deny does
   * not depend on who started the turn: a scheduler/HTTP-origin turn's
   * pending approval is just as unanswerable once its transcript is
   * gone, and skipping it would park that turn forever.
   */
  private leaveCurrentSession(): TranscriptNotice[] {
    const notices: TranscriptNotice[] = [];
    const previous = this.session;
    if (!previous) return notices;
    // ATO-586: leaving an incognito chat closes it. Its turn is stopped
    // (it would only keep writing a chat about to be deleted), and the
    // runtime deletes the row and trace once that turn has ended.
    if (isIncognitoSession(previous)) {
      this.currentController?.abort();
      this.runtime.discardIncognitoSession?.(previous.id);
      notices.push({ text: INCOGNITO_CLOSED_NOTICE });
    }
    // Denied for ANY pending approval on the thread being left, not
    // only when the parked turn is ours: a scheduler/HTTP/Telegram-
    // origin turn parks on the same gate, and the switch drops its
    // modal exactly the same way — left unanswered, that turn waits on
    // `await request()` forever and its session stays busy for good.
    // `denyPendingForSession` is session-scoped and a counted no-op
    // when nothing is pending.
    const denied = this.runtime.approvals.denyPendingForSession(
      previous.id,
      SWITCHED_AWAY_APPROVAL_REASON,
    );
    if (denied > 0) {
      notices.push({
        text: "the pending approval was denied — you switched away while it waited for an answer",
      });
    }
    if (!this.currentController) {
      const dropped = [...this.queue];
      if (dropped.length) {
        this.clearQueue();
        notices.push({ text: formatDroppedQueueOnSwitchNotice(dropped) });
      }
      this.runtime.approvals.clearSessionGrants(previous.id);
      return notices;
    }
    // Esc+1 and then a switch before the cancel lands: the turn is
    // stopping, not "continuing in the background". It is still parked
    // — its end-of-turn cleanup keys on that, and a switch-back while it
    // unwinds re-attaches it — but nothing claims it is still working.
    const stopping = this.currentController.signal.aborted;
    const dropped = [...this.queue];
    if (dropped.length > 0) {
      this.queue.length = 0;
      this.droppedWhileFull = 0;
      this.emitQueue();
      this.releaseDroppedResumes(previous.id, dropped);
      notices.push({ text: formatDroppedQueueOnSwitchNotice(dropped) });
    }
    this.steeredAhead = 0;
    this.detachedTurns.park(previous, this.currentController);
    this.currentController = null;
    this.reattachedMidTurn = false;
    if (stopping) return notices;
    // The one notice that names a thread still working for the
    // operator: it carries the id so the transcript can offer the way
    // back, not just the sentence.
    notices.push({
      text: formatDetachedTurnNotice(previous.id),
      switchToSessionId: previous.id,
    });
    return notices;
  }

  dumpProfile(): void {
    try {
      const facts = this.runtime.profileStore.list();
      this.bus.emit({
        type: "system_message",
        text: formatProfileSystemMessage(facts),
      });
      if (facts.length === 0) {
        this.bus.emit({
          type: "runtime_info",
          line: "profile: (empty) — use memory.profile.set to record cross-session facts",
        });
        return;
      }
      const sorted = [...facts].sort((a, b) => a.key.localeCompare(b.key));
      this.bus.emit({
        type: "runtime_info",
        line: `profile (${sorted.length} fact${sorted.length === 1 ? "" : "s"}):`,
      });
      for (const fact of sorted) {
        this.bus.emit({
          type: "runtime_info",
          line: `  - ${formatProfileFactLine(fact)}`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const line = `profile read failed: ${msg}`;
      this.bus.emit({ type: "runtime_info", line });
      this.bus.emit({ type: "system_message", text: line });
    }
  }

  /** Emit the installed skill catalog into chat + event feed (`/skills dump`). */
  dumpSkillCatalog(): void {
    try {
      const workspace = this.skills.workspace();
      const catalog = workspace ? workspace.skills.entries.filter(e => !e.disabledReasons.length).map(e => ({ name: e.record.manifest.name, description: e.record.manifest.description, source: e.record.source })) : this.runtime.skillCatalog;
      const dropped = workspace ? 0 : this.runtime.skillCatalogDropped;
      this.bus.emit({
        type: "system_message",
        text: formatSkillCatalogSystemMessage(catalog, dropped),
      });
      if (catalog.length === 0) {
        this.bus.emit({
          type: "runtime_info",
          line: "skills: (none installed)",
        });
        return;
      }
      this.bus.emit({
        type: "runtime_info",
        line: `skill catalog (${catalog.length}):`,
      });
      for (const e of catalog) {
        this.bus.emit({
          type: "runtime_info",
          line: `  - ${e.name} (${e.source}): ${e.description}`,
        });
      }
      if (dropped > 0) {
        this.bus.emit({
          type: "runtime_info",
          line: skillCatalogOmittedFeedLine(dropped),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const line = `skill catalog read failed: ${msg}`;
      this.bus.emit({ type: "runtime_info", line });
      this.bus.emit({ type: "system_message", text: line });
    }
  }

  /**
   * `/new worktree` (ATO-576): a fresh session in a git worktree of its
   * own. Outside a git repository nothing changes and the reason is
   * shown. Each start also sweeps idle worktrees whose branches are
   * merged and clean; the one on screen is never touched.
   */
  async newWorktreeSession(): Promise<void> {
    if (this.quitting) return;
    const started = await startWorktreeSession(this.runtime);
    if (!started.ok) {
      this.notify(started.message);
      return;
    }
    this.newSession(started.session);
    this.bus.emit({ type: "runtime_info", line: started.notice });
    this.bus.emit({ type: "system_message", text: started.notice });
    void sweepIdleWorktrees(this.runtime, new Set([started.session.id]))
      .then((swept) => {
        if (swept.removed.length > 0) {
          this.bus.emit({ type: "runtime_info", line: `removed ${swept.removed.length} idle merged worktree(s)` });
        }
      })
      .catch(() => undefined);
  }

  /**
   * Start a fresh session (or adopt `prepared`, e.g. a worktree session).
   * `incognito` (ATO-586, `/incognito`) opens an incognito chat: nothing
   * from it is saved to memory, the rail never lists it, and it is deleted
   * when the operator leaves it or quits.
   */
  newSession(prepared?: SessionState, options: { incognito?: boolean } = {}): void {
    if (this.quitting) return;
    this.cancelPromptEnhance();
    this.cancelSideQuestion();
    // A running turn keeps running in its old thread — see
    // `leaveCurrentSession`. A fresh session starts with no point
    // exceptions of its own; the previous thread's grants are cleared
    // on leave (or, if its turn is still running, when that turn ends).
    const notices = this.leaveCurrentSession();
    // Deferred like `ensureSession`'s, and for the same reason: a `+ new`
    // the operator never types into leaves no row behind. The one left
    // here is dropped as soon as the next `+ new` or switch replaces it.
    this.session = prepared ?? this.runtime.createSession({
      persist: false,
      ...(options.incognito === true ? { incognito: true } : {}),
    });
    this.skills.refresh();
    this.clearQueue();
    clearTtyScreen(process.stdout);
    this.bus.emit({
      type: "session_switched",
      sessionId: this.session.id,
      workingDir: this.session.workingDir,
      messages: [],
    });
    this.refreshRecentSessions();
    this.bus.emit({
      type: "runtime_info",
      line: `new session ${this.session.id} created`,
    });
    this.showGoal(null);
    for (const notice of notices) this.notify(notice);
    if (options.incognito === true) {
      this.bus.emit({ type: "system_message", text: INCOGNITO_OPENED_NOTICE });
    }
  }

  private holdComposerSubmission(text: string): boolean {
    if (!this.composerRoutePending) return false;
    this.emitQueue();
    this.bus.emit({ type: "input_changed", value: text });
    this.bus.emit({ type: "composer_notice", text: "The model is changing. Your message is kept here; send it when the change finishes." });
    return true;
  }

  /** ATO-2467: a message sent while `/rewind` runs waits in the composer, not on the old chat. */
  private holdDuringRewind(text: string): boolean {
    if (!this.rewindApplying) return false;
    this.emitQueue();
    this.bus.emit({ type: "input_changed", value: text });
    this.bus.emit({ type: "composer_notice", text: "Rewinding. Your message is kept here; send it when the rewind finishes." });
    return true;
  }

  sendMessage(text: string): void {
    // Sending is the person's answer to the draft; a rewrite landing in
    // the composer after it would be noise.
    this.cancelPromptEnhance();
    if (this.holdComposerSubmission(text)) return;
    if (this.holdDuringRewind(text)) return;
    if (this.quitting) return;
    this.ensureSession();
    if (this.currentController) {
      if (this.queue.length >= MAX_QUEUED_MESSAGES) {
        this.droppedWhileFull += 1;
        // Re-publish an unchanged queue on purpose: the reducer already
        // inserted this message optimistically on `message_queued`, and
        // only an authoritative `queue_changed` takes it back off the
        // strip. Skipping the emit here would leave the operator looking
        // at a parked message that is never going to run.
        this.emitQueue();
        // The optimistic `message_queued` already cleared the editor, so
        // a refusal that only warned would lose the typed text entirely.
        // Hand it back to the buffer instead.
        this.bus.emit({ type: "input_changed", value: text });
        this.notify(
          `queue: full at ${MAX_QUEUED_MESSAGES} — dropped ${this.droppedWhileFull} message${
            this.droppedWhileFull === 1 ? "" : "s"
          } (returned to the editor); esc stops the run, /queue clear empties it`,
        );
        return;
      }
      this.droppedWhileFull = 0;
      this.queue.push(text);
      this.emitQueue();
      return;
    }
    void this.runOneTurn(text);
  }

  /**
   * Fold a message into the turn already running on this session
   * (Enter in `steer` mode, and `/steer <msg>` one-shots).
   *
   * Steer first; on refusal the message must still go somewhere — and
   * not behind ordinary backlog: `currentController` is set strictly
   * earlier than the loop opens its window, so a refusal can mean "not
   * yet" as well as "too late" or "full". `queueAsSteer` splices it
   * ahead of backlog, behind steers already re-routed for the same
   * turn, so typing order survives. `steer`'s answer is the only fact
   * consulted — see ../runtime/docs/lifecycle.md.
   */
  steerMessage(text: string): void {
    if (this.holdComposerSubmission(text)) return;
    if (this.quitting) return;
    const session = this.ensureSession();
    // Offered to the inbox unconditionally: `steer`'s return value is
    // the one authoritative fact (see ../runtime/docs/lifecycle.md), and
    // since threads stay switchable mid-run, the turn running on this
    // session is not necessarily one this orchestrator started — a
    // scheduled task's or Telegram's turn is just as steerable.
    if (this.runtime.steer(session.id, text)) {
      // A steered command message keeps the running turn's model.
      takeCommandTurnModel(text);
      this.bus.emit({
        type: "runtime_info",
        line: "steering the running turn — the agent reads it at the next step",
      });
      return;
    }
    if (this.currentController) {
      if (this.queue.length >= MAX_QUEUED_MESSAGES) {
        this.droppedWhileFull += 1;
        this.emitQueue();
        this.bus.emit({ type: "input_changed", value: text });
        this.notify(
          `queue: full at ${MAX_QUEUED_MESSAGES} — the steer could not be parked (returned to the editor)`,
        );
        return;
      }
      this.droppedWhileFull = 0;
      this.queueAsSteer(text);
      this.emitQueue();
      this.bus.emit({
        type: "runtime_info",
        line: "steering the running turn — it cannot take this one, so it runs as the next turn",
      });
      return;
    }
    void this.runOneTurn(text);
  }

  /**
   * Queue a message that was meant as a steer but could not be folded
   * into the running turn — ahead of ordinary backlog, behind steers
   * already re-routed for the same turn.
   */
  private queueAsSteer(text: string): void {
    this.queue.splice(this.steeredAhead, 0, text);
    this.steeredAhead += 1;
  }

  /**
   * Re-route steering messages the turn accepted but never delivered.
   *
   * `RunTurnResult.undelivered` carries anything pushed after the loop's
   * last step boundary — during the final inference, or into a turn
   * cancelled before it stepped. The runtime contract makes re-routing the caller's
   * job: `steer` already answered "yes" to whoever sent these, so
   * dropping them here would lose a message the operator watched being
   * accepted. They go to the FRONT of the queue — ahead of
   * `queueAsSteer`'s entries too: they are corrections aimed at the turn
   * that just ran, and anything already queued was typed after `steer`
   * had refused it.
   */
  private rerouteUndelivered(undelivered: readonly string[] | undefined): void {
    if (undelivered === undefined || undelivered.length === 0) return;
    this.queue.unshift(...undelivered);
    this.emitQueue();
    this.notify(
      `${undelivered.length} message${
        undelivered.length === 1 ? "" : "s"
      } arrived too late for that turn — sending ${
        undelivered.length === 1 ? "it" : "them"
      } next`,
    );
  }

  /**
   * `/think <level>` (ATO-490): the reasoning level of the next turns
   * this window starts, in every chat, until changed. A turn already
   * running keeps the level it started with; `auto` sends none.
   */
  setReasoningLevel(level: ReasoningLevel): void {
    this.reasoningOverride = reasoningOverrideFor(level);
  }

  /**
   * Drop every parked message without touching the running turn
   * (`/queue clear`). No-op on an empty queue so the TUI is not spammed
   * with redundant `queue_changed` frames.
   */
  clearQueue(): void {
    // Even an empty queue can carry a stale steer watermark.
    this.steeredAhead = 0;
    if (this.queue.length === 0) return;
    const dropped = [...this.queue];
    this.queue.length = 0;
    this.emitQueue();
    if (this.session) this.releaseDroppedResumes(this.session.id, dropped);
  }

  /**
   * Move parked message `from` to index `to` (0-based), for `/queue next`
   * and `/queue move` (ATO-2476). The steer watermark follows the message
   * (queue-order.ts). False, and nothing published, when there is no such
   * message or place or nothing would move.
   */
  moveQueued(from: number, to: number): boolean {
    const ahead = moveQueuedMessage(this.queue, from, to, this.steeredAhead);
    if (ahead === null) return false;
    this.steeredAhead = ahead;
    this.emitQueue();
    return true;
  }

  /**
   * A `/resume` message (ATO-448) dropped before its turn started: the
   * cut-off turn is offered again instead of being lost.
   */
  private releaseDroppedResumes(sessionId: string, dropped: readonly string[]): void {
    if (dropped.some(isInterruptedTurnResumeMessage)) {
      this.runtime.interruptedTurns?.release(sessionId);
    }
  }

  /**
   * Take the chat's last question and its answer back out of the session
   * (ATO-1302), so `[try again]` on that question asks it afresh instead
   * of appending a second turn the model reads after the first answer.
   *
   * Only removes, the way `POST /api/sessions/{id}/rollback-last-turn`
   * does (`../http/route-rollback-last-turn.ts`); the caller sends the
   * returned text again through the ordinary submit path, so a retry
   * runs exactly the path a first try does. What may be undone is
   * `planLastTurnRollback`'s call (no tools, no steer, not compacted).
   *
   * Refused while anything could still write the session or depends on
   * its tail: a turn of ours (`currentController`), parked messages
   * (they were typed after the answer being removed), a model change
   * holding submissions, a manual compaction, or a turn another origin
   * runs on the same chat. A refusal changes nothing.
   */
  rollbackLastTurn(expect: LastTurnRollbackOptions = {}): LastTurnRollbackOutcome {
    const session = this.session;
    if (this.quitting || !session) return { ok: false, code: "nothing_to_undo" };
    if (
      this.currentController !== null ||
      this.queue.length > 0 ||
      this.composerRoutePending ||
      this.pendingCompactions.has(session.id) ||
      this.waitingModelMessages.has(session.id) ||
      this.runtime.turnController.isBusy(session.id)
    ) {
      return { ok: false, code: "turn_in_progress" };
    }
    // `expect`: the bubble clicked, by text and position; a different
    // stored last question (a failed turn never recorded) is refused, not
    // removed. A stopped turn is refused too (`turn_stopped`).
    const plan = planLastTurnRollback(session, expect);
    if (!plan.ok) return { ok: false, code: plan.code };
    // Stop a compaction started on this chat: it would summarise the turn
    // being removed (a background rolling summary re-checks before saving).
    this.runtime.cancelSessionCompaction?.(session.id);
    this.session = plan.state;
    // Saved, not only held: `/resume` and the rail read the store, and a
    // restart before the resend lands must not bring the old answer back.
    this.runtime.sessionStore.save(plan.state);
    // A stopped turn keeps its resume marker; the turn it points at is gone.
    this.runtime.sessionStore.clearTurnProgress(session.id);
    return { ok: true, text: plan.text };
  }

  /**
   * `/rewind` (ATO-1057): open the picker of the chat's earlier
   * questions. Refused while anything could still write the session,
   * under the same rule as {@link rollbackLastTurn}.
   */
  openRewindPicker(): void {
    const session = this.session;
    if (this.quitting) return;
    if (this.rewindBusy()) {
      this.bus.emit({ type: "system_message", text: rewindRefusalText("turn_in_progress") });
      return;
    }
    const points = session ? listRewindPoints(session) : [];
    if (points.length === 0) {
      this.bus.emit({ type: "system_message", text: rewindRefusalText("nothing_to_rewind") });
      return;
    }
    this.bus.emit({ type: "rewind_picker_opened", points });
  }

  /**
   * `/sessions --deleted | --restore` (ATO-2474): a restored chat goes back
   * on the rail, pinned again when it was pinned (ATO-3925; its folder and
   * archive flag are put back by `runSessionsTrash`).
   */
  sessionsTrash(request: SessionsTrashRequest): void {
    const out = runSessionsTrash(this.runtime.sessionStore, request, this.runtime.config.paths.stateDir);
    this.bus.emit({ type: "system_message", text: out.text });
    if (out.restoredId === undefined) return;
    if (out.restoredPlace?.pinned === true) this.sessionRail.pinSession(out.restoredId);
    else this.refreshRecentSessions();
  }

  /**
   * `/export` (ATO-1054): write the open chat, as held now, to a file
   * and say where in the chat. A running turn is exported up to where
   * it is.
   */
  async exportOpenChat(request: ChatExportRequest): Promise<void> {
    const text = await writeChatExport(this.session, request);
    this.bus.emit({ type: "system_message", text });
  }

  /**
   * A question was picked in the `/rewind` list (ATO-2467): work out
   * which files a rewind there would put back, then let the box offer
   * "Chat and files / Chat only / Files only". A refusal closes the box
   * and says why in the chat.
   */
  async openRewindChoice(turnIndex: number, expectText: string): Promise<void> {
    const session = this.session;
    if (this.quitting || !session) return;
    const refuse = (text: string): void => {
      this.bus.emit({ type: "rewind_picker_closed" });
      this.bus.emit({ type: "system_message", text });
    };
    if (this.rewindBusy()) return refuse(rewindRefusalText("turn_in_progress"));
    let preview: Awaited<ReturnType<typeof previewSessionRewind>>;
    try {
      preview = await previewSessionRewind(sessionRewindDeps(this.runtime), session, turnIndex, expectText);
    } catch {
      return refuse(REWIND_CHECK_FAILED_TEXT);
    }
    if (this.session?.id !== session.id) return;
    if (!preview.ok) return refuse(rewindRefusalText(preview.code));
    this.bus.emit({ type: "rewind_choice_ready", turnIndex, facts: rewindChoiceFacts(preview.value) });
  }

  /**
   * Take the chat back to just before the question at `turnIndex`
   * (ATO-1057, ATO-2467), with what the person chose: `all` puts the
   * files the agent changed back first, then cuts the chat;
   * `conversation` cuts the chat only; `files` puts the files back and
   * leaves the chat as it is. A cut removes that question and everything
   * after it from the session this orchestrator holds and the store,
   * rebuilds the transcript and puts the question back in the composer.
   * The shared rewind is `runtime/session-rewind-service.ts`, the one
   * the HTTP routes use.
   */
  async rewindTo(turnIndex: number, expectText: string, scope: RewindScope): Promise<void> {
    const session = this.session;
    if (this.quitting || !session) return;
    if (this.rewindBusy()) {
      this.bus.emit({ type: "system_message", text: rewindRefusalText("turn_in_progress") });
      return;
    }
    this.rewindApplying = true;
    let done: Awaited<ReturnType<typeof applySessionRewind>>;
    try {
      done = await applySessionRewind(sessionRewindDeps(this.runtime), session, turnIndex, scope, expectText);
    } catch {
      this.bus.emit({ type: "system_message", text: REWIND_FAILED_TEXT });
      return;
    } finally {
      this.rewindApplying = false;
    }
    if (!done.ok) {
      this.bus.emit({ type: "system_message", text: rewindRefusalText(done.code) });
      return;
    }
    // Switched to another chat meanwhile: the rewind landed in the store.
    if (this.session?.id !== session.id) return;
    const cut = done.value.state;
    if (cut !== null) {
      this.session = cut;
      // Same re-emit a re-attach uses: the reducer rebuilds the transcript
      // from the turns that are left.
      this.bus.emit({
        type: "session_switched",
        sessionId: cut.id,
        workingDir: cut.workingDir,
        messages: turnsToMessages(cut.turns),
        ...(cut.plan ? { plan: cut.plan } : {}),
        ...(cut.sessionUsage ? { sessionUsage: cut.sessionUsage } : {}),
      });
      this.bus.emit({ type: "input_changed", value: done.value.text });
    }
    this.bus.emit({ type: "system_message", text: rewindDoneText(scope, done.value) });
    if (cut !== null) this.refreshRecentSessions();
  }

  /**
   * ATO-3924: every question of the open chat that has another version,
   * for the "‹ 2/3 ›" switchers (`listMessageVersions`, the list the
   * desktop reads from `GET /api/sessions/{id}/message-versions`).
   */
  messageVersions(): readonly QuestionVersions[] {
    const session = this.versionsSession();
    return session ? listMessageVersions(session) : [];
  }

  /**
   * The open chat as the switchers see it: the TUI goes idle on
   * `turn_finished`, before `runTurn` returns and `this.session` takes the
   * result, so the store's later copy is read too (`pickNewerSession`).
   */
  private versionsSession(): SessionState | null {
    const session = this.session;
    if (!session) return null;
    return pickNewerSession(session, this.runtime.sessionStore.load(session.id));
  }

  /**
   * ATO-3924: a click on a switcher arrow. Puts the chosen version in the
   * chat (`applyVersionSwitch`, the switch the desktop's route runs) and
   * draws the chat again from the session, as a rewind does. A refusal
   * says why; when the chat changed under the switcher it is drawn again.
   */
  switchMessageVersion(request: SwitchVersionRequest): void {
    const session = this.versionsSession();
    if (this.quitting || !session) return;
    const out = applyVersionSwitch(session, request, {
      store: this.runtime.sessionStore,
      busy: this.rewindBusy(),
      cancelCompaction: (id) => this.runtime.cancelSessionCompaction?.(id),
    });
    const next = out.ok ? out.state : out.stale ? this.runtime.sessionStore.load(session.id) : null;
    if (!out.ok) this.bus.emit({ type: "system_message", text: out.text });
    if (next === null || this.session?.id !== session.id) return;
    this.session = next;
    this.bus.emit({
      type: "session_switched",
      sessionId: next.id,
      workingDir: next.workingDir,
      messages: turnsToMessages(next.turns),
      ...(next.plan ? { plan: next.plan } : {}),
      ...(next.sessionUsage ? { sessionUsage: next.sessionUsage } : {}),
    });
    if (out.ok) this.refreshRecentSessions();
  }

  /** Anything that could still write this chat's session or its tail. */
  private rewindBusy(): boolean {
    const session = this.session;
    if (!session) return false;
    return (
      this.currentController !== null ||
      this.queue.length > 0 ||
      this.composerRoutePending ||
      this.pendingCompactions.has(session.id) ||
      this.waitingModelMessages.has(session.id) ||
      this.rewindApplying ||
      this.runtime.turnController.isBusy(session.id)
    );
  }

  /** ATO-2467: a `/rewind` is putting files back or cutting the chat. */
  private rewindApplying = false;

  /**
   * Re-publish the pending-message queue to the TUI. The orchestrator is
   * the source of truth — the reducer mirrors this list rather than
   * tracking pushes and drains on its own, so an optimistic UI insert can
   * never drift from what will actually run.
   *
   * The whole-array copy is deliberate and now bounded: the action must
   * not hand subscribers a live reference to `this.queue`, and
   * `MAX_QUEUED_MESSAGES` caps the copy at 20 elements per emit. Trading
   * it for a push/shift/clear delta would put queue arithmetic back in
   * the reducer — the exact drift this design removed.
   */
  private emitQueue(): void {
    this.bus.emit({ type: "queue_changed", queued: [...this.queue] });
  }

  /**
   * Operator-facing notice about the queue: an event-feed line plus the
   * same sentence as a warn message in the transcript, because the feed
   * is not on screen in chat mode and these two events (an abort binning
   * parked work, a refused submission) are things the operator typed and
   * must not lose silently.
   */
  private notify(notice: string | TranscriptNotice): void {
    const { text, switchToSessionId }: TranscriptNotice =
      typeof notice === "string" ? { text: notice } : notice;
    this.bus.emit({ type: "runtime_info", line: text });
    this.bus.emit({
      type: "system_message",
      text,
      variant: "warn",
      ...(switchToSessionId ? { switchToSessionId } : {}),
    });
  }

  /**
   * Issue #121: a long session was killed by the V8 heap ceiling with no
   * warning, losing ~40 minutes of work. V8 cannot raise its own ceiling
   * after startup, so the best available remedy is to say so while there
   * is still headroom to save work and restart with a bigger heap.
   * Checked at turn boundaries — the crash grew across turns, including
   * long idle gaps between them.
   */
  private readonly heapGuard = createHeapGuard();

  private announceHeapPressure(): void {
    const status = this.heapGuard.check();
    if (status?.message) this.notify(status.message);
  }

  /** A failed load keeps the remaining backlog until a successful model start. */
  private async resumeModelQueue(): Promise<void> {
    if (!this.queue.length || this.currentController || this.quitting) return;
    const sessionId = this.session?.id;
    try { await this.localModels.waitForSwitch(new AbortController().signal); } catch { return; }
    if (this.quitting || this.currentController || this.session?.id !== sessionId) return;
    const next = this.queue.shift();
    this.emitQueue();
    if (next !== undefined) void this.runOneTurn(next, true);
  }

  private readonly waitingModelMessages = new Map<string, string>();

  private async runOneTurn(text: string, fromQueue = false): Promise<void> {
    // A queued message drained mid route change (a model start resumes the
    // queue) goes back to the head of the queue; the editor may hold a draft.
    if (fromQueue && this.composerRoutePending) {
      this.queue.unshift(text);
      this.emitQueue();
      return;
    }
    if (this.holdComposerSubmission(text)) return;
    if (!this.session) return;
    if (this.starter?.holdMessage(text, fromQueue, (t, front) => { if (front) this.queue.unshift(t); else this.queue.push(t); this.emitQueue(); }, this.queue.length)) return;
    // ATO-1125: a version the release lists as broken starts no new
    // chat. Only a session with no turns yet is gated; a queued message
    // belongs to a chat that already runs, and runOneTurn is never
    // reached while a turn is in flight here (sendMessage queues).
    if (!fromQueue && blocksNewChat(this.requiredUpdate, this.session.turns.length)) {
      this.bus.emit({ type: "turn_gate_blocked", text: REQUIRED_UPDATE_REFUSAL });
      this.bus.emit({ type: "input_changed", value: text });
      return;
    }
    this.announceHeapPressure();
    // Pre-turn gate: a managed local model that is not on disk cannot
    // serve this turn, so fail fast with the real fix instead of
    // burning the transport retry budget against a daemon that cannot
    // exist. Judged at turn START (not enqueue) so a message parked
    // behind a running pull is re-checked when it actually runs. With a
    // fallback chain of >1 link the turn still runs — failing over is
    // exactly what the chain is for — and the gate only leaves a notice.
    const gateFacts = (this.options.readGateFacts ?? readLocalTurnGateFacts)();
    const waitingForModel = this.localModels.isSwitching;
    const gate = waitingForModel
      ? { kind: "run" as const }
      : evaluateLocalTurnGate(gateFacts, this.chatPull.current);
    if (gate.kind === "block") {
      if (fromQueue) {
        // A drained queue message has no editor to go back to (the
        // operator may be mid-draft), so it is dropped — announced with
        // a preview, like the abort path, never silently.
        if (this.session) this.releaseDroppedResumes(this.session.id, [text]);
        this.bus.emit({
          type: "turn_gate_blocked",
          text: `${gate.text}\n  dropped: ${droppedPreview(text)}`,
        });
        return;
      }
      this.bus.emit({
        type: "turn_gate_blocked",
        text: `${gate.text} (message returned to the editor)`,
      });
      // Same rescue as the queue-full refusal: the optimistic submit
      // already cleared the editor, so hand the text back.
      this.bus.emit({ type: "input_changed", value: text });
      return;
    }
    if (gate.kind === "notice") this.notify(gate.text);
    // "Run it" on an approved plan: its steps become the live checklist
    // before the turn starts (ATO-486). A model that calls `plan.update`
    // replaces it; one that never does still leaves the operator a
    // checklist of exactly the steps it proposed.
    this.seedPlanForExecution(text);
    // The operator can switch threads while this runs; every
    // this-session decision below re-checks against the id the turn
    // started on rather than trusting the live pointer.
    const turnSession = this.session;
    const turnSessionId = turnSession.id;
    this.noteFirstPrompt(text);
    const controller = new AbortController();
    this.currentController = controller;
    // Start the replay log for this turn now, before any event lands:
    // a switch-back rebuilds the transcript from the STORE, which will
    // not carry this turn until it finishes, so the events are the only
    // way to repaint it (see `TurnEventBuffer`).
    this.turnEvents.begin(turnSessionId);
    // A new turn is in flight: whatever is still queued was aimed at an
    // earlier one and is ordinary backlog now.
    this.steeredAhead = 0;
    // Stopped rather than finished: no reply to point a background
    // notice at. Read from how the turn ended, not from the signal — a
    // reply that beat the abort to the finish is still a reply.
    let stopped = false;
    let dispatched = false;
    // ATO-4569 / ATO-4570: the model's own reply, not a ceiling's summary.
    let modelReplied = false;
    // ATO-1001: ask a local model how far it has read the prompt, so the
    // indicator can say "reading prompt · 40%" instead of a bare
    // "thinking" during a long prefill. Released when the turn ends.
    const releasePromptProgress = claimTurnProgress(turnSessionId);
    try {
      if (waitingForModel || (fromQueue && gateFacts.activeProviderIsLocal && gateFacts.managedMode)) {
        this.waitingModelMessages.set(turnSessionId, text);
        this.bus.emit({ type: "message_waiting_for_model", sessionId: turnSessionId, text });
        if (waitingForModel) this.notify("The model is switching, so the reply may take longer.");
        await this.localModels.waitForSwitch(controller.signal);
        const readyGate = evaluateLocalTurnGate(
          (this.options.readGateFacts ?? readLocalTurnGateFacts)(), this.chatPull.current,
        );
        if (readyGate.kind === "block") throw new Error(readyGate.text);
        if (readyGate.kind === "notice" && this.session?.id === turnSessionId) this.notify(readyGate.text);
      }
      // ATO-848: a conversation that has filled the local auto window gets
      // a bigger one before this turn is sent (one step per turn) — never
      // while another turn (a background thread, the scheduler, HTTP,
      // Telegram) is using the server the restart would take down.
      const othersBusy = this.detachedTurns.size > 0 ||
        (this.runtime.turnController?.busySessionIds?.() ?? []).some(id => id !== turnSessionId);
      // Awaited only when the conversation has a prompt to measure: the
      // first turn of a thread is dispatched at once, as before.
      const promptTokens = turnSession.contextUsage?.tokens;
      if (typeof promptTokens === "number" && promptTokens > 0 &&
        gateFacts.activeProviderIsLocal && gateFacts.managedMode && !othersBusy) {
        await this.localModels.growContextForPrompt?.(promptTokens);
      }
      controller.signal.throwIfAborted();
      this.waitingModelMessages.delete(turnSessionId);
      dispatched = true;
      // An active goal (ATO-451) turns this message into goal rounds.
      const goal = activeGoalSpec(turnSession);
      const result = await this.runtime.runTurn(turnSession, text, {
        ...(goal === undefined
          ? {}
          : {
              goal,
              onGoalProgress: createGoalProgressReporter(
                (line) => { if (this.session?.id === turnSessionId) this.bus.emit({ type: "system_message", text: line }); },
                (state) => { if (this.session?.id === turnSessionId) this.showGoal(state); },
              ),
            }),
        // Only an operator-given ceiling. Absent, the runtime takes the
        // leg length and the task ceiling from config.
        ...(this.options.maxSteps === undefined
          ? {}
          : { maxSteps: this.options.maxSteps }),
        // ATO-490: the `/think` level; `auto` sends none.
        ...(this.reasoningOverride === undefined
          ? {}
          : { reasoningOverride: this.reasoningOverride }),
        // ATO-2285: an own command's `model:` runs this one turn on it,
        // taken here so the same text typed later is not pinned.
        ...(takeCommandTurnModel(text) ?? {}),
        signal: controller.signal,
        origin: "tui",
        // The operator is at the chat: a model that runs out of memory
        // is restarted only after they answer (ATO-334).
        interactive: true,
      });
      const attached = this.session?.id === turnSessionId;
      // A detached turn's result must not clobber the thread the
      // operator switched to — its state is already saved to its own
      // session by `executeTurn`.
      if (attached) this.session = result.session;
      if (attached && goal !== undefined) this.showGoal(readGoalState(result.session.metadata));
      // A cancelled turn means the operator stopped the agent — Esc,
      // Ctrl+C or /abort. Re-queueing its undelivered steers here would
      // make the post-abort drain START a turn out of them: the exact
      // "Esc launches the next parked message" trap the abort path
      // exists to close. Announce the drop instead, like the queue drop.
      if (result.reason === "cancelled") {
        stopped = true;
        const dropped = result.undelivered ?? [];
        if (dropped.length > 0) {
          this.notify(
            [
              `aborted: dropped ${dropped.length} undelivered steer${dropped.length === 1 ? "" : "s"}`,
              ...dropped.map(
                (text, i) => `  ${i + 1}. ${droppedPreview(text)}`,
              ),
            ].join("\n"),
          );
        }
      } else if (attached) {
        this.rerouteUndelivered(result.undelivered);
      } else if (
        result.undelivered !== undefined &&
        result.undelivered.length > 0
      ) {
        // Detached: the visible queue feeds another thread now, so
        // re-queueing would aim old-thread corrections at the new one.
        // Announced with previews — never silent.
        this.notify(
          formatDroppedSteersNotice(turnSessionId, result.undelivered),
        );
      }
      modelReplied = result.reason === "reply" && result.stopCause === undefined;
      if (isFailedSessionStatus(result.session.status)) this.exitCode = 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      stopped = controller.signal.aborted;
      if (!dispatched && this.session?.id === turnSessionId) {
        this.bus.emit({ type: "turn_gate_blocked", text: stopped ? "Message cancelled." : msg });
      }
      if (stopped && !dispatched) return;
      if (this.session?.id === turnSessionId) {
        this.bus.emit({ type: "runtime_info", line: `turn error: ${msg}` });
        this.bus.emit({
          type: "system_message",
          text: formatAgentErrorForChat("runtime", msg),
          variant: "warn",
        });
      } else if (!stopped) {
        // The failure belongs to a thread that is off screen; a bare
        // "turn error" would read as the visible thread's. Name it. A
        // turn the operator stopped before leaving is not a failure.
        this.notify({
          text: formatBackgroundTurnFailed(turnSessionId, msg),
          switchToSessionId: turnSessionId,
        });
      }
      this.exitCode = 1;
      if (!dispatched) {
        if (this.session?.id === turnSessionId && this.queue.length) {
          this.notify("The remaining messages are still queued. Choose a ready model to continue.");
        }
        return;
      }
    } finally {
      releasePromptProgress();
      this.waitingModelMessages.delete(turnSessionId);
      if (this.currentController === controller) this.currentController = null;
      // The turn saved its session, which answers for the transcript
      // now — the replay log has nothing left to add.
      this.turnEvents.end(turnSessionId);
      if (this.detachedTurns.release(turnSessionId, controller)) {
        // End of the backgrounded turn ends its session grants — the
        // deferred half of the switch-time clear (see
        // `leaveCurrentSession`).
        this.runtime.approvals.clearSessionGrants(turnSessionId);
      }
      // The turn wrote the session back, so the stored row can now
      // answer for itself and the stand-in retires.
      this.refreshRecentSessions();
    }
    if (this.session?.id !== turnSessionId) {
      // Finished in the background: the reply is saved in its own
      // session (the rail just refreshed). The visible thread's queue
      // is not this turn's to drain. A turn stopped before the switch
      // (or by quit) has no reply to go and read.
      if (stopped) return;
      this.notify({
        text: formatBackgroundTurnFinished(turnSessionId),
        switchToSessionId: turnSessionId,
      });
      return;
    }
    if (this.reattachedMidTurn) {
      // The switch-back replay lost the head of this turn to the ring
      // cap, so the on-screen transcript has a hole where its start
      // should be. The turn just saved authoritative state — re-emit it
      // the way a switch does. (A whole replay skips this: the re-emit
      // also resets the feed, the run status and the rail cursor, which
      // read as the screen jumping under the operator for nothing.)
      this.reattachedMidTurn = false;
      this.bus.emit({
        type: "session_switched",
        sessionId: turnSessionId,
        workingDir: this.session.workingDir,
        messages: turnsToMessages(this.session.turns),
        ...(this.session.contextUsage
          ? { contextUsage: this.session.contextUsage }
          : {}),
        ...(this.session.plan ? { plan: this.session.plan } : {}),
        ...(this.session.sessionUsage
          ? { sessionUsage: this.session.sessionUsage }
          : {}),
      });
    }
    // `?.`: tests build the orchestrator from its prototype, without this field.
    if (modelReplied) this.postReplyOffers?.afterTurn(this.session, this.queue.length > 0);
    const next = this.queue.shift();
    // Unconditional: the idle boundary re-syncs the strip even when
    // nothing drained, so an optimistic UI insert can never outlive the
    // turn it was parked behind.
    this.emitQueue();
    if (next !== undefined && !this.quitting) {
      void this.runOneTurn(next, true);
    }
  }

  /**
   * Dump a zipped snapshot of the TUI state plus NDJSON traces for the
   * most recent sessions into `~/Documents/atomic-agent-debug/`. The
   * heavy work (readFile + zip compression) is off-thread via
   * `Promise`, but we stash the snapshot synchronously so the archive
   * reflects the exact UI state at the moment `/dump` was submitted.
   */
  exportDebugBundle(state: TuiState): void {
    const traceDir = this.runtime.config.tracing.trace.dir;
    const traceEnabled = this.runtime.config.tracing.trace.enabled === true;
    const outDir = join(homedir(), "Documents", DEBUG_BUNDLE_DIR_NAME);
    const sessionIds = this.collectDebugSessionIds();
    this.bus.emit({
      type: "runtime_info",
      line: `debug bundle: collecting ${sessionIds.length} trace${
        sessionIds.length === 1 ? "" : "s"
      } into ${outDir}`,
    });
    void (async () => {
      try {
        const result = await captureAndWriteDebugBundle({
          state,
          traceDir,
          traceEnabled,
          sessionIds,
          outDir,
        });
        this.bus.emit({
          type: "runtime_info",
          line: `debug bundle written: ${result.path} (${formatBytes(result.bytes)}, ${result.includedTraces} trace${
            result.includedTraces === 1 ? "" : "s"
          }, ${result.skippedTraces} skipped)`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.bus.emit({
          type: "runtime_info",
          line: `debug bundle failed: ${msg}`,
        });
      }
    })();
  }

  private collectDebugSessionIds(): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    if (this.session?.id) {
      ids.push(this.session.id);
      seen.add(this.session.id);
    }
    try {
      for (const s of this.runtime.sessionStore.listRecent(
        DEBUG_BUNDLE_TRACE_LIMIT,
      )) {
        if (seen.has(s.id)) continue;
        ids.push(s.id);
        seen.add(s.id);
      }
    } catch {
      // session store read failure is non-fatal — we still export the
      // snapshot plus whatever traces we already collected.
    }
    return ids.slice(0, DEBUG_BUNDLE_TRACE_LIMIT);
  }

  /**
   * `/enhance <draft>`: one refinement pass through the runtime's
   * sub-call, its result handed back to the composer for review. Never
   * sends anything. The slash handler already put the draft back in the
   * buffer, so on any failure the person simply keeps what they wrote,
   * and the rewrite only lands if they have not edited it meanwhile
   * (`composer_draft_replaced`).
   */
  async enhancePrompt(draft: string): Promise<void> {
    if (!this.runtime.enhancePrompt) {
      this.bus.emit({ type: "composer_notice", text: "Prompt enhancement is not available here." });
      return;
    }
    if (this.promptEnhance) {
      this.bus.emit({ type: "composer_notice", text: "Already enhancing a prompt; wait for it to finish." });
      return;
    }
    const controller = new AbortController();
    this.promptEnhance = controller;
    this.bus.emit({ type: "composer_notice", text: "Enhancing your prompt…" });
    try {
      const sessionId = this.session?.id;
      const result = await this.runtime.enhancePrompt(draft, {
        ...(sessionId ? { sessionId } : {}),
        signal: controller.signal,
      });
      // Cancelled by the person (send, Esc, switch): say nothing.
      if (controller.signal.aborted) return;
      if (result.ok) {
        this.bus.emit({ type: "composer_draft_replaced", expected: draft, value: result.text });
      } else {
        this.bus.emit({ type: "composer_notice", text: `Could not enhance the prompt (${result.reason}). Your text is unchanged.` });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const reason = error instanceof Error ? error.message : String(error);
      this.bus.emit({ type: "composer_notice", text: `Could not enhance the prompt (${reason}). Your text is unchanged.` });
    } finally {
      if (this.promptEnhance === controller) this.promptEnhance = null;
    }
  }

  /**
   * `/btw <question>` (ATO-1152): one answer from the runtime's side
   * call, shown as a chat notice. Nothing is written to the session, so
   * the question and the answer are gone after a restart and the model
   * never sees them in later turns.
   */
  async askSideQuestion(question: string): Promise<void> {
    if (!this.runtime.askSideQuestion) {
      this.bus.emit({ type: "system_message", text: "Side questions are not available here.", variant: "warn" });
      return;
    }
    if (this.sideQuestion) {
      this.bus.emit({ type: "system_message", text: "Already answering a side question; wait for it to finish.", variant: "warn" });
      return;
    }
    const controller = new AbortController();
    this.sideQuestion = controller;
    this.bus.emit({ type: "system_message", text: `btw: ${question}\n(asking; not saved to this chat)` });
    try {
      const sessionId = this.session?.id;
      const result = await this.runtime.askSideQuestion(question, {
        ...(sessionId ? { sessionId } : {}),
        signal: controller.signal,
      });
      // Cancelled by a switch, new chat or quit: say nothing.
      if (controller.signal.aborted) return;
      if (result.ok) {
        this.bus.emit({ type: "system_message", text: `btw › ${result.text}` });
      } else {
        this.bus.emit({ type: "system_message", text: `Could not answer the side question (${result.reason}).`, variant: "warn" });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const reason = error instanceof Error ? error.message : String(error);
      this.bus.emit({ type: "system_message", text: `Could not answer the side question (${reason}).`, variant: "warn" });
    } finally {
      if (this.sideQuestion === controller) this.sideQuestion = null;
    }
  }

  /** Stop a running `/btw` quietly. */
  cancelSideQuestion(): void {
    this.sideQuestion?.abort();
    this.sideQuestion = null;
  }

  /** Stop a running `/enhance` quietly; idle Esc and every exit path call it. */
  cancelPromptEnhance(): void {
    this.promptEnhance?.abort();
    this.promptEnhance = null;
  }

  async compactContext(verb: "run" | "show", instructions?: string): Promise<void> {
    const id = this.session?.id;
    if (!id) { this.notify("No conversation to compact yet."); return; }
    if (verb === "show") {
      try { this.notify(this.runtime.getSessionCompaction(id)?.summary ?? "No saved context summary yet."); }
      catch (error) { this.notify(`Cannot read context summary: ${error instanceof Error ? error.message : String(error)}`); }
      return;
    }
    if (this.pendingCompactions.has(id)) {
      this.notify("Context compaction is already pending or running.");
      return;
    }
    this.pendingCompactions.add(id);
    this.bus.emit({ type: "compaction_requested", sessionId: id });
    let busy = false;
    try {
      const result = await this.runtime.compactSession(id, instructions ? { instructions } : {});
      busy = result.status === "busy";
      // The loop owns its live state. Never install a saved snapshot here.
      if (this.session?.id === id && result.status !== "compacted" && result.status !== "failed" && result.status !== "cancelled") {
        this.notify(result.status === "busy" ? "Context compaction is already pending or running." : result.message ?? "No useful context reduction available.");
      }
    } catch (error) {
      if (this.session?.id === id) this.notify(`Context compaction failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.pendingCompactions.delete(id);
      this.bus.emit({ type: "compaction_request_settled", sessionId: id, busy });
    }
  }

  /**
   * Esc / Ctrl+C / `/abort` — stop the agent, not merely this turn.
   *
   * Discarding the queue is the whole point. `runOneTurn` catches the
   * abort rejection and falls straight through to `this.queue.shift()`,
   * so an intact backlog turned Esc into "start the next parked
   * message"; stopping a wrong run cost one Esc per parked message.
   * Clear first, then abort — the same order `quit()` uses below.
   *
   * The drop is announced: the operator typed those messages, so binning
   * N of them silently is worse than one line in the transcript.
   */
  abortCurrentTurn(): void {
    this.cancelPromptEnhance();
    if (this.session) this.runtime.cancelSessionCompaction?.(this.session.id);
    const dropped = [...this.queue];
    if (dropped.length > 0) {
      this.queue.length = 0;
      this.droppedWhileFull = 0;
      this.emitQueue();
      if (this.session) this.releaseDroppedResumes(this.session.id, dropped);
      // The operator typed those messages; a bare count would bin their
      // words with no way back. The transcript line carries a preview of
      // each so anything worth keeping can be copied out.
      this.notify(
        [
          `aborted: dropped ${dropped.length} parked message${dropped.length === 1 ? "" : "s"}`,
          ...dropped.map((text, i) => `  ${i + 1}. ${droppedPreview(text)}`),
        ].join("\n"),
      );
    }
    this.currentController?.abort(new TurnCancelledError("user"));
  }

  /** `/goal …` (ATO-451); the decisions live in `goal/goal-commands.ts`. */
  goalCommand(command: GoalCommand): void {
    if (this.quitting) return;
    const session = this.ensureSession();
    runGoalCommand(command, {
      session,
      turnRunning: this.currentController !== null,
      ...(this.runtime.controlGoal
        ? { controlGoal: (id: string, verb: "pause" | "clear") => this.runtime.controlGoal?.(id, verb) ?? false }
        : {}),
      save: (next) => {
        this.session = next;
        this.runtime.sessionStore.save(next);
      },
      send: (text) => this.sendMessage(text),
      say: (text) => this.bus.emit({ type: "system_message", text }),
      show: (goal) => this.showGoal(goal),
      defaultMaxTokens: getConfig().agent.goal?.maxTokens ?? 0,
      now: () => Date.now(),
    });
  }

  private showGoal(goal: GoalState | null): void {
    this.bus.emit({ type: "goal_changed", goal });
  }

  /** `by` (ATO-4565): `message_sent`'s `cancel_by` for a turn this stops. */
  quit(by: TurnCancelBy = "app"): void {
    if (this.quitting) return;
    this.quitting = true;
    this.cancelPromptEnhance();
    this.cancelSideQuestion();
    this.clearQueue();
    this.currentController?.abort(new TurnCancelledError(by));
    this.detachedTurns.abortAll();
  }

  async shutdown(): Promise<void> {
    // ATO-586: an open incognito chat is closed with the app; a delete
    // that misses (its turn still unwinding) is swept at the next start.
    if (this.session && isIncognitoSession(this.session)) {
      this.runtime.discardIncognitoSession?.(this.session.id);
    }
    this.abortCurrentTurn();
    this.detachedTurns.abortAll();
    this.stopTakingMonitorWakes?.();
    this.tasks.shutdown();
    this.skills.shutdown();
    this.memory.shutdown();
    this.mcp.shutdown();
    this.import.shutdown();
    this.swarm.dispose();
    this.stopWatchingRoute?.();
    await this.localModels.shutdown();
    this.llmHealth.stop();
    this.telegram.shutdown();
    await this.runtime.shutdown();
  }
}

/**
 * Is this the store answering "I am gone", rather than failing at its
 * job? better-sqlite3 has no error code for it: a statement run after
 * `db.close()` raises a plain `TypeError` whose message is the only
 * evidence (`better-sqlite3/src/util/macros.cpp:59`). Matching the
 * message is therefore the whole test, and it has to be this exact
 * message: two lines below the closed-handle throw the same file raises
 * `TypeError: This database connection is busy executing a query`
 * (`macros.cpp:62`), which is a live store refusing a re-entrant read —
 * a real fault the operator must see. Anything broader than an exact
 * wording match would bin that one too.
 */
function isStoreGoneError(err: unknown): boolean {
  return (
    err instanceof TypeError &&
    err.message.includes("database connection is not open")
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/**
 * Has anyone spoken to this session? The rail and the picker list only
 * threads that have a first user turn — that turn is what gives a
 * session its name, and an unnamed row is indistinguishable from every
 * other unnamed row.
 */
function hasFirstPrompt(state: SessionState): boolean {
  return state.turns.some((turn) => turn.kind === "user");
}

/**
 * The `SessionSummary` shape `listSummaryPage()` projects, built from a
 * loaded session — for the rows the loaded pages did not carry.
 */
function summariseSessionState(state: SessionState): SessionSummary {
  const firstUser = state.turns.find((t) => t.kind === "user");
  return {
    title: readSessionTitle(state.metadata),
    id: state.id,
    workingDir: state.workingDir,
    status: state.status,
    createdAt: new Date(state.createdAt).getTime(),
    updatedAt: new Date(state.updatedAt).getTime(),
    turnCount: state.turnCount,
    stepCount: state.stepCount,
    firstPrompt: firstUser && firstUser.kind === "user" ? firstUser.text : null,
    importedFrom:
      typeof state.metadata?.importedFrom === "string"
        ? state.metadata.importedFrom
        : null,
    archived: readSessionArchived(state.metadata),
  };
}

function toPickerEntry(row: SessionSummary): SessionPickerEntry {
  // The generated name when there is one, the raw prompt otherwise.
  // Both lists read this field, so naming a session renames it
  // everywhere at once — and a session named before this feature, or
  // one whose naming call failed, is unchanged.
  const preview = row.title ?? row.firstPrompt ?? "";
  return {
    sessionId: row.id,
    workingDir: row.workingDir,
    turnCount: row.turnCount,
    stepCount: row.stepCount,
    updatedAt: row.updatedAt,
    preview: preview.length > 0 ? preview : "(empty)",
    pinned: false,
  };
}

/** The chat line for a `/rewind` that did not happen (ATO-1057). */
export function rewindRefusalText(code: RewindRefusal): string {
  switch (code) {
    case "turn_in_progress":
      return "Can't rewind while the agent is working or messages are waiting. Stop it or let it finish, then try /rewind again.";
    case "nothing_to_rewind":
      return "Nothing to rewind: this chat has no earlier messages of yours.";
    case "point_compacted":
      return "Can't rewind to that message: it is inside the part of the chat that was already compacted into a summary.";
    case "point_mismatch":
      return "The chat changed since the list was opened. Run /rewind again.";
  }
}
