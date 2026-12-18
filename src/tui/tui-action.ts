import type { PlanSnapshot } from "../agent/plan/plan-snapshot.js";
import type { ProjectTrustPrompt } from "./project-trust/project-trust-state.js";
import type { AppendLocalPrompt } from "./append-local-question/append-local-question-state.js";
import type { PostReplyOfferPrompt } from "./post-reply-offer/post-reply-offer-state.js";
import type { CodingMode } from "./coding-mode/coding-mode.js";
import type { ReasoningLevel } from "../llm/reasoning-levels.js";
import type { AgentLoopEvent } from "../agent/agent-contract.js";
import type { ApprovalRequest } from "../approval/approval-gate.js";
import type { MetricSample } from "../tracing/metrics-collector.js";
import type { LogRecord } from "../tracing/structured-logger.js";
import type { ComposerSwitchAction } from "./composer-switch/composer-switch-actions.js";
import type { ContextMenuState } from "./context-menu/context-menu-state.js";
import type { LocalModelsAction } from "./local-models/local-models-actions.js";
import type { TasksAction } from "./tasks/tasks-actions.js";
import type { SessionRailAction } from "./session-rail/session-rail-actions.js";
import type { SkillsAction } from "./skills/skills-actions.js";
import type { MemoryAction } from "./memory/memory-actions.js";
import type { McpAction } from "./mcp/mcp-actions.js";
import type { ImportAction } from "./import/import-actions.js";
import type { TelegramAction } from "./telegram/telegram-actions.js";
import type { PrivacyAction } from "./privacy/privacy-actions.js";
import type { IntegrationsAction } from "./integrations/integrations-actions.js";
import type { SwarmAction } from "./swarm/swarm-actions.js";
import type { PluginsAction } from "./plugins/plugins-actions.js";
import type { IssueReportAction } from "./issue-report/issue-report-state.js";
import type { GoalState } from "../agent/goal/goal-types.js";
import type { ProvidersAction } from "./providers/providers-actions.js";
import type { LlmPanelAction } from "./llm-panel/llm-panel-actions.js";
import type { OnboardingAction } from "./onboarding/onboarding-actions.js";
import type { UninstallAction } from "./uninstall/uninstall-actions.js";
import type { FallbackPanelAction } from "./llm-panel/fallback/fallback-panel-actions.js";
import type { StarterSuggestionsAction } from "./starter-suggestions/starter-suggestions-actions.js";
import type { WhileBusySubmitMode } from "../config/index.js";
import type {
  ChatMessage,
  RewindChoiceFacts,
  SessionPickerEntry,
  TuiTab,
  TuiUiMode,
} from "./tui-state.js";
import type { ContextUsageState } from "../session/context-usage.js";
import type { SessionUsageState } from "../session/usage-meter.js";
import type { RewindPoint } from "../session/session-rewind.js";
import type { ModelRingState } from "./model-ring/model-ring.js";
import type { ModelUpgradePrompt } from "./local-models/model-upgrade-prompt.js";

/**
 * Every action the reducer knows how to fold into `TuiState`. All side
 * effects (abort controller, approval gate, process exit) stay outside —
 * the reducer is pure so it is unit-testable and deterministic under
 * replay. New UX actions (ui mode toggle, slash palette, tool expand,
 * input history) are listed alongside the legacy agent-event actions.
 */
export type TuiAction =
  | { type: "runtime_info"; line: string }
  | { type: "compaction_requested"; sessionId: string }
  | { type: "compaction_request_settled"; sessionId: string; busy: boolean }
  /** Append a local system message directly into the chat transcript. */
  | {
      type: "system_message";
      text: string;
      variant?: "normal" | "warn";
      /** See {@link ChatMessage.switchToSessionId}. */
      switchToSessionId?: string;
      /** See {@link ChatMessage.action}. */
      action?: "add-cloud-provider";
    }
  | {
      type: "agent_event";
      event: AgentLoopEvent;
      /**
       * Session the event's turn runs on (absent when the runtime
       * emitted it outside a turn frame). Events from a session other
       * than the visible one are dropped by the reducer — they belong
       * to a background turn's transcript, not the one on screen.
       */
      sessionId?: string;
    }
  | { type: "approval_requested"; request: ApprovalRequest }
  /** The `x` on a rail session row: ask before removing the thread. */
  | { type: "session_delete_requested"; sessionId: string; preview: string }
  | { type: "session_delete_cursor_set"; cursor: "yes" | "cancel" }
  | { type: "session_delete_closed" }
  | { type: "approval_resolved"; approvalId: string; approved: boolean }
  /** `[e]` on an approval prompt: open the target field seeded with `path`. */
  | { type: "approval_path_edit_opened"; path: string }
  | { type: "approval_path_edit_changed"; value: string }
  /** Esc in the target field, or the decision that closed the prompt. */
  | { type: "approval_path_edit_closed" }
  /**
   * `ctrl+z` (or the button) on a prompt whose preview is cut: show the
   * next page of the full command, back to the excerpt after the last.
   */
  | { type: "approval_preview_paged" }
  /**
   * First press of the "allow always" chord: the button now asks for a
   * second press before the rule is saved (ATO-2759).
   */
  | { type: "approval_always_armed"; approvalId: string }
  /** The composer gained or lost a text selection (drives Ctrl+C's meaning). */
  | { type: "composer_selection_changed"; hasSelection: boolean }
  /** Right-click on a text surface: open the cut/copy/paste menu there. */
  | { type: "context_menu_opened"; menu: ContextMenuState }
  | { type: "context_menu_closed" }
  /** Transient line in the composer meta row; `null` clears it. */
  | { type: "composer_notice"; text: string | null }
  /** Tab on an empty composer took the next-step suggestion (ATO-1095). */
  | { type: "next_step_suggestion_accepted" }
  | { type: "metric"; sample: MetricSample }
  | { type: "log"; record: LogRecord }
  /**
   * `count` is the catalog the prompt got; `dropped` is how many
   * installed skills `skills.catalogTokenBudget` left out of it. Both
   * travel together because an install can push the catalog over the
   * budget — a `count` that stops rising with no `dropped` beside it is
   * the operator-facing half of issue #466.
   */
  | { type: "skill_count_changed"; count: number; dropped: number }
  /**
   * Mirror the live approval-gate state into `state.session` so the
   * diagnostics line ("approval on/off") tracks the live gate level.
   */
  | { type: "approval_level_changed"; approvalLevel: number }
  | { type: "session_created"; sessionId: string }
  | { type: "tab_changed"; tab: TuiTab }
  | { type: "ui_mode_toggled" }
  | { type: "ui_mode_set"; mode: TuiUiMode }
  /**
   * Record the active theme name so the app re-renders after a runtime
   * `/theme <name>` switch. The actual palette swap (`setActiveTheme`) is a
   * side effect performed by the submit handler before this action lands;
   * the reducer only stores the name to trigger the re-render.
   */
  | { type: "theme_set"; name: string }
  | { type: "abort_requested" }
  /** Esc on a running turn: wait for the `1` that confirms. */
  | { type: "abort_armed" }
  /** Any other key, or the turn ending: forget the pending Esc. */
  | { type: "abort_disarmed" }
  | { type: "input_changed"; value: string }
  /**
   * `/enhance` came back: put `value` in the composer, but only while it
   * still holds `expected` (the draft that was sent). An edit made while
   * the rewrite ran wins, and the notice says the rewrite was dropped.
   */
  | { type: "composer_draft_replaced"; expected: string; value: string }
  /**
   * Orchestrator acknowledges a chat message submission: we wipe step/feed
   * state for the new turn, keep history and metrics cumulative, and flip
   * to running. The orchestrator is responsible for actually starting the
   * agent turn outside the reducer; the user-bubble is appended by the
   * `user_message` agent event, so the action carries no payload.
   */
  | { type: "message_submitted" }
  | { type: "message_waiting_for_model"; sessionId: string; text: string }
  /**
   * The operator pressed Enter while a turn was still running. Unlike
   * `message_submitted` this must NOT reset the run state — the turn in
   * flight owns `feed` / `reasoning` / `streamingToolCards` and wiping
   * them mid-run would blank the screen the operator is reading. We only
   * clear the editor and record the message as parked; the orchestrator
   * confirms with `queue_changed` once it has actually buffered it.
   */
  | { type: "message_queued"; text: string }
  /** Orchestrator re-published its pending-message queue (push/drain/clear). */
  | { type: "queue_changed"; queued: readonly string[] }
  /**
   * The open chat's goal changed (`/goal`, a goal round, a session
   * switch); `null` when it has none. Drives the goal line (ATO-451).
   */
  | { type: "goal_changed"; goal: GoalState | null }
  /**
   * Flip (or set) what Enter does while a turn is running. `mode`
   * omitted toggles; the persist side-effect lives in the caller, like
   * `theme_set`.
   */
  | { type: "while_busy_mode_changed"; mode?: WhileBusySubmitMode }
  /**
   * Advance the coding-mode ring (shift+tab, or a click on the chip).
   * `mode` sets one directly; without it the ring steps, `back` walking
   * it the other way.
   */
  | { type: "coding_mode_cycled"; mode?: CodingMode; back?: boolean }
  /** Open the mode menu, seeded on the mode currently in force. */
  /** Put the drafted plan away without running it or leaving plan mode. */
  | { type: "plan_handoff_dismissed" }
  /** `/think` (ATO-490): the reasoning level the next turns ask for. */
  | { type: "reasoning_level_set"; level: ReasoningLevel }
  /** ATO-2500: the favorite models as last read (the file, or `--models` for the session). */
  | { type: "model_ring_loaded"; ring: ModelRingState }
  /** `/rewind` (ATO-1057): show the chat's earlier questions, newest first. */
  | { type: "rewind_picker_opened"; points: readonly RewindPoint[] }
  | { type: "rewind_picker_closed" }
  | { type: "rewind_picker_cursor_moved"; delta: 1 | -1 }
  /** Put the rewind picker highlight on an absolute row (mouse click). */
  | { type: "rewind_picker_cursor_set"; row: number }
  /** ATO-2467: a point was picked; ask what to take back while its files are checked. */
  | { type: "rewind_choice_requested"; point: RewindPoint }
  /** ATO-2467: what a rewind to `turnIndex` would touch; shows the choices. */
  | { type: "rewind_choice_ready"; turnIndex: number; facts: RewindChoiceFacts }
  | { type: "coding_mode_menu_opened" }
  | { type: "coding_mode_menu_closed" }
  | { type: "coding_mode_menu_cursor_moved"; delta: number }
  /**
   * The operator submitted a message in `steer` mode. Clears the editor
   * only — the user bubble is appended when the agent loop confirms
   * delivery (`steer_applied`), so a steer that arrives too late and
   * falls back to the queue is not rendered twice.
   */
  | { type: "message_steered"; text: string }
  /**
   * The pre-turn local-model gate refused to start a turn (managed
   * local provider, model not on disk, no fallback link to save it).
   * Carries the full operator-facing explanation. The reducer prints a
   * warn chat message + feed line and — when the submit path already
   * flipped the app to `running` — returns it to `idle`, because no
   * agent events will ever arrive for a turn that never started.
   */
  | { type: "turn_gate_blocked"; text: string }
  /** ATO-2441: a slash command's shell line was not allowed or failed, so its message was not sent. */
  | { type: "command_not_sent"; text: string; resetRun: boolean }
  | { type: "quit_requested" }
  | {
      type: "loaded_skill";
      skill: { name: string; version: string; body: string; loadedAt: number };
    }
  | {
      type: "world_snapshot";
      snapshot: {
        kind: "browser" | "none";
        digest: string;
        text: string;
        capturedAt: number;
      };
    }
  | {
      type: "latest_result";
      result: {
        tool: string;
        status: "ok" | "error";
        summary: string;
        details?: Record<string, unknown>;
      };
    }
  /** Append a delta chunk to the streaming assistant text. */
  | { type: "assistant_delta"; text: string }
  /** Toggle the expanded/collapsed state of a single tool card. */
  | { type: "tool_expand_toggled"; toolCardId: string }
  /** Force-expand or collapse every known tool card at once. */
  | { type: "tool_expand_all_set"; expanded: boolean }
  /** Open / fold one finished turn's summary line (click on it). */
  | { type: "turn_expand_toggled"; messageId: string }
  /**
   * `/expand` (`scope: "last"`), `/expand all` and `/collapse` (`"all"`):
   * open or fold the finished turns' summary lines.
   */
  | { type: "turn_expand_set"; scope: "last" | "all"; expanded: boolean }
  /** `/steps on|off`: always show steps (`tui.showSteps`). */
  | { type: "show_steps_set"; on: boolean }
  /** `/verbose on|off`: one plain note per finished step (ATO-34). */
  | { type: "verbose_steps_set"; on: boolean }
  /** `/pet on|off`: the terminal pet in the top bar (ATO-2513). */
  | { type: "pet_set"; on: boolean }
  /** `/vim on|off`: vim keys in the composer (`tui.vimMode`). */
  | { type: "vim_mode_set"; on: boolean }
  /** Open the slash palette with a leading-slash query. */
  | { type: "slash_palette_opened"; query: string }
  /** Update the filter query while the palette is open. */
  | { type: "slash_palette_queried"; query: string }
  /** Close the slash palette without committing a selection. */
  | { type: "slash_palette_closed" }
  | { type: "menu_opened" }
  | { type: "menu_closed" }
  /** Flip the composer's context detail panel (chip click, `/context`). */
  | { type: "context_panel_toggled" }
  /** `/context detail`: open the panel with each MCP server's tools listed (ATO-2453). */
  | { type: "context_panel_detail_shown" }
  /** `d` in the open panel: list or fold the per-tool rows (ATO-2453). */
  | { type: "context_panel_detail_toggled" }
  /** `/usage`: print the session's spend and limits (ATO-569). `now` keeps the reducer pure. */
  | { type: "usage_report_requested"; now: number }
  | { type: "context_panel_closed" }
  | { type: "context_pairs_selected"; pairs: number }
  | { type: "menu_query_changed"; query: string }
  | { type: "menu_cursor_moved"; delta: number }
  | { type: "menu_cursor_set"; cursor: number }
  | { type: "menu_path_set"; path: string | null }
  /** Move the highlight in the open slash palette by delta rows. */
  | { type: "slash_palette_cursor_moved"; delta: 1 | -1 }
  /** Reset the slash palette highlight to a specific row. */
  | { type: "slash_palette_cursor_set"; row: number }
  /** Navigate input history by delta (up = older, down = newer). */
  | { type: "input_history_navigated"; delta: 1 | -1 }
  /**
   * Vim NORMAL Esc Esc (ATO-662): clear the draft and push it onto the
   * prompt history, so Up recalls it. No-op on an empty draft.
   */
  | { type: "input_draft_stashed" }
  /** Clear the chat transcript (slash `/clear`). */
  | { type: "chat_cleared" }
  /**
   * Drop the message `fromMessageId` and everything after it from the
   * transcript (ATO-1302): the last question and its answer, once the
   * orchestrator has taken that turn back out of the session. An id not
   * in the transcript is a no-op.
   */
  | { type: "chat_messages_truncated"; fromMessageId: string }
  /** Populate + show the session picker overlay. */
  | { type: "session_picker_opened"; sessions: readonly SessionPickerEntry[] }
  /** Hide the session picker overlay. */
  | { type: "session_picker_closed" }
  /** Move the highlight in the open session picker by delta rows. */
  | { type: "session_picker_cursor_moved"; delta: 1 | -1 }
  /** Put the session picker highlight on an absolute row (mouse click). */
  | { type: "session_picker_cursor_set"; row: number }
  /**
   * Open the interactive theme picker. The reducer seeds the cursor from the
   * current `themeName` and records it in `themePickerOriginal` so Esc can
   * revert the live preview.
   */
  | { type: "theme_picker_opened" }
  /** Close the theme picker (cancel). Caller reverts the preview palette. */
  | { type: "theme_picker_closed" }
  /** Move the theme picker highlight by delta rows (clamped). */
  | { type: "theme_picker_cursor_moved"; delta: 1 | -1 }
  /** Put the theme picker highlight on an absolute row (mouse click). */
  | { type: "theme_picker_cursor_set"; row: number }
  /**
   * Hard-switch the TUI transcript to an already-loaded session. The
   * orchestrator performs the SessionStore load + swap, then dispatches
   * this action so the reducer can rebuild `messages` from stored turns
   * and reset per-run state. The cwd of the picked session is reflected
   * in `session.workingDir` so the header stays accurate.
   */
  | {
      type: "session_switched";
      sessionId: string;
      workingDir: string;
      messages: readonly ChatMessage[];
      /**
       * True when a turn is already running on the target session — a
       * turn the operator backgrounded by switching away, or one driven
       * by another origin (scheduler, Telegram, HTTP). The reducer sets
       * `status` from it so the composer offers steer/queue instead of
       * pretending the session is idle. Absent means idle.
       */
      running?: boolean;
      /**
       * The target session's persisted window-occupancy snapshot, when
       * it has one. The reducer restores the context chip from it;
       * absent resets the gauge (a fresh session, or one that predates
       * the persisted field) instead of leaving the previous thread's
       * numbers on screen.
       */
      contextUsage?: ContextUsageState;
      /**
       * The target session's live plan (ATO-486), when it has one. Absent
       * hides the checklist rather than keeping the previous thread's.
       */
      plan?: PlanSnapshot;
      /** The target session's persisted spend and limits (ATO-569). */
      sessionUsage?: SessionUsageState;
    }
  /** Header/runtime: user saved a new llama-server base URL (e.g. via /llama). */
  | { type: "llama_url_changed"; url: string }
  /**
   * Result of a single background llama-server `/health` probe. The footer
   * consumes this to render an always-on indicator independent of the
   * Models tab refresh cadence.
   */
  | {
      type: "llm_health_updated";
      status: "probing" | "healthy" | "unreachable" | "error";
      latencyMs: number | null;
      error: string | null;
      checkedAt: number;
    }
  /**
   * Result of a one-shot `/props` probe done by `LlmHealthPoller` after
   * the first healthy `/health`. Updates the active model label shown
   * in the StatusBar without touching the rest of the health slice.
   */
  | {
      type: "llm_model_updated";
      model: string | null;
      /**
       * Physical context window (`n_ctx`) reported by `/props`, or `null`
       * when unknown (older llama.cpp builds, cloud providers, optimistic
       * catalog-label updates before the daemon reports). Omitted updates
       * leave the previous value untouched.
       */
      contextWindow?: number | null;
    }
  /**
   * RSS of the managed llama-server child, sampled by `LlmHealthPoller`
   * on the health-probe cadence. `null` clears the readout (external
   * mode, daemon down, unsupported platform).
   */
  /**
   * Refresh the always-on sidebar session list (orchestrator drives the
   * load). `morePages` says the store holds rows beyond these — the rail
   * reads it one page at a time, so a list that stops at the page size
   * is not the same claim as a list that stops because the store ran out.
   */
  | {
      type: "recent_sessions_updated";
      sessions: readonly SessionPickerEntry[];
      morePages: boolean;
    }
  /** Toggle keyboard focus between editor and sidebar. */
  | { type: "chat_focus_toggled" }
  /** Set keyboard focus explicitly (used when the sidebar collapses below the width threshold). */
  | { type: "chat_focus_set"; focus: "editor" | "sidebar" }
  /** Fold the rail away or bring it back (the rail's `«`, the bar's `»`, `/sidebar`). */
  | { type: "sidebar_collapse_toggled" }
  /** Pick which sidebar pane (Sessions / Tasks) is the current Tab-cycle stop. */
  | { type: "sidebar_section_focused"; section: "sessions" | "tasks" }
  /** Move the sidebar's session-list cursor by N rows (clamped). */
  | { type: "sidebar_cursor_moved"; delta: 1 | -1 }
  /** Put the sidebar's session-list cursor on an absolute row (mouse click). */
  | { type: "sidebar_cursor_set"; row: number }
  /** Move the sidebar's tasks-list cursor by N rows (clamped). */
  | { type: "sidebar_tasks_cursor_moved"; delta: 1 | -1 }
  /** Put the sidebar's tasks-list cursor on an absolute row (mouse click). */
  | { type: "sidebar_tasks_cursor_set"; row: number }
  /** Scroll the chat history by N messages (positive = older). Clamped to [0, total]. */
  | { type: "chat_scrolled"; delta: number }
  /** Snap the chat scroll back to the bottom (newest message). */
  | { type: "chat_scroll_reset" }
  /** A newer release was detected at startup; offer the in-app update. */
  | {
      type: "update_available";
      current: string;
      latest: string;
      /** ATO-1125: the release policy lists the running version. */
      required?: "broken" | "below-minimum" | null;
    }
  /** User declined the update offer (or it was otherwise cleared). */
  | { type: "update_dismissed" }
  /** The opened folder ships project skills or instruction files nobody trusted yet. */
  | { type: "project_trust_asked"; prompt: ProjectTrustPrompt }
  /** The trust question was answered or put off. */
  | { type: "project_trust_closed" }
  /** ATO-1461: the old "local model as last resort" switch is on and nobody answered the question yet. */
  | { type: "append_local_asked"; prompt: AppendLocalPrompt }
  /** That question was answered or put off. */
  | { type: "append_local_closed" }
  /** ATO-4567: the bigger-model line after the starter; `null` hides it. */
  | { type: "model_upgrade_prompt_set"; prompt: ModelUpgradePrompt | null }
  /** ATO-4569 / ATO-4570: a good answer earned the one-line offer. */
  | { type: "post_reply_offer_shown"; prompt: PostReplyOfferPrompt }
  /** The offer was answered, put off, or a new message started. */
  | { type: "post_reply_offer_closed" }
  /** ←/→ on the repeat offer: another cadence. */
  | { type: "post_reply_offer_cadence_moved"; delta: 1 | -1 }
  /** shift+←/→ on the repeat offer: one hour earlier or later. */
  | { type: "post_reply_offer_hour_moved"; delta: 1 | -1 }
  /** User accepted: the install script is now running. */
  | { type: "update_started" }
  /** The install script settled. */
  | { type: "update_finished"; ok: boolean; version?: string; error?: string }
  | ComposerSwitchAction
  | LocalModelsAction
  | TasksAction
  | SessionRailAction
  | SkillsAction
  | MemoryAction
  | McpAction
  | TelegramAction
  | PrivacyAction
  | IntegrationsAction
  | SwarmAction
  | PluginsAction
  | IssueReportAction
  | StarterSuggestionsAction
  | ProvidersAction
  | OnboardingAction
  | UninstallAction
  | LlmPanelAction
  | FallbackPanelAction
  | ImportAction;
