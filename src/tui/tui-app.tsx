import { ContextChip } from "./context/context-chip.js";
import { UsageReadout, usageReadoutLabel } from "./context/usage-readout.js";
import {
  StepSpeedReadout,
  stepSpeedReadoutLabel,
} from "./context/step-speed-readout.js";
import { ThinkReadout } from "./context/think-readout.js";
import { thinkReadoutLabel } from "./commands/think-command.js";
import type { ReasoningLevel } from "../llm/reasoning-levels.js";
import type { QuestionVersions, SwitchVersionRequest } from "../session/session-message-versions.js";
import { formatProviderOutageParts } from "./format-provider-outage.js";
import type { ApprovalLevel } from "../approval/approval-level.js";
import type {
  LastTurnRollbackOptions,
  LastTurnRollbackRefusal,
} from "../session/session-truncate.js";
import {
  codingModeLook,
  resolveCodingMode,
  type CodingMode,
} from "./coding-mode/coding-mode.js";
import {
  backdropRevertsThemePreview,
  resolveBackdropDismissal,
} from "./backdrop-dismissal.js";
import {
  CONVERSATION_MAX_PAIRS_MAX,
  CONVERSATION_MAX_PAIRS_MIN,
} from "../config/config-schema.js";
import { persistConversationMaxPairs } from "./persist-conversation-max-pairs.js";
import {
  emitTerminalNotification,
  formatTurnNotification,
  raiseDesktopNotification,
  shouldNotify,
} from "./terminal-notify.js";
import { pushTurnEnd, readReadyPush, schedulePushForApproval } from "./phone-push.js";
import { useApprovalNotification } from "./hooks/use-approval-notification.js";
import { CodingModeChip } from "./coding-mode/coding-mode-chip.js";
import { CodingModePopup } from "./coding-mode/coding-mode-popup.js";
import { IssueReportPopup } from "./issue-report/issue-report-popup.js";
import type { IssueReportLevel } from "./issue-report/report-levels.js";
import type { IssueReportToggle } from "./issue-report/issue-report-state.js";
import { OnboardingScreen } from "./onboarding/onboarding-screen.js";
import { TerminalTooSmall } from "./components/terminal-too-small.js";
import { ContextPanel } from "./context/context-panel.js";
import {
  selectComposerContextUsage,
  selectContextUsage,
} from "./context/select-context-usage.js";
import { Box, Text, useApp, useInput, type DOMElement, type Key } from "ink";
import type { HuggingFaceRepoChoices } from "../local-llm/index.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { reduceTuiState } from "./agent-event-reducer.js";
import { deriveHerdrReport, type HerdrReporter } from "./herdr-reporter.js";
import type { ApprovalGrantScope } from "../approval/approval-gate.js";
import type { UserQuestionAnswer } from "../approval/user-question.js";
import type { TuiNotifyConfig, WhileBusySubmitMode } from "../config/index.js";
import { getConfig } from "../config/index.js";
import type { TuiAction } from "./tui-action.js";
import {
  approvalHotkey,
  codingModeMenuOwnsKey,
  handleAppKey,
  submitApprovalPath,
  handlePanelEscape,
  isPanelModalOpen,
} from "./app-key-bindings.js";
import { appChromeRows } from "./components/debug-pane.js";
import {
  composerCollapsedRows,
  ComposerOverlay,
  ghostSuggestionPlaceholder,
  ComposerSlot,
  maxComposerEditorLines,
} from "./components/composer-overlay.js";
import { MenuPopup } from "./menu/menu-popup.js";
import type { MenuNode } from "./menu/menu-registry.js";
import type { UiActionVia } from "../analytics/index.js";
import {
  backendAction,
  createNavUiActionTracker,
  menuNodeAction,
  tabAction,
  type NavUiActionTracker,
} from "./nav-ui-action.js";
import { ApprovalModal } from "./approval-modal.js";
import { isShellSecretRequest, submitShellSecret } from "./secret-input/secret-input-keys.js";
import { cycleModelRing } from "./model-ring/model-ring-actions.js";
import { selectModelRingReadout } from "./model-ring/model-ring.js";
import { ModelRingReadout } from "./model-ring/model-ring-readout.js";
import { ChatLog } from "./chat/chat-log.js";
import {
  ComposerSwitchPopup,
  runComposerSwitchRow,
  selectComposerBackend,
  selectComposerBackendMeta,
  selectComposerNeedsModelDownload,
  type ComposerSwitchRow,
} from "./composer-switch/index.js";
import { DebugPane } from "./components/debug-pane.js";
import { HotkeyHint } from "./components/hotkey-hint.js";
import { PromptShell } from "./components/prompt-shell.js";
import {
  createVimEscClaim,
  vimClaimsEsc,
} from "./components/vim/index.js";
import { EXECUTE_PLAN_MESSAGE } from "./coding-mode/plan-handoff.js";
import { QueuedMessages } from "./components/queued-messages.js";
import { PlanStrip } from "./components/plan-strip.js";
import { SessionDeleteModal } from "./session-rail/session-delete-modal.js";
import { UninstallModal } from "./uninstall/uninstall-modal.js";
import { answerDesktopQuestion } from "./uninstall/uninstall-key-bindings.js";
import type { UninstallChoice } from "./uninstall/uninstall-state.js";
import { SessionPicker } from "./session-rail/session-picker.js";
import { ThemePicker } from "./theme-picker/theme-picker.js";
import { RewindPicker } from "./rewind/rewind-picker.js";
import {
  isThemeName,
  setActiveTheme,
  setBackdropDimmed,
  theme,
  THEME_NAMES,
  THEMES,
} from "./theme/theme.js";
import { Sidebar } from "./components/sidebar.js";
import { railTailInView } from "./session-rail/index.js";
import {
  pickerQuery,
  visiblePickerSessions,
  type SessionPickerSearch,
} from "./session-rail/session-search.js";
import type { SessionSearchStatus } from "./session-rail/session-search-index.js";
import {
  countRunningTasks,
  selectSidebarTasks,
} from "./sidebar-tasks-selector.js";
import { SlashPalette } from "./components/slash-palette.js";
import { FileMentionPalette, useFileMentions } from "./file-mentions/index.js";
import { StatusBar } from "./components/status-bar.js";
import { TasksCancelModal } from "./tasks/tasks-cancel-modal.js";
import { UpdateModal } from "./update/update-modal.js";
import { ProjectTrustModal } from "./project-trust/project-trust-modal.js";
import { AppendLocalQuestionModal } from "./append-local-question/append-local-question-modal.js";
import { appendLocalHotkey } from "./append-local-question/append-local-question-key-bindings.js";
import { starterSuggestionKeyAction } from "./starter-suggestions/starter-suggestion-keys.js";
import { postReplyOfferHotkey, postReplyOfferVisible } from "./post-reply-offer/post-reply-offer-key-bindings.js";
import { PostReplyOfferLine } from "./post-reply-offer/post-reply-offer-line.js";
import { UpdateIndicator } from "./update/update-indicator.js";
import { UpdateRestartPrompt } from "./update/update-restart-prompt.js";
import { META_SLOT_SHRINK } from "./components/prompt-meta-bar.js";
import { ProviderOutageReadout } from "./components/provider-outage-readout.js";
import { useElapsed } from "./hooks/use-elapsed.js";
import { useTerminalSize } from "./hooks/use-terminal-size.js";
import {
  computeHintRowBudget,
  computeMainColumnWidth,
  computeSidebarRowBudget,
  computeSidebarWidth,
  isSidebarVisible,
  isTerminalTooSmall,
  RAIL_GUTTER_COLUMNS,
} from "./layout.js";
import {
  selectExtraChromeRows,
  selectMetaBarFit,
  selectMetaBarRows,
  selectRailVisible,
} from "./select-chrome-rows.js";
import { filterSlashCommands, skillSlashCommands } from "./commands/slash-commands.js";
import { slashPrefix } from "./commands/slash-command-parser.js";
import { handleEditorSubmit, runSlashCommand } from "./submit-handler.js";
import type { TaskCreateKind } from "./tasks/tasks-panel-state.js";
import type { TaskSchedule } from "../tasks/task-types.js";
import {
  canAcceptMessage,
  canTypeMessage,
  createInitialTuiState,
  DEFAULT_RING_BUFFER_SIZE,
  type InitialTuiLayoutOptions,
  type TuiSessionInfo,
  type TuiState,
} from "./tui-state.js";
import { handleLocalModelsTabKey } from "./local-models/local-models-key-bindings.js";
import { handleLlmPanelKey } from "./llm-panel/llm-panel-key-bindings.js";
import { selectPromptLlmMeta } from "./llm-panel/llm-panel-selectors.js";
import { handleTasksTabKey } from "./tasks/tasks-key-bindings.js";
import { handleSkillsTabKey } from "./skills/skills-key-bindings.js";
import type { SkillSourceKind } from "../skills/index.js";
import type { HubSkillRow } from "./skills/skills-panel-state.js";
import type { LearnCommand } from "../skills/learning/learn-command.js";
import { handleMemoryTabKey } from "./memory/memory-key-bindings.js";
import type {
  MemoryChannel,
  MemoryNotesArchiveFilter,
  MemorySummaryRow,
} from "./memory/memory-panel-state.js";
import { handleMcpTabKey } from "./mcp/mcp-key-bindings.js";
import { handleImportTabKey } from "./import/import-key-bindings.js";
import type { ImportFormState } from "./import/import-panel-state.js";
import { handleProvidersTabKey } from "./providers/providers-key-bindings.js";
import { handlePrivacyTabKey } from "./privacy/privacy-key-bindings.js";
import { handleIntegrationsTabKey } from "./integrations/integrations-key-bindings.js";
import { handleSwarmTabKey } from "./swarm/swarm-key-bindings.js";
import { handlePluginsTabKey } from "./plugins/plugins-key-bindings.js";
import { ContextMenuPopup, ContextMenuProvider } from "./context-menu/index.js";
import { createDragIntentTracker } from "./mouse/drag-intent.js";
import { MouseProvider } from "./mouse/mouse-context.js";
import { isPrimaryPress } from "./mouse/mouse-event.js";
import {
  MOUSE_LAYER_BASE,
  MOUSE_LAYER_CONTEXT_MENU,
  MOUSE_LAYER_MODAL,
  MOUSE_LAYER_PANEL,
  MouseTargetRegistry,
  type MouseHit,
} from "./mouse/mouse-registry.js";
import type { MouseSource } from "./mouse/mouse-source.js";
import { arrowKey } from "./mouse/synthetic-key.js";
import type { StarterUpgradeVerb } from "./local-models/starter-upgrade-verbs.js";
import type { ModelUpgradeAnswer } from "./local-models/model-upgrade-prompt.js";
import { modelUpgradeHotkey, modelUpgradePromptVisible } from "./local-models/model-upgrade-key-bindings.js";
import { ModelUpgradeLine } from "./local-models/model-upgrade-line.js";

export { makeTuiEventBus } from "./make-event-bus.js";

export interface TuiEventBus {
  subscribe(listener: (action: TuiAction) => void): () => void;
}

/**
 * How long after a modal opens its backdrop refuses to dismiss it. One
 * frame is enough for the modal's own click targets to register; 150ms
 * covers a loaded machine without being long enough to swallow a
 * deliberate click away.
 */
const MODAL_CLICK_GRACE_MS = 150;

/** How long a composer notice ("copied 3 characters") stays up. */
const COMPOSER_NOTICE_MS = 2500;

/**
 * A one-row hairline. `flexShrink={0}` so a tall chat never eats it, and
 * the glyph run is built from the width the caller measured rather than
 * `width="100%"`: Ink pads a percentage-width Box with spaces, which
 * paints a gap in the rule wherever the row is wider than the text.
 */
function Rule({ width }: { width: number }): ReactElement {
  return (
    <Box flexShrink={0}>
      <Text color={theme.colors.border}>
        {theme.glyphs.toolBoxHorizontal.repeat(Math.max(0, width))}
      </Text>
    </Box>
  );
}

/** What {@link TuiAppCallbacks.onLastTurnRollbackRequested} answers. */
export type LastTurnRollbackOutcome =
  | { ok: true; text: string }
  | { ok: false; code: LastTurnRollbackRefusal };

export interface TuiAppCallbacks {
  onApprovalDecision(
    approvalId: string,
    approved: boolean,
    grant?: ApprovalGrantScope,
  ): void;
  /** Ctrl+C on an approval prompt, just before its deny (ATO-4571 analytics). */
  onApprovalAborted?(approvalId: string): void;
  /**
   * Approve the pending call at an operator-typed target instead of the
   * proposed one (`[e]` on the prompt). The raw string travels to the
   * tool, which resolves and re-categorises it — a target on a
   * different rung of the approval ladder comes back as a fresh prompt.
   */
  onApprovalRetarget?(approvalId: string, path: string): void;
  /**
   * A chat message submitted while a prompt is up: denies that one call
   * with the message as its reason and folds the same text into the
   * running turn.
   */
  onApprovalReply?(approvalId: string, message: string): void;
  /**
   * The answer typed for an `ask_user` question (ATO-489), already
   * checked against it (`parseTypedUserQuestionAnswer`).
   */
  onQuestionAnswer?(approvalId: string, answer: UserQuestionAnswer): void;
  /**
   * The value typed into a `shell_secret_input` request's masked field
   * (ATO-2486), for the job's input only: never logged or echoed.
   */
  onSecretInput?(approvalId: string, value: string): void;
  /**
   * Remove a session for good. Confirmed by the operator in the dialog
   * the rail's `x` opens — the host does the deleting and decides where
   * the UI lands if the current thread was the one removed.
   */
  onSessionDeleteConfirmed?(sessionId: string): void;
  /** `/uninstall` or the menu's last entry: measure the install. */
  onUninstallPlanRequested?(): void;
  /**
   * `/onboarding` or Setup → "Run first-time setup again…": clear the
   * first-run stamps and open the flow. Only called on an idle session.
   */
  onOnboardingRerunRequested?(): void;
  /**
   * ATO-4564: Esc on an empty idle composer while the starter model is
   * downloading (or failed to): stop it and open the first-run picker.
   * Answers false when no starter download is in play, and Esc opens the
   * menu as usual.
   */
  onStarterPickAnother?(): boolean;
  /** ATO-4567: `/model upgrade [verb]`, the bigger model offered after the starter. */
  onLocalModelsUpgradeRequested?(verb: StarterUpgradeVerb): void;
  /** ATO-4567: the bigger-model line above the composer was answered with its keys. */
  onModelUpgradeAnswered?(answer: ModelUpgradeAnswer): void;
  /**
   * The word was typed and Enter pressed (and the desktop question
   * answered, when the desktop app shares the state folder).
   */
  onUninstallConfirmed?(choice: UninstallChoice): void;
  onAbort(): void;
  /**
   * The app is quitting. `how` (ATO-4755, `app_closed`): `ctrl_c` for
   * Ctrl+C twice; `quit` (the default) for `/quit`, the menu's Quit and
   * any other exit the app asked for.
   */
  onQuit(how?: "quit" | "ctrl_c"): void;
  onMessageSubmitted(message: string): void;
  /**
   * An idle submit whose `@` mentions are still being read (ATO-2472):
   * the host sends it once they are, in typing order. Absent: the
   * expansion is awaited and handed to `onMessageSubmitted`.
   */
  onMessageSubmittedLater?(message: Promise<string>): void;
  /**
   * The working directory's files for the composer's `@` palette
   * (file-mentions/). Absent: no palette.
   */
  listMentionFiles?(): Promise<readonly string[]>;
  /**
   * Inline what a message `@`-mentions before it is sent: a string at
   * once for plain files, a promise for `@diff`, `@git:N`, links and
   * `@problems` (ATO-2472).
   */
  expandFileMentions?(message: string): string | Promise<string>;
  /**
   * `[try again]` on the chat's last question (ATO-1302): take that
   * question and its answer back out of the session so the resend is a
   * fresh try, not a second turn after the first answer. Refuses (and
   * changes nothing) when the turn ran tools, was steered or compacted,
   * or anything is running or queued; the button then resends as a new
   * turn. On success `text` is the question to send again.
   */
  onLastTurnRollbackRequested?(expect?: LastTurnRollbackOptions): LastTurnRollbackOutcome;
  /**
   * ATO-3924: the open chat's questions that have another version (an
   * edit's branch, an answer `[try again]` kept), for the "‹ 2/3 ›"
   * switchers. Read on the render path, so it only reads.
   */
  onMessageVersionsRequested?(): readonly QuestionVersions[];
  /** ATO-3924: a switcher arrow was clicked: put that version in the chat. */
  onMessageVersionSwitchRequested?(request: SwitchVersionRequest): void;
  /**
   * ATO-3924: whether the terminal reports clicks right now (`--no-mouse`
   * and `/mouse off` say no). The switchers are drawn only when it does.
   */
  isMouseReportingOn?(): boolean;
  /** Drop every message parked behind the running turn (`/queue clear`). */
  onQueueClearRequested?(): void;
  /**
   * Move parked message `from` to place `to`, 0-based (`/queue next`,
   * `/queue move`, ATO-2476). False when the orchestrator's queue has no
   * such message or place.
   */
  onQueueMoveRequested?(from: number, to: number): boolean;
  /**
   * Fold a message into the turn already running (`steer` mode). The
   * orchestrator falls back to the queue when the runtime refuses —
   * the turn may have ended between the keypress and the dispatch.
   */
  onMessageSteered?(message: string): void;
  /** Persist the Enter-while-busy mode after a Ctrl+T flip. */
  onWhileBusyModePersistRequested?(mode: WhileBusySubmitMode): void;
  /**
   * The coding mode changed — apply it to the live runtime (the
   * approval ladder and the plan-mode flag). Given the resolved values
   * as well as the mode so the host never has to re-derive them and the
   * two cannot drift.
   */
  onCodingModeChanged?(
    mode: CodingMode,
    resolved: { approvalLevel: ApprovalLevel; planMode: boolean },
  ): void;
  /**
   * `/think <level>` (ATO-490): the reasoning level the next turns of
   * this window ask for (`auto` sends none).
   */
  onReasoningLevelChanged?(level: ReasoningLevel): void;
  /** Ask the orchestrator to emit the recent-sessions list to the bus. */
  onSessionPickerRequested?(): void;
  /** `/sessions --deleted | --restore` (ATO-2474): list Trash in the chat, or restore a chat from it. */
  onSessionsTrashRequested?(request: import("./session-trash/session-trash-command.js").SessionsTrashRequest): void;
  /**
   * `/rewind` (ATO-1057): open the picker of the chat's earlier
   * questions, or say in the chat why it cannot (a turn is running,
   * nothing to go back to).
   */
  onRewindPickerRequested?(): void;
  /** `/export [format] [path]` (ATO-1054): write the open chat to a file and say where. */
  onChatExportRequested?(request: import("./commands/export-command.js").ChatExportRequest): void;
  /** `/servers [action ...]` (ATO-2490): list or act on Ollama / LM Studio / the Llama app and say the result. */
  onLocalServersRequested?(args: readonly string[]): void;
  /**
   * A question was picked in the `/rewind` list: check what a rewind to
   * the question at `turnIndex` of the session's turns would touch and
   * offer the choices (ATO-2467), or say in the chat why it cannot.
   * `expectText` is the question the picker showed; a different row
   * there is refused.
   */
  onRewindRequested?(turnIndex: number, expectText: string): void;
  /**
   * ATO-2467: the person chose what to take back for that question:
   * `all` puts the files back and cuts the chat, `conversation` cuts
   * the chat only, `files` puts the files back only.
   */
  onRewindScopeChosen?(
    turnIndex: number,
    expectText: string,
    scope: import("../runtime/session-rewind-service.js").RewindScope,
  ): void;
  /** Ask the orchestrator to swap to an existing persisted session. */
  onSessionSwitchRequested?(sessionId: string): void;
  /**
   * ATO-1153: narrow the open picker's list to the sessions whose title
   * or message text holds the typed query. Without it only titles match.
   */
  searchSessions?: SessionPickerSearch;
  /**
   * ATO-1659: whether `searchSessions` is still building its index for
   * the open list, and a signal when it is done, so the picker shows its
   * loading line and then the matches.
   */
  sessionSearchStatus?: SessionSearchStatus;
  /**
   * Put a rail session on another slot (Shift+↑/↓ or a row drag).
   * `toIndex` indexes the list as displayed; the host persists the
   * resulting order and re-emits `recent_sessions_updated`.
   */
  onSessionMoveRequested?(sessionId: string, toIndex: number): void;
  /**
   * The cursor reached the end of the sessions the rail has loaded (the
   * rail's ↓ or wheel, the picker's ↓). The host reads the store one
   * page at a time, so this is what fetches the next page and re-emits
   * `recent_sessions_updated`.
   */
  onSessionsEndReached?(): void;
  /**
   * `p` on the focused rail row, or a click on a row's `↑`: pin that
   * session to the top block of the rail, or release it.
   */
  onSessionPinToggled?(sessionId: string): void;
  /** Ask the orchestrator to start a fresh session; `worktree` puts it in its own git worktree (ATO-576). */
  onSessionNewRequested?(options?: { worktree?: boolean }): void;
  /** `/incognito` (ATO-586): start a fresh incognito chat. */
  onIncognitoSessionRequested?(): void;
  /** `instructions`: what the summary must keep (`/compact <text>`, ATO-661). */
  onCompactionRequested?(verb: "run" | "show", instructions?: string): void;
  /** `/goal …`: act on the open chat's goal (ATO-451). */
  onGoalCommand?(command: import("./commands/goal-command.js").GoalCommand): void;
  /** `/enhance <text>`: rewrite the draft once and hand it back to the composer. */
  onPromptEnhanceRequested?(draft: string): void;
  /** Idle Esc: stop a running `/enhance` (no-op when none is running). */
  onPromptEnhanceCancel?(): void;
  /** `/btw <question>`: answer a side question without saving it (ATO-1152). */
  onSideQuestionRequested?(question: string): void;
  /** `/council …`: run or stop the model council beside the chat (ATO-2432). */
  onCouncilCommand?(command: import("./commands/council-command.js").CouncilCommand): void;
  /**
   * `/edit` (ATO-655): hand the terminal to `$VISUAL` / `$EDITOR` on
   * `draft` and return what was saved. Synchronous on purpose: the editor
   * owns the terminal until it exits, so nothing else may run meanwhile.
   */
  onExternalEditorRequested?(draft: string): import("./editor/index.js").ExternalEditResult;
  /** Ask the orchestrator to dump the current user profile into the chat log. */
  onMemoryDumpRequested?(): void;
  /** Ask the orchestrator to print the skill catalog into the chat log (`/skills`). */
  onSkillCatalogRequested?(): void;
  /** Persist a new llama-server base URL after `/llama` (async health + disk write). */
  onPersistLlamaUrl?(url: string): void;
  /** Persist the chosen TUI theme name into the user config (`/theme`). */
  onThemePersistRequested?(themeName: string): void;
  /** Persist "always show steps" into `tui.showSteps` (`/steps`). */
  onShowStepsPersistRequested?(on: boolean): void;
  /** Persist the composer's vim keys into `tui.vimMode` (`/vim`). */
  onVimModePersistRequested?(on: boolean): void;
  /** Persist verbose step notes into `tui.verboseSteps` (`/verbose`). */
  onVerboseStepsPersistRequested?(on: boolean): void;
  /** Persist the terminal pet into `tui.pet` (`/pet`, ATO-2513). */
  onPetPersistRequested?(on: boolean): void;
  /**
   * `/mouse on|off` — flip terminal mouse reporting live. `null` asks
   * for the current state to be reported without changing it. The
   * handler owns the escape sequences and the config write.
   */
  onMouseSupportRequested?(enabled: boolean | null): void;
  /**
   * A drag began on a cell no mouse target claims — message text, panel
   * prose, empty rail space. Dragging across inert content is
   * selecting, so the host opens the same pause window the modifier
   * trigger uses (`selection-passthrough.beginWindow("drag")`) and the
   * operator drags again with the terminal's own selection live.
   */
  onSelectionDragIntent?(): void;
  /**
   * The hint strip's `[drag] select text` chip was clicked: open the
   * selection pause window right away, so the operator's next drag
   * selects natively instead of arming the drag-intent detector first.
   */
  onSelectionPauseRequested?(): void;
  /** Start the Tasks-tab auto-refresh loop (first entry only). */
  onTasksAutoRefreshStart?(): void;
  /** Perform a one-shot refresh of the tasks list. */
  onTasksRefreshRequested?(): void;
  /** Open the detail view for a task (re-seeds firings ring). */
  onTaskDetailRequested?(taskId: string): void;
  /**
   * Sidebar Tasks pane: Enter pressed on the row for `taskId`. The
   * handler is expected to switch to the Tasks debug tab and open the
   * detail view, mirroring what the operator would do manually.
   */
  onSidebarTaskActivated?(taskId: string): void;
  /**
   * Sidebar Tasks header: `+ new` clicked. The handler is expected to
   * surface the Tasks debug tab with its create form open, mirroring
   * the in-panel `n` key.
   */
  onTaskNewRequested?(): void;
  /** Switch the chat transcript to the task's session. */
  onTaskOpenSessionRequested?(taskId: string): void;
  /** Proceed with a task cancellation — the caller owns any confirm modal. */
  onTaskCancelConfirmed?(taskId: string): void;
  /** Execute one attempt of the task via `TaskRunner.runOne`. */
  onTaskRunNowRequested?(taskId: string): void;
  /** Managed llama.cpp panel: start 5s polling when the tab is active. */
  onLocalModelsAutoRefreshStart?(): void;
  /**
   * Pull weights for a model. `mode` selects the file set:
   * - `"with-mmproj"` (default for vision-capable rows) — GGUF + mmproj.
   * - `"gguf-only"` — GGUF only, even if vision-capable (`g` hotkey).
   * - `"mmproj-only"` — projector only, used when GGUF is already on
   *   disk and the operator wants to upgrade to vision support.
   */
  onLocalModelsPullRequested?(
    modelId: import("../local-llm/index.js").LocalModelId,
    mode?: "with-mmproj" | "gguf-only" | "mmproj-only",
    /** Where it was asked for, for `model_download_*` (ATO-4754); the Models pane when absent. */
    trigger?: import("../analytics/index.js").ModelDownloadTrigger,
  ): void;
  /**
   * `x` in the Models tab: cancel the download in flight for `kind` and
   * delete its partial file.
   */
  onLocalModelsPullCancelRequested?(kind: "chat" | "embedding"): void;
  /**
   * `p` in the Models tab: pause the download in flight for `kind`. The
   * partial file is kept, so Enter on the row resumes it.
   */
  onLocalModelsPullPauseRequested?(kind: "chat" | "embedding"): void;
  onComposerEngineRequested?(engine: "atomic-core" | "llama-server", leg?: "orchestrator" | "worker"): void;
  onComposerFusionModelRequested?(leg: "orchestrator" | "worker", model: string): void;
  onLocalModelsEngineRequested?(engine: "atomic-core" | "llama-server"): void;
  onLocalModelsSetActiveRequested?(
    modelId: import("../local-llm/index.js").LocalModelId,
    /** For the download a model not on disk starts (ATO-4754); the LLM / Models panes when absent. */
    trigger?: import("../analytics/index.js").ModelDownloadTrigger,
  ): void;
  /**
   * Persist `localModels.mode: "managed"` without picking a model — the
   * composer's way of switching to "local" while nothing is downloaded
   * yet, where a set-active call (the usual writer of that mode) has no
   * model id to name.
   */
  onLocalModelsUseManagedRequested?(): void | Promise<void>;
  onLocalModelsBackendPullRequested?(): void;
  /** `R` on the Atomic Core notice: download the engine again, then start the configured model. */
  onLocalModelsCoreRetryRequested?(): void;
  onLocalModelsRefreshRequested?(): void;
  /** Ask Hugging Face what GGUFs the typed reference names. */
  onLocalModelsHfResolveRequested?(reference: string): void;
  /** Escape during a lookup — drop the socket, keep what was typed. */
  onLocalModelsHfLookupCancelRequested?(): void;
  /**
   * Enter on a file: write the catalog entry and pull it. The repo
   * travels with the call rather than being re-read downstream — the
   * command layer has no view of UI state, and the listing the operator
   * is looking at is the one that must be acted on.
   */
  onLocalModelsHfAddRequested?(
    repo: HuggingFaceRepoChoices,
    cursor: number,
  ): void;
  /** ATO-2504: `F` opened the models folder screen; ask where the folder is. */
  onLocalModelsDirLoadRequested?(): void;
  /** Enter on it: move every model to `target` (empty: back to the default folder). */
  onLocalModelsDirMoveRequested?(target: string): void;
  /** Esc during that move: stop it, the models go back. */
  onLocalModelsDirCancelRequested?(): void;
  /** Cycle the managed daemon's GPU preference (auto → devices → cpu). */
  onLocalModelsDeviceCycleRequested?(): void | Promise<void>;
  onLocalModelsAutoUpdateToggleRequested?(): void | Promise<void>;
  onLocalModelsRemoveConfirmed?(
    modelId: import("../local-llm/index.js").LocalModelId,
  ): void;
  onLocalModelsStatusRequested?(): void | Promise<void>;
  /** Ask the orchestrator to (re)start the llama-server daemon. */
  onLocalModelsDaemonStartRequested?(): void | Promise<void>;
  /** Ask the orchestrator to stop the llama-server daemon. */
  onLocalModelsDaemonStopRequested?(): void | Promise<void>;
  /**
   * The chat route moved to a cloud model: stop only the chat daemon and
   * keep the embedding one, so memory search keeps working (ATO-376).
   */
  onLocalModelsChatStopForCloudRequested?(): void | Promise<void>;
  /**
   * Bounce a wedged llama-server: stop the chat daemon and start it
   * again. Distinct from stop-then-start by hand, which also tears down
   * the embedding daemon and turns hybrid recall off.
   */
  onLocalModelsDaemonRestartRequested?(): void | Promise<void>;
  /**
   * Memory-v2 phase 1B. Pull an embedding model's GGUF, then mark it as
   * the active embedding model. Does not (re)start the embedding
   * daemon — the operator chains an explicit `s` for that.
   */
  onLocalModelsEmbeddingPullRequested?(
    modelId: import("../local-llm/index.js").EmbeddingModelId,
  ): void;
  /** Memory-v2 phase 1B. Persist the embedding model selection. */
  onLocalModelsEmbeddingSetActiveRequested?(
    modelId: import("../local-llm/index.js").EmbeddingModelId,
  ): void;
  /** Memory-v2 phase 1B. Toggle `localModels.embeddings.enabled`. */
  onLocalModelsEmbeddingToggleEnabledRequested?(): void;
  /** Memory-v2 phase 1B. Disable local embedding daemon without toggling it on. */
  onLocalModelsEmbeddingDisableRequested?(): void;
  /**
   * Memory-v2 phase 1B. Start or hot-swap the embedding daemon for the
   * active `*` row (chat daemon must already be running).
   */
  onLocalModelsEmbeddingStartRequested?(): void;
  /** Memory-v2 phase 1B. Delete an embedding model's GGUF. */
  onLocalModelsEmbeddingRemoveConfirmed?(
    modelId: import("../local-llm/index.js").EmbeddingModelId,
  ): void;
  /**
   * Memory-v2 phase 1B onboarding. Resolution of the post-chat-pull
   * yes/no modal that offers to download the default embedding model
   * in the same flow. `accept=true` triggers
   * `orchestrator.localModels.resolveEmbeddingOnboarding(true)` (pull
   * embedding + start paired daemon); `accept=false` only starts the
   * chat daemon.
   */
  onLocalModelsEmbeddingOnboardingResolved?(accept: boolean): void;
  /**
   * The "tell me when it lands?" prompt: `telegram` / `discord` arm the
   * ping (or hop to that integration's setup when it has no credentials
   * yet), `off` remembers "no". Dismissed = Esc, nothing remembered.
   */
  onLocalModelsNotifyChoice?(
    choice: "telegram" | "discord" | "email" | "push" | "off",
  ): void;
  onLocalModelsNotifyDismissed?(): void;
  /** `N` in the Models tab: reopen the prompt. */
  onLocalModelsNotifyPromptRequested?(): void;
  /** Begin 1s tail polling of the llama-server log while the LLM logs tab is open. */
  onLocalLlmLogsAutoRefreshStart?(): void;
  /** Stop log-tail polling when the user navigates away from the logs tab. */
  onLocalLlmLogsAutoRefreshStop?(): void;
  /** Submit a new task from the create-form. */
  onTaskCreateSubmitted?(input: {
    schedule: TaskSchedule;
    message: string;
    kind: TaskCreateKind;
  }): void;
  /** Skills tab: start the 5s registry-listing refresh loop on first entry. */
  onSkillsAutoRefreshStart?(): void;
  /** Revalidate a cloud skill and format its explicit request before normal submission. */
  prepareSkillInvocation?(name: string, input: string): string;
  /** Render a plugin command (`plugin:command`) with its arguments into the message to send. */
  preparePluginCommand?(name: string, args: string, sessionId?: string): string | Promise<string>;
  /** Refresh the skills panel, count and slash catalog for the selected workspace. */
  onSkillsRefreshRequested?(): void;
  /** `/learn` (ATO-67): list the skills the agent learned, or undo one. */
  onLearnCommand?(command: LearnCommand): void;
  /** Skills tab: load the SKILL.md body and open the detail view. */
  onSkillDetailRequested?(name: string): void;
  /** Skills tab: flip the disabled bit and persist to `config.json`. */
  onSkillToggleRequested?(name: string): void;
  onWorkspaceSkillToggleRequested?(name: string): void;
  onProjectSkillsToggleRequested?(): void;
  /** Skills tab: open the uninstall confirmation for a global skill. */
  onSkillRemoveRequested?(name: string): void;
  /** Skills tab: delete the skill directory after confirmation. */
  onSkillRemoveConfirmed?(name: string): void;
  /** Skills hub: open the hub view and browse the configured taps. */
  onSkillHubOpen?(): void;
  /** Skills hub: re-browse the configured taps (clears the query). */
  onSkillHubRefresh?(): void;
  /** Skills hub: search the configured taps for a query. */
  onSkillHubSearch?(query: string): void;
  /** Skills hub: open the pre-install card for a row (fetches SKILL.md). */
  onSkillHubCardOpen?(row: HubSkillRow): void;
  /** Skills hub: stage + install the skill at `identifier`. */
  onSkillHubInstall?(identifier: string, source?: SkillSourceKind): void;
  /** Skills hub: commit a staged install awaiting confirmation. */
  onSkillInstallConfirmed?(identifier: string): void;
  /** Skills hub: discard a staged install awaiting confirmation. */
  onSkillInstallCancelled?(identifier: string): void;
  /** Memory tab: start the 5s refresh loop on first entry. */
  onMemoryAutoRefreshStart?(): void;
  /**
   * `/memory`: reload the list now with these options. A callback, not
   * a dispatched `memory_refresh_requested`, because the orchestrator
   * listens on the event bus and dispatch never reaches it.
   */
  onMemoryRefreshRequested?(opts: {
    channel: MemoryChannel;
    notesArchiveFilter: MemoryNotesArchiveFilter;
    searchQuery: string;
  }): void;
  /** Memory tab: open detail for a list row. */
  onMemoryDetailRequested?(row: MemorySummaryRow): void;
  /** Memory tab: open a note by id (link navigation). */
  onMemoryOpenNoteRequested?(noteId: number): void;
  /** Memory tab: BFS-expand neighbors for the open note (`g`). */
  onMemoryExpandNeighborsRequested?(noteId: number): void;
  /** MCP tab: start the 5s refresh loop on first entry. */
  onMcpAutoRefreshStart?(): void;
  /** `/mcp`: re-read the server list now (same bus rule as above). */
  onMcpRefreshRequested?(): void;
  /** Providers tab: refresh provider list on first entry. */
  onProvidersTabRefresh?(): void;
  /** Providers tab / LLM panel: switch the active text provider. */
  onProvidersSetActiveText?(id: string): void;
  /**
   * Composer switch / `/runmode` / `ctrl+g 1-3`: change the run mode.
   * A callback because the write moves `llm.runMode` and
   * `llm.activeTextProvider` together and hot-applies the provider —
   * `RunModeOrchestrator` is the only module that does that.
   */
  onRunModeChangeRequested?(
    mode: import("../config/index.js").RunModeName,
    opts?: import("./persist-run-mode.js").RunModeChangeOptions,
  ): void;
  /**
   * The composer's `⇄` button / `/runmode swap`: trade the two fusion
   * legs, so whatever is orchestrating starts executing and back.
   */
  onFusionLegsSwapRequested?(): void;
  /**
   * Fusion's `workers` control / `/runmode workers N`: persist the
   * worker count and the matching llama-server slot count in one write,
   * without changing the mode.
   */
  onFusionWorkersChangeRequested?(workers: number): void;
  /** `/runmode role <role> <provider> [model] | off`: set one fusion role. */
  onFusionRoleChangeRequested?(
    role: import("../config/llm-run-mode-config.js").FusionRole,
    pin: import("../config/fusion-role-pin.js").FusionRolePin,
  ): void;
  /** `/runmode roles`: list the fusion roles and the model each runs. */
  onFusionRolesListRequested?(): void;
  /** `/runmode autoplace on [provider] | off` (ATO-2817): Fusion's local-or-cloud switch. */
  onFusionAutoPlaceChangeRequested?(on: boolean, providerId?: string): void;
  /**
   * `/worker stop|escalate <id>` and `/worker steer <id> <note>`: the
   * person's action on one running fusion worker of `sessionId` (ATO-66,
   * ATO-568). `text` is the note, for `steer` only. The result is a feed
   * line.
   */
  onFusionWorkerAction?(
    sessionId: string,
    taskId: string,
    action: "stop" | "escalate" | "steer",
    text?: string,
  ): void;
  /**
   * `/fusion` and `/fusion discard [id]`: list or drop the unfinished
   * fusion runs of `sessionId` (ATO-617). The result is a feed line.
   */
  onFusionRunAction?(
    sessionId: string,
    action: "list" | "discard",
    runId: string | undefined,
  ): void;
  /**
   * `/ps` and `/stop [id]` (ATO-2437): list or stop `sessionId`'s
   * background jobs; returns the line to show.
   */
  onBackgroundJobsCommand?(
    sessionId: string | null,
    command: import("./commands/ps-command.js").BackgroundJobsCommand,
  ): string;
  /**
   * `/fusion resume [id]`: the message that makes the orchestrator
   * continue an unfinished run of `sessionId`, sent as the person's
   * turn; `null` when there is no such run.
   */
  prepareFusionResume?(sessionId: string, runId: string | undefined): string | null;
  /**
   * `/resume` (ATO-448): the message that continues `sessionId`'s last
   * turn when a restart cut it off, sent as the person's turn; `null`
   * when there is none. Taking it records the turn as resumed.
   */
  prepareInterruptedTurnResume?(sessionId: string): string | null;
  /** Providers tab / LLM panel: select an exact chat model for a provider. */
  onProvidersSelectChatModel?(providerId: string, modelId: string): void;
  /**
   * LLM panel / bare `/model`: open the reopenable chat-model picker.
   * `providerId: null` targets the active text provider. This must be a
   * callback into `ProvidersOrchestrator.openChatModelPicker`, not a
   * dispatched reducer action: dispatch feeds the React reducer only,
   * and the event bus the orchestrator listens on is bridged into the
   * reducer one way (`bus.subscribe(dispatch)`), so a dispatched
   * request never reaches the orchestrator and the picker never opens.
   */
  onProvidersChatModelPickerRequested?(providerId: string | null): void;
  /**
   * Cloud pane / `/model`: make sure the inline model list has (or is
   * fetching) the catalog of `providerId` (`null` = active text
   * provider). Callback for the same reason as the picker request
   * above: only the callback layer reaches the orchestrator's bus.
   */
  onProvidersInlineModelsEnsureRequested?(providerId: string | null): void;
  /**
   * `/llm check`: run the provider contract probe against `providerId`
   * (`null` = active text provider). Callback for the same reason as
   * the two above. Explicit request only — the probe spends real
   * requests and never runs on a turn path.
   */
  onProvidersContractProbeRequested?(providerId: string | null): void;
  /** Providers tab / LLM panel: switch the active embedding provider. */
  onProvidersSetActiveEmbedding?(id: string): void;
  /** Providers tab / LLM panel: select an exact embedding model. */
  onProvidersSelectEmbeddingModel?(providerId: string, modelId: string): void;
  /**
   * Fallback pane edits. Callbacks into `FallbackOrchestrator`'s public
   * methods for the same reason as the picker request above: the
   * orchestrator that writes `llm.fallback.*` listens on the event bus,
   * dispatch feeds the React reducer only, and the bus→dispatch bridge
   * is one-way — a dispatched edit intent dies in the reducer without
   * ever persisting anything (the pane's original defect).
   */
  /** Fallback pane: move a link one slot up (−1) or down (+1). */
  onFallbackMoveRequested?(providerId: string, delta: -1 | 1): void;
  /** Fallback pane: append an addable provider to the chain tail. */
  onFallbackAddRequested?(providerId: string): void;
  /** Fallback pane: drop a link from the chain. */
  onFallbackRemoveRequested?(providerId: string): void;
  /** Fallback pane: flip `llm.fallback.appendLocal`. */
  onFallbackAppendLocalToggleRequested?(): void;
  /** Fallback pane `o`: flip `llm.fallback.localFirst` (ATO-2434). */
  onFallbackLocalFirstToggleRequested?(): void;
  /** `/llm fallback local-first on|off`: set `llm.fallback.localFirst`. */
  onFallbackLocalFirstSetRequested?(on: boolean): void;
  /** MCP tab: open detail view for a server by name. */
  onMcpDetailRequested?(serverName: string): void;
  /**
   * MCP tab: persist a new server from a JSON-paste payload. The
   * orchestrator validates + writes `<stateDir>/config.json`, emits
   * one of `mcp_add_validation_failed` / `mcp_add_failed` /
   * `mcp_add_succeeded`, and connects the new server live.
   */
  onMcpAddServerSubmit?(json: string): void;
  /**
   * MCP tab: remove an existing server by name from
   * `<stateDir>/config.json` and drop its live connection. Failures
   * fold into `mcp_remove_failed`.
   */
  onMcpRemoveServer?(name: string): void;
  /** MCP tab: stop + start one server live (config untouched). */
  onMcpRestartServer?(name: string): void;
  /** MCP tab: flip one server's `enabled` flag, persisted to config. */
  onMcpToggleServerEnabled?(name: string): void;
  /** `/mcp auth <name>` / `/mcp signout <name>`: browser sign-in of a remote server. */
  onMcpAuthRequested?(name: string, action: "signin" | "signout"): void;
  /** Providers tab: finish the add/configure wizard. */
  onProvidersWizardSubmit?(
    wizard: import("./providers/providers-wizard-state.js").ProvidersWizardState,
  ): void;
  /** Providers tab: abandon a running pre-save key check. */
  onProvidersWizardSubmitCancel?(): void;
  /** ATO-2013: look for Ollama / LM Studio / the Llama app running here. */
  onDetectLocalServers?(): Promise<
    readonly import("../llm/provider/presets/detect-local-servers.js").DetectedLocalServer[]
  >;
  /**
   * The first-run flow wrote config and is handing over to the agent.
   * The runtime is already up by then, so its provider registry has to
   * be reloaded — unlike the old startup gate, which ran before the
   * runtime existed and therefore never needed this.
   */
  onOnboardingFinished?(
    outcome: import("./onboarding/onboarding-state.js").OnboardingOutcome,
  ): void;
  /**
   * The first-run flow reached a screen. `step` is an `OnboardingStep`
   * name and `outcome` is set only on the terminal step — a closed
   * vocabulary, never anything the operator typed. Feeds the activation
   * funnel so a drop-off can be attributed to a screen.
   */
  onOnboardingStep?(step: string, outcome?: string): void;
  /**
   * The first-run import step asked for the run — always a write; the
   * flow has no dry-run screen. The answer comes back on the bus as
   * `onboarding_import_report` / `onboarding_import_failed`.
   */
  onOnboardingImportRequested?(
    plan: import("./onboarding/import-step.js").OnboardingImportPlan,
  ): void;
  /** Providers tab: remove a provider by id from config + registry. */
  onProvidersRemove?(id: string): void;
  /** Slash-command surface: enable a skill explicitly (`/skill enable <name>`). */
  onSkillEnableRequested?(name: string): void;
  /** Slash-command surface: disable a skill explicitly (`/skill disable <name>`). */
  onSkillDisableRequested?(name: string): void;
  /**
   * Fired by `/dump`: asks the orchestrator to collect the current TUI
   * state + recent session traces into a zip under `~/Documents`. The
   * orchestrator owns the async work and reports progress through the
   * event bus.
   */
  onDebugBundleExportRequested?(state: TuiState): void;
  /** `/report` or the help menu: open the issue-report popup. */
  onIssueReportRequested?(): void;
  /**
   * `/feedback` or Help › Talk to the team (ATO-1467): open the interview
   * form (`open`) or hide the rare invite for good (`never`).
   */
  onFeedbackRequested?(verb: "open" | "never", origin?: "menu"): void;
  /** A level was chosen: build the report from `state` and write the zip. */
  onIssueReportPickRequested?(level: IssueReportLevel, state: TuiState): void;
  /** The operator confirmed: file the prepared report on GitHub. */
  onIssueReportSendRequested?(): void;
  /** `i` / `l` on the confirm step: include the support id / log tail. */
  onIssueReportToggleRequested?(option: IssueReportToggle): void;
  /** The popup was dismissed; the orchestrator drops its prepared report. */
  onIssueReportCloseRequested?(): void;
  /** Telegram tab: refresh state mirror (token presence, owner, etc.). */
  onTelegramRefreshRequested?(): void;
  /**
   * Telegram tab: flip `enabled` from the current panel state. The
   * toggle uses `state.telegramPanel.enabled` as the source of truth;
   * use `onTelegramSetEnabledRequested` when the desired value is
   * known (e.g. slash command `/telegram enable`).
   */
  onTelegramToggleEnabledRequested?(): void | Promise<void>;
  /** Telegram tab: persist + reconcile to an explicit enabled value. */
  onTelegramSetEnabledRequested?(enabled: boolean): void | Promise<void>;
  /** Telegram tab: explicit restart (e.g. after backend hiccup). */
  onTelegramRestartRequested?(): void | Promise<void>;
  /** Telegram tab: submit the token from the modal buffer. */
  onTelegramTokenSubmitted?(buffer: string): void | Promise<void>;
  /** Telegram tab: clear the persisted token (back to `down`). */
  onTelegramClearTokenRequested?(): void | Promise<void>;
  /** Telegram tab: open a 5-minute pairing window claimed by a DM `/start <code>`. */
  onTelegramStartPairingRequested?(): void | Promise<void>;
  /** Telegram tab: cancel an active pairing window. */
  onTelegramCancelPairingRequested?(): void;
  /** Telegram tab: dismiss the pairing-result modal. */
  onTelegramDismissPairingResultRequested?(): void;
  /** Telegram tab: clear `ownerUserId` (the operator wants to re-pair). */
  onTelegramClearOwnerRequested?(): void | Promise<void>;
  /**
   * Telegram tab: drive the setup flow forward by one step (the
   * primary Enter-key CTA). Reads from the live channel + config so
   * repeated presses cannot skip a step or trigger a duplicate
   * pairing window. See `TuiTelegramOrchestrator.advanceConnect`.
   */
  onTelegramAdvanceConnectRequested?(): void | Promise<void>;
  /** Telegram tab: toggle the inline advanced controls. */
  onTelegramAdvancedToggleRequested?(): void;
  /** Privacy tab: toggle anonymous analytics + error reporting (live). */
  onAnalyticsToggleRequested?(): void | Promise<void>;
  /** Privacy tab: set analytics to an explicit value (slash-command path). */
  onAnalyticsSetEnabledRequested?(enabled: boolean): void | Promise<void>;
  /** Privacy tab: toggle offline mode through the agent's kill switch. */
  onOfflineToggleRequested?(): void | Promise<void>;
  /** Privacy tab: toggle Privacy Shield (masking before cloud models). */
  onPrivacyShieldToggleRequested?(): void | Promise<void>;
  /** ATO-2527: `n` in the Privacy tab flips hiding names with a local model. */
  onPrivacyNamesToggleRequested?(): void | Promise<void>;
  /** Privacy tab: re-read the persisted `analytics.enabled` snapshot. */
  onPrivacyRefreshRequested?(): void;
  /** Integrations tab: re-read credential presence + live server state. */
  onIntegrationsRefreshRequested?(): void;
  /** Integrations tab: persist one credential field to `<stateDir>/.env`. */
  onIntegrationFieldSaveRequested?(
    integrationId: string,
    fieldKey: string,
    value: string,
  ): void | Promise<void>;
  /** Integrations tab: clear one credential field. */
  onIntegrationFieldClearRequested?(
    integrationId: string,
    fieldKey: string,
  ): void | Promise<void>;
  /** Integrations tab: flip a boolean field (a channel's kill switch). */
  onIntegrationFieldToggleRequested?(
    integrationId: string,
    fieldKey: string,
  ): void | Promise<void>;
  /** Integrations tab: run a descriptor action (pair, restart). */
  onIntegrationActionRequested?(
    integrationId: string,
    actionId: string,
  ): void | Promise<void>;
  /** Swarm tab: re-read every bot's config + live state. */
  onSwarmRefreshRequested?(): void;
  /** Swarm tab: add a bot from the wizard. */
  onSwarmAddRequested?(input: {
    kind: "telegram" | "discord";
    label: string;
    role: string;
    token: string;
    ownerUserId: string;
  }): void | Promise<void>;
  /** Swarm tab: save one field of a unit (label, role, owner, token). */
  onSwarmFieldSaveRequested?(
    unitId: string,
    field: "label" | "role" | "owner" | "token",
    value: string,
  ): void | Promise<void>;
  /** Swarm tab: flip a unit's kill switch. */
  onSwarmToggleRequested?(unitId: string): void | Promise<void>;
  /** Swarm tab: remove a unit (stops it, forgets its token). */
  onSwarmRemoveRequested?(unitId: string): void | Promise<void>;
  /** Swarm tab: open a Telegram pairing window on a unit. */
  onSwarmPairRequested?(unitId: string): void | Promise<void>;
  /** Swarm tab: restart a unit's channel. */
  onSwarmRestartRequested?(unitId: string): void | Promise<void>;
  /** Plugins tab: re-read installed plugins and their parts. */
  onPluginsRefreshRequested?(): void;
  /** Plugins tab: switch a whole plugin on or off. */
  onPluginToggleRequested?(name: string, enabled: boolean): void | Promise<void>;
  /** Plugins tab: switch one part (`skill:x`, `mcp:x`, `hook:Event`, `command:x`, `agent:x`). */
  onPluginPartToggleRequested?(name: string, partId: string, enabled: boolean): void | Promise<void>;
  /** Plugins tab: allow or stop the plugin's code (same as `plugin allow-code` / `deny-code`). */
  onPluginCodeTrustRequested?(name: string, allow: boolean): void | Promise<void>;
  /** Plugins tab: uninstall a plugin and delete its files (asked first). */
  onPluginRemoveRequested?(name: string): void | Promise<void>;
  /** Import tab: run a dry-run preview of the Hermes import. */
  onImportPreview?(form: ImportFormState): void;
  /** Import tab: execute the import (write sessions / tasks / secrets). */
  onImportExecute?(form: ImportFormState): void;
  /** Import tab: the "what I learned about you" step (ATO-1627). */
  onImportFacts?(cmd: import("./import/import-facts-runner.js").ImportFactsCommand): void;
  /** Startup self-update: user accepted the offer — run `install.sh`. */
  onUpdateConfirmed?(): void;
  /** Startup folder trust question answered (ATO-298). */
  onProjectTrustAnswered?(answer: "trust" | "decline"): void;
  /** Startup last-resort fallback question answered (ATO-1461). */
  onAppendLocalAnswered?(answer: "keep" | "off"): void;
  /** The post-reply offer line was answered (ATO-4569, ATO-4570). */
  onPostReplyOfferAnswered?(
    answer: import("./post-reply-offer/post-reply-offer-state.js").PostReplyOfferAnswer,
    cadence?: import("../runtime/offers/index.js").RepeatCadence,
    hour?: number,
  ): void;
  /** Self-update settled: user pressed a key to re-exec the new binary. */
  onUpdateRestart?(): void;
  /**
   * Ctrl+N / `/window`: open a new OS terminal window running a fresh
   * `atomic-agent tui` in the same working directory.
   */
  onNewWindowRequested?(): void;
  /**
   * An `[open <host>]` chip under a chat message: open `url` — always a
   * normalised http(s) URL by the time it gets here — in the OS default
   * browser. A callback rather than an in-component spawn so the chip
   * stays presentational and the failure report can travel the bus as a
   * system message.
   */
  onOpenUrlRequested?(url: string): void;
  /**
   * An `[open in browser]` chip for a local `.html` page a message names
   * (ATO-1139): open the absolute `path` in the OS default browser.
   */
  onOpenLocalFileRequested?(path: string): void;
  /**
   * A built-in slash command ran (ATO-1465): count it as `ui_action`.
   * `action` is the command name only (`/report`), never its arguments.
   */
  onUiAction?(action: string, via: import("../analytics/index.js").UiActionVia): void;
  /**
   * ATO-4566: the empty chat drew its starter suggestions. Counted as
   * `starter_suggestion_shown`, no properties: never the folder or the text.
   */
  onStarterSuggestionsShown?(): void;
}

export interface TuiAppProps {
  session: TuiSessionInfo;
  bus: TuiEventBus;
  callbacks: TuiAppCallbacks;
  maxVisibleRows?: number;
  /** Optional initial debug tab / mode (e.g. after managed-mode wizard). */
  initialLayout?: InitialTuiLayoutOptions;
  /**
   * Decoded terminal mouse reports. `tui-command.ts` always passes it,
   * whatever `tui.mouse` says at startup: whether reports actually flow
   * is decided upstream by the tracking controller, which `/mouse
   * on|off` flips live, and this prop is fixed at mount. Omitted only in
   * tests, where the app is keyboard-only and every clickable surface
   * simply never fires.
   */
  mouse?: MouseSource;
  /**
   * Self-report channel for the herdr agent runtime. `tui-command.ts`
   * creates it when the herdr env markers are present and holds on to
   * it so the release call survives exit paths that never unmount the
   * tree; null (and in tests, omitted) everywhere else.
   */
  herdrReporter?: HerdrReporter | null;
}

const DEFAULT_MAX_VISIBLE_ROWS = 14;
const CTRL_C_WINDOW_MS = 1500;
/**
 * How long a `ctrl+g` leader waits for its chord before disarming itself.
 * The same window as Ctrl+C on purpose — both are "you started a two-key
 * gesture, finish it" timers, and an armed leader is not free to leave
 * pending: it unfocuses the editor and eats the next keystroke.
 */
const MENU_LEADER_WINDOW_MS = CTRL_C_WINDOW_MS;
/**
 * Vim NORMAL (ATO-662): a bare Esc does nothing, two inside this window
 * clear the draft into prompt history. The same "finish the two-key
 * gesture" window as Ctrl+C.
 */
const VIM_ESC_ESC_WINDOW_MS = CTRL_C_WINDOW_MS;
/** Left gutter of the whole app frame — see the root `paddingLeft`. */
const ROOT_PADDING_COLUMNS = 2;

/**
 * Rows the chat transcript moves per wheel notch. Three keeps a flick
 * of the wheel useful on a long transcript without overshooting the
 * reply the operator is reading; the keyboard's own ±2 arrow scroll is
 * deliberately finer.
 */
const WHEEL_SCROLL_LINES = 3;

/**
 * Rotating placeholder pool shown in the prompt's empty state. Phrasing
 * intentionally nudges the operator toward concrete actions the agent
 * can execute locally — file ops, browser automation, codebase Q&A —
 * rather than open-ended chat.
 */
/**
 * Stands in for the rotating pool when the field has one specific
 * thing to say. A module-level constant so its identity is stable and
 * the rotation effect does not resubscribe on every render.
 */
const NO_ROTATION: readonly string[] = [];

const PROMPT_PLACEHOLDERS: readonly string[] = [
  "Type a message or `/` for commands…",
  "Ask anything about your codebase…",
  "Try `/help` to see all commands",
  "What are you working on today?",
  "Inspect a file, run a search, draft a fix…",
];

/** A host with no background search index: nothing to wait for (ATO-1659). */
const noSearchStatusSubscribe = (): (() => void) => () => {};
const noSearchStatusVersion = (): number => 0;

export function TuiApp({
  session,
  bus,
  callbacks: hostCallbacks,
  maxVisibleRows = DEFAULT_MAX_VISIBLE_ROWS,
  initialLayout,
  mouse,
  herdrReporter = null,
}: TuiAppProps): ReactElement {
  const [state, dispatch] = useReducer(
    reduceTuiState,
    { session, initialLayout },
    (init) =>
      createInitialTuiState(
        init.session,
        DEFAULT_RING_BUFFER_SIZE,
        init.initialLayout,
      ),
  );
  const app = useApp();
  // ATO-4756: navigation counted as `ui_action`. Every `ui_action` the
  // host is handed (a slash command too) marks the current key or click
  // as counted, so the tab change it causes is not sent a second time.
  const navTracker = useRef<NavUiActionTracker | null>(null);
  navTracker.current ??= createNavUiActionTracker();
  const callbacks = useMemo<TuiAppCallbacks>(
    () => ({
      ...hostCallbacks,
      onUiAction: (action, via) => {
        navTracker.current?.noteActed();
        hostCallbacks.onUiAction?.(action, via);
      },
    }),
    [hostCallbacks],
  );
  const reportNavAct = useCallback(
    (action: string | null, via: UiActionVia) => {
      if (action === null) return;
      try {
        callbacks.onUiAction?.(action, via);
      } catch {
        // Analytics must never get in the way of navigation.
      }
    },
    [callbacks],
  );
  const navSurface = tabAction(state.uiMode, state.activeTab);
  const lastNavSurface = useRef(navSurface);
  useEffect(() => {
    if (navSurface === lastNavSurface.current) return;
    lastNavSurface.current = navSurface;
    if (navTracker.current?.acted()) {
      navTracker.current.consumeActed();
      return;
    }
    reportNavAct(navSurface, navTracker.current?.via() ?? "other");
  }, [navSurface, reportNavAct]);
  // Inside a herdr pane the label is ours to claim: report lifecycle
  // transitions as they happen and hand the label back on unmount.
  // Outside herdr the reporter prop is null and all of this is inert.
  // (Quit paths that skip the unmount are covered by the release call
  // in tui-command.ts, and `release()` is idempotent.)
  useEffect(() => {
    if (!herdrReporter) return;
    const report = deriveHerdrReport({
      status: state.status,
      pendingApproval: state.pendingApproval,
      planHandoff: state.planHandoff,
    });
    herdrReporter.report(report.state, report.message);
  }, [herdrReporter, state.status, state.pendingApproval, state.planHandoff]);
  useEffect(() => {
    if (!herdrReporter) return;
    return () => {
      herdrReporter.release();
    };
  }, [herdrReporter]);
  const [ctrlCArmed, setCtrlCArmed] = useState(false);
  const [menuLeaderArmed, setMenuLeaderArmed] = useState(false);
  const ctrlCTimer = useRef<NodeJS.Timeout | null>(null);
  const menuLeaderTimer = useRef<NodeJS.Timeout | null>(null);
  const registryRef = useRef<MouseTargetRegistry | null>(null);
  registryRef.current ??= new MouseTargetRegistry();
  const registry = registryRef.current;
  // Click handlers run outside React's render pass, so they read state
  // through a ref rather than a closure that may be a frame stale.
  const stateRef = useRef(state);
  stateRef.current = state;
  /**
   * The task count last written to the config, so a step can be based on
   * it without waiting for a render. Follows the reducer back to `null`
   * when the selection retires, which is the one place it is allowed to
   * be reset from outside this file.
   */
  const selectedPairsRef = useRef<number | null>(null);
  if (state.contextPanelPairsDraft === null) selectedPairsRef.current = null;
  const getState = useCallback(() => stateRef.current, []);

  useEffect(() => bus.subscribe(dispatch), [bus]);

  useEffect(() => {
    if (!mouse) return;
    // The registry is the only place that knows whether a press landed
    // on anything, so the selection-intent detector sits right behind
    // it: an unclaimed press followed by held motion is a drag over
    // dead content, and the host answers by pausing mouse reporting so
    // the terminal's own selection takes over (`drag-intent.ts`).
    const dragIntent = createDragIntentTracker(() => {
      callbacks.onSelectionDragIntent?.();
    });
    return mouse.subscribe((event) => {
      if (event.kind === "press") navTracker.current?.noteInput("click");
      dragIntent.observe(event, registry.dispatch(event));
    });
  }, [mouse, registry, callbacks]);

  useEffect(() => {
    callbacks.onProvidersTabRefresh?.();
  }, [callbacks]);

  useEffect(() => {
    if (state.status === "quitting") {
      callbacks.onQuit();
      app.exit();
    }
  }, [state.status, callbacks, app]);

  // One terminal ping per finished turn, for the operator who went to
  // do something else. Keyed on the run-history length rather than on
  // `status`: the entry is the record of the ending, it carries the
  // outcome and the duration the decision needs, and a length that only
  // grows cannot fire twice for one turn the way a status that flips
  // back and forth can.
  // Read once per mount. The knob is not something an operator flips
  // mid-turn, and re-reading it on every render would put a config load
  // in the render path of the hottest component in the app.
  const notify = useMemo<TuiNotifyConfig>(() => {
    try {
      return getConfig().tui.notify;
    } catch {
      // A TUI that cannot read its config still has to draw. Silence is
      // the safe answer for a notifier.
      return { enabled: false, minDurationMs: 0 };
    }
  }, []);
  const notifiedRunsRef = useRef(0);
  useEffect(() => {
    const entry = state.runHistory[state.runHistory.length - 1];
    if (!entry || state.runHistory.length <= notifiedRunsRef.current) {
      notifiedRunsRef.current = state.runHistory.length;
      return;
    }
    notifiedRunsRef.current = state.runHistory.length;
    // Phone push (ATO-1129) has its own switch, `notifications.push`, and
    // the same "long or failed" rule; it needs no TTY.
    const push = readReadyPush();
    if (
      push &&
      shouldNotify({
        outcome: entry.outcome,
        durationMs: entry.durationMs,
        minDurationMs: notify.minDurationMs,
      })
    ) {
      pushTurnEnd(push, {
        outcome: entry.outcome,
        reason: entry.reason,
        stepCount: entry.stepCount,
        durationMs: entry.durationMs,
        messages: state.messages,
        workingDirName: session.workingDir.split("/").filter(Boolean).pop(),
      });
    }
    if (!notify.enabled) return;
    // Escapes belong in a terminal. Piped or redirected stderr gets the
    // bytes as content, which is how a log file ends up with a bell in
    // it — and how a test run ends up ringing the developer's terminal.
    // The same gate covers the desktop notifier: a headless run has no
    // operator to interrupt.
    if (!process.stderr.isTTY) return;
    if (
      !shouldNotify({
        outcome: entry.outcome,
        durationMs: entry.durationMs,
        minDurationMs: notify.minDurationMs,
      })
    ) {
      return;
    }
    const note = formatTurnNotification({
      outcome: entry.outcome,
      reason: entry.reason,
      stepCount: entry.stepCount,
      durationMs: entry.durationMs,
      workingDirName: session.workingDir.split("/").filter(Boolean).pop(),
    });
    // stderr, not Ink's stdout: an out-of-band escape inside a frame
    // survives the next repaint as garbage. See `terminal-notify.ts`.
    emitTerminalNotification((chunk) => process.stderr.write(chunk), note);
    // And the OS, because the terminal sequence reaches nobody on the
    // default macOS terminal — the first field report of this feature
    // was "I have seen no notifications".
    raiseDesktopNotification(note);
  }, [state.runHistory, notify, session.workingDir]);

  // An approval left waiting pings the phone (ATO-1129), after the same
  // grace a finished turn gets; answering it first cancels the ping.
  const waitingApprovalId = state.pendingApproval?.approvalId ?? null;
  const waitingApprovalTool = state.pendingApproval?.tool ?? null;
  useEffect(() => {
    if (waitingApprovalId === null || waitingApprovalTool === null) return;
    if (!readReadyPush()) return;
    return schedulePushForApproval(waitingApprovalTool, notify.minDurationMs);
  }, [waitingApprovalId, waitingApprovalTool, notify.minDurationMs]);

  // ATO-4568: the same wait raises the terminal and OS note, on the
  // turn-end switch (`tui.notify.enabled`) and its TTY gate; answering
  // the prompt first cancels it. See `approval-notify.ts`.
  useApprovalNotification({
    approval: state.pendingApproval,
    notify,
    workingDir: session.workingDir,
  });

  useEffect(() => {
    if (state.uiMode === "debug" && state.activeTab === "tasks") {
      callbacks.onTasksAutoRefreshStart?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    callbacks.onSkillsRefreshRequested?.();
  }, [state.session.sessionId, state.slashPaletteOpen, callbacks.onSkillsRefreshRequested]);

  useEffect(() => {
    if (state.uiMode === "debug" && state.activeTab === "skills") {
      callbacks.onSkillsAutoRefreshStart?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    if (state.uiMode === "debug" && state.activeTab === "memory") {
      callbacks.onMemoryAutoRefreshStart?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    if (state.uiMode === "debug" && state.activeTab === "mcp") {
      callbacks.onMcpAutoRefreshStart?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    if (state.uiMode === "debug" && state.activeTab === "privacy") {
      callbacks.onPrivacyRefreshRequested?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    if (state.uiMode === "debug" && state.activeTab === "integrations") {
      callbacks.onIntegrationsRefreshRequested?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    if (state.uiMode === "debug" && state.activeTab === "swarm") {
      callbacks.onSwarmRefreshRequested?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    if (state.uiMode === "debug" && state.activeTab === "plugins") {
      callbacks.onPluginsRefreshRequested?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    if (
      state.uiMode === "debug" &&
      (state.activeTab === "providers" || state.activeTab === "llm")
    ) {
      callbacks.onProvidersTabRefresh?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    if (
      state.uiMode === "debug" &&
      (state.activeTab === "models" || state.activeTab === "llm")
    ) {
      callbacks.onLocalModelsAutoRefreshStart?.();
    }
  }, [state.uiMode, state.activeTab, callbacks]);

  // The composer's switches read the local-models slice, but only the
  // Models/LLM tab's loop refreshes it — without this a fresh boot's
  // model switch would list nothing but the download deep link even
  // with models on disk. One shot per open keeps the popup truthful
  // from anywhere; until the snapshot lands the rows selector shows a
  // loading row instead (`composer-switch-rows.ts`).
  const composerSwitchOpen = state.composerSwitch !== null;
  useEffect(() => {
    if (composerSwitchOpen) callbacks.onLocalModelsRefreshRequested?.();
  }, [composerSwitchOpen, callbacks]);

  const composerCatalogProvider = state.composerSwitch?.kind === "workers"
    ? state.providersPanel.runMode?.workerProviderId
    : state.composerSwitch?.kind === "model" ? state.providersPanel.runMode?.orchestratorProviderId : null;
  useEffect(() => {
    if (composerCatalogProvider) callbacks.onProvidersInlineModelsEnsureRequested?.(composerCatalogProvider);
  }, [composerCatalogProvider, callbacks]);

  // Same problem one screen earlier. The composer's model control has
  // to be able to say `download model` on a local route without the
  // operator opening anything first, and that answer is in the
  // local-models snapshot — which, before this, nothing on the home
  // screen fetched. One shot, gated on the snapshot being absent, so a
  // boot with weights on disk never shows the call to action and a boot
  // without them shows it as soon as the first refresh lands.
  const localRouteWithoutSnapshot =
    state.localModelsPanel.lastRefreshedAt === null &&
    (selectComposerBackend(state) === "local" ||
      // Fusion's workers are the local route's models: the switch row
      // and the pre-flight need the same snapshot.
      selectComposerBackend(state) === "fusion");
  useEffect(() => {
    if (localRouteWithoutSnapshot) callbacks.onLocalModelsRefreshRequested?.();
  }, [localRouteWithoutSnapshot, callbacks]);

  useEffect(() => {
    const onLogsTab =
      state.uiMode === "debug" && state.activeTab === "llm-logs";
    if (onLogsTab) {
      callbacks.onLocalLlmLogsAutoRefreshStart?.();
      return () => callbacks.onLocalLlmLogsAutoRefreshStop?.();
    }
    return;
  }, [state.uiMode, state.activeTab, callbacks]);

  useEffect(() => {
    if (!ctrlCArmed) return;
    ctrlCTimer.current = setTimeout(
      () => setCtrlCArmed(false),
      CTRL_C_WINDOW_MS,
    );
    return () => {
      if (ctrlCTimer.current) clearTimeout(ctrlCTimer.current);
    };
  }, [ctrlCArmed]);

  // A leader that is never followed by a chord must not stay armed: it
  // holds the editor unfocused and swallows whatever is typed next.
  useEffect(() => {
    if (!menuLeaderArmed) return;
    menuLeaderTimer.current = setTimeout(
      () => setMenuLeaderArmed(false),
      MENU_LEADER_WINDOW_MS,
    );
    return () => {
      if (menuLeaderTimer.current) clearTimeout(menuLeaderTimer.current);
    };
  }, [menuLeaderArmed]);

  const tasksTabActive =
    state.uiMode === "debug" && state.activeTab === "tasks";
  const skillsTabActive =
    state.uiMode === "debug" && state.activeTab === "skills";
  const memoryTabActive =
    state.uiMode === "debug" && state.activeTab === "memory";
  const mcpTabActive = state.uiMode === "debug" && state.activeTab === "mcp";
  const providersTabActive =
    state.uiMode === "debug" && state.activeTab === "providers";
  const localModelsTabActive =
    state.uiMode === "debug" && state.activeTab === "models";
  const llmTabActive = state.uiMode === "debug" && state.activeTab === "llm";
  const importTabActive =
    state.uiMode === "debug" && state.activeTab === "import";
  const privacyTabActive =
    state.uiMode === "debug" && state.activeTab === "privacy";
  const integrationsTabActive =
    state.uiMode === "debug" && state.activeTab === "integrations";
  const swarmTabActive =
    state.uiMode === "debug" && state.activeTab === "swarm";
  const pluginsTabActive =
    state.uiMode === "debug" && state.activeTab === "plugins";
  const terminalSize = useTerminalSize();
  const sidebarVisible = selectRailVisible(state, terminalSize);
  // The `»` restore control is offered only while the fold is the
  // operator's own choice AND the terminal could seat the rail: when
  // the size gate is what hid it, a click could restore nothing.
  const sidebarRestorable =
    state.uiMode === "chat" &&
    state.sidebarCollapsed &&
    isSidebarVisible(terminalSize.columns, terminalSize.rows);
  // The rail takes a share of the terminal rather than a flat 30
  // columns, and its two panes get a row budget cut from the terminal
  // height — Ink 7 overlaps rather than clips an over-tall frame, so
  // an unbudgeted rail garbles short windows. A window too short for
  // even one row per pane drops the rail entirely.
  const sidebarWidth = computeSidebarWidth(terminalSize.columns);
  const sidebarRows = computeSidebarRowBudget(terminalSize.rows);
  // Columns left for the main column once the frame gutter and the
  // right rail have taken their cut — what the one-row hint strip has
  // to fit inside.
  const mainColumnWidth = computeMainColumnWidth(
    terminalSize.columns,
    sidebarVisible,
  );
  // Rows the strip may spend before it goes back to deleting hints, and
  // the rows it actually takes. `selectHintRows` re-runs the same pure
  // packing the strip itself will run, off the same state and the same
  // width, so the height budgeted here and the height painted below
  // cannot drift — see `select-chrome-rows.ts`.
  const hintRowBudget = computeHintRowBudget(terminalSize.rows);
  const extraChromeRows = selectExtraChromeRows(state, terminalSize);
  // The bar's shape and height, decided once. `PromptMetaBar` clamps its
  // render to the same plan, `ComposerSlot` reserves it, and the chat
  // viewport has already given up the surplus through
  // `selectExtraChromeRows` — all three off this one computation, so
  // none of them can disagree about how tall the composer is.
  const metaBarFit = selectMetaBarFit(state, terminalSize);
  const metaBarRows = selectMetaBarRows(state, terminalSize);
  const sidebarFocused = sidebarVisible && state.chatFocus === "sidebar";
  /**
   * The composer belongs to the Run screen. Observe and Manage are for
   * watching and configuring, and a prompt sitting under a settings
   * panel invites a message nobody is going to read from there.
   *
   * The three exceptions are surfaces whose keyboard the composer owns
   * while they are open: the slash palette types into its buffer, and
   * the theme and session pickers are closed by the editor's own Esc.
   * `handleAppKey` explicitly declines Esc while the palette is open
   * (`!state.slashPaletteOpen`), so unmounting the composer under it
   * would leave the palette with no way out at all.
   */
  const composerVisible =
    state.uiMode === "chat" ||
    state.slashPaletteOpen ||
    state.themePickerOpen ||
    state.sessionPickerOpen ||
    Boolean(state.rewindPicker);

  /**
   * Live mirror of {@link composerVisible}. The unmounting editor keeps
   * the callbacks from its last render — the one where the composer was
   * still on screen — so a guard that closed over the boolean would read
   * `true` exactly when it matters. The ref's identity is stable, so the
   * stale closure reads the current value through it. (Render-phase
   * write: derived from state, never written from an effect.)
   */
  const composerVisibleRef = useRef(true);
  composerVisibleRef.current = composerVisible;

  /**
   * Vim mode (ATO-662): the composer's editor keeps this in step so the
   * app's own Esc handling can tell the Esc vim spends (leaving INSERT,
   * dropping a half-typed command) from one it lets through.
   */
  const vimEscClaim = useRef(createVimEscClaim());
  /** When the last bare NORMAL-mode Esc landed, for the Esc Esc clear. */
  const vimLastEscAt = useRef<number | null>(null);

  const editorFocus =
    !state.menuOpen &&
    !state.contextPanelOpen &&
    // The right-click menu owns the NEXT keystroke (it closes the menu,
    // `handleAppKey`), so the editor stands down for it — otherwise Esc
    // would clear the draft on its way to closing the menu.
    state.contextMenu === null &&
    // A route switch owns ↑↓ / ←→ / Enter while it is up; the editor
    // keeping focus would act on the same keystroke a second time.
    state.composerSwitch === null &&
    // The two confirm ladders own every key they see — `handleAppKey`
    // returns true for anything while either is up. That is not enough
    // on its own: the app handler and the chat editor are independent
    // `useInput` subscriptions and returning true does not stop the
    // second one, so the ladder's keystrokes were also landing in the
    // draft behind it. Typing the uninstall confirmation left the word
    // in the composer, and Esc closed the ladder *and* fell through to
    // the editor's idle branch, opening the operator menu in the same
    // press. They are named here, which is the only thing that actually
    // stands the editor down.
    //
    // The coding-mode menu is deliberately NOT in this list: it closes
    // on any unrecognised key and lets that key through, so an operator
    // who opened it mid-sentence keeps typing. Unfocusing the editor
    // there would swallow the letter that closed it. The keys the menu
    // does act on are claimed instead (`composerClaimKey`).
    !state.uninstall &&
    !state.sessionDelete &&
    // The issue-report popup is modal in the same sense as the ladders.
    !state.issueReport &&
    !menuLeaderArmed &&
    // An approval prompt no longer takes the keyboard away: the
    // operator answers the agent in the same field they always type in,
    // and `approvalHotkey` decides per keystroke whether it is a
    // decision or text. The one exception is the prompt's own target
    // field, which owns input while it is open, and a secret's masked
    // field (ATO-2486), which owns it the same way.
    state.approvalPathDraft === null &&
    !isShellSecretRequest(state.pendingApproval) &&
    // The update offer claims y / n / Esc; keep the editor unfocused so
    // those keystrokes never leak into the input buffer. The post-update
    // "press any key to restart" prompt claims every key for the same reason.
    !state.updatePrompt &&
    state.updateStatus !== "done" &&
    // The folder trust question claims y / n / Esc the same way (ATO-1481).
    state.projectTrustPrompt === null &&
    // The last-resort fallback question (ATO-1461) does not: it answers
    // to chords only, so the editor keeps focus and typing stays text
    // (ATO-2760, `appendLocalHotkey`).
    // When the slash-command palette is open the editor must hold focus
    // regardless of the active debug tab so the operator can type the
    // command and drive ↑↓ / tab / enter selection. Panels that open the
    // palette explicitly (e.g. the LLM tab via `/`) rely on this.
    (state.slashPaletteOpen ||
      (!tasksTabActive &&
        !skillsTabActive &&
        !memoryTabActive &&
        !mcpTabActive &&
        !providersTabActive &&
        !llmTabActive &&
        !importTabActive &&
        !privacyTabActive &&
        !integrationsTabActive &&
        !swarmTabActive &&
        !pluginsTabActive &&
        !sidebarFocused &&
        !(
          localModelsTabActive &&
          (state.localModelsPanel.pull !== null ||
            state.localModelsPanel.mode === "backendUpdate" ||
            // The Hugging Face reference editor is a real text field on
            // this tab; two focused editors would both take the
            // keystroke and the repo name would land in the chat draft.
            state.localModelsPanel.mode === "hfRef" ||
            state.localModelsPanel.mode === "hfPick" ||
            // ATO-2504: the models folder path is typed into one too.
            state.localModelsPanel.mode === "modelsDir" ||
            state.localModelsPanel.removeConfirmId !== null)
        )));

  // When the sidebar drops below the width or height threshold
  // (terminal resized smaller), focus must follow back to the editor so
  // Tab does not strand the operator on an invisible surface. The
  // dependency is the derived `sidebarVisible`, so every flip is
  // covered — the operator's own fold (`sidebarCollapsed`) included,
  // though the reducer already reclaims focus on that path itself.
  useEffect(() => {
    if (!sidebarVisible && state.chatFocus === "sidebar") {
      dispatch({ type: "chat_focus_set", focus: "editor" });
    }
  }, [sidebarVisible, state.chatFocus]);

  const activateMenuNode = useCallback(
    (node: MenuNode, via?: "menu" | "shortcut") => {
      // A node that carries a slash name is *run as that command*, so the
      // menu never grows a second dispatch path beside the slash handler.
      // `command` is the same door with an argument on it.
      const line = node.command ?? (node.slash ? `/${node.slash.name}` : null);
      if (line !== null) {
        runSlashCommand(line, state, dispatch, callbacks, "menu");
        return;
      }
      // ATO-4756: a node with no slash command is counted as itself; the
      // tab change it causes is then not counted again.
      reportNavAct(menuNodeAction(node.id), via === "shortcut" ? "shortcut" : "menu");
      if (node.kind === "place") {
        if (node.tab) {
          dispatch({ type: "ui_mode_set", mode: "debug" });
          dispatch({ type: "tab_changed", tab: node.tab });
        } else {
          dispatch({ type: "ui_mode_set", mode: "chat" });
        }
      }
    },
    [state, callbacks, reportNavAct],
  );

  const activateComposerSwitch = useCallback(
    (row: ComposerSwitchRow) => {
      // ATO-4756: a backend picked in the composer switch.
      if (row.intent.kind === "backend" && !row.disabled) {
        reportNavAct(backendAction(row.intent.backend), navTracker.current?.via() ?? "other");
      }
      runComposerSwitchRow(row, state, dispatch, callbacks);
    },
    [state, callbacks, reportNavAct],
  );

  /**
   * Routes a key to whichever Observe / Manage panel is on screen.
   * Returns `null` when no panel owns the surface (chat mode), `true` /
   * `false` for handled / declined. Shared by the keyboard hook and the
   * mouse wheel, so a wheel notch means exactly what an arrow key means
   * on every panel — including the clamping each panel does itself.
   */
  const routePanelKey = (input: string, key: Key): boolean | null => {
    const ctx = { state, dispatch, callbacks };
    if (tasksTabActive) return handleTasksTabKey(input, key, ctx);
    if (skillsTabActive) return handleSkillsTabKey(input, key, ctx);
    if (memoryTabActive) return handleMemoryTabKey(input, key, ctx);
    if (mcpTabActive) return handleMcpTabKey(input, key, ctx);
    if (providersTabActive) return handleProvidersTabKey(input, key, ctx);
    if (llmTabActive) return handleLlmPanelKey(input, key, ctx);
    if (localModelsTabActive) return handleLocalModelsTabKey(input, key, ctx);
    if (importTabActive) return handleImportTabKey(input, key, ctx);
    if (privacyTabActive) return handlePrivacyTabKey(input, key, ctx);
    if (integrationsTabActive) {
      return handleIntegrationsTabKey(input, key, ctx);
    }
    if (swarmTabActive) return handleSwarmTabKey(input, key, ctx);
    if (pluginsTabActive) return handlePluginsTabKey(input, key, ctx);
    return null;
  };

  // While a modal or confirm owns the keyboard it owns the mouse too:
  // raising the floor stops a click from reaching the list rendered
  // behind it. Same predicate the key layer gates on.
  const modalOwnsInput =
    state.menuOpen ||
    state.contextPanelOpen ||
    state.composerSwitch !== null ||
    Boolean(state.uninstall) ||
    Boolean(state.sessionDelete) ||
    state.issueReport !== null ||
    state.codingModeMenu !== null ||
    Boolean(state.pendingApproval) ||
    Boolean(state.updatePrompt) ||
    state.updateStatus === "done" ||
    state.sessionPickerOpen ||
    Boolean(state.rewindPicker) ||
    state.themePickerOpen ||
    state.slashPaletteOpen ||
    isPanelModalOpen(state);
  // The context menu sits on its OWN rung above the modal floor, and is
  // deliberately absent from `modalOwnsInput`: joining it would collapse
  // the composer to one line (`composerMaxEditorLines`), shifting the
  // very cell the menu is anchored to — and the selection it acts on —
  // out from under the popup.
  const contextMenuOpen = state.contextMenu !== null;
  useEffect(() => {
    registry.setMinLayer(
      contextMenuOpen
        ? MOUSE_LAYER_CONTEXT_MENU
        : modalOwnsInput
          ? MOUSE_LAYER_MODAL
          : MOUSE_LAYER_BASE,
    );
  }, [registry, modalOwnsInput, contextMenuOpen]);

  /**
   * Whole-viewport wheel target. Scrolling over the chat moves the
   * transcript; over a panel it walks that panel's cursor. Registered
   * at the base layer and covering everything, so it only ever fires
   * for events no smaller target claimed.
   */
  const contentMouseRef = useRef<DOMElement | null>(null);
  const wheelHandler = (hit: MouseHit): boolean => {
    if (hit.event.kind !== "wheel" || !hit.event.wheel) return false;
    const direction = hit.event.wheel;
    if (state.uiMode === "chat") {
      dispatch({
        type: "chat_scrolled",
        delta: direction === "up" ? WHEEL_SCROLL_LINES : -WHEEL_SCROLL_LINES,
      });
      return true;
    }
    return routePanelKey("", arrowKey(direction)) === true;
  };
  // TuiApp renders the provider, so it cannot consume the context hook
  // itself — it registers on the registry it owns. The handler is read
  // through a ref so the subscription survives every re-render.
  const wheelHandlerRef = useRef(wheelHandler);
  wheelHandlerRef.current = wheelHandler;
  useEffect(
    () =>
      registry.register({
        ref: contentMouseRef,
        layer: MOUSE_LAYER_BASE,
        handler: (hit) => wheelHandlerRef.current(hit),
      }),
    [registry],
  );

  /**
   * The menu's backdrop. Registered on the same root box as the wheel
   * target but at the modal layer, so it is eligible exactly while the
   * menu owns input — and, being the largest box on that layer, it is
   * sorted last: every target inside the popup gets the event first.
   * That ordering is what makes "click outside to close" safe to state
   * as one rule instead of a list of exceptions.
   */
  const menuBackdropHandler = (hit: MouseHit): boolean => {
    const open =
      state.menuOpen ||
      state.contextPanelOpen ||
      state.composerSwitch !== null ||
      state.codingModeMenu !== null ||
      state.issueReport !== null ||
      Boolean(state.uninstall) ||
      Boolean(state.sessionDelete) ||
      state.themePickerOpen ||
      state.sessionPickerOpen ||
      Boolean(state.rewindPicker) ||
      state.slashPaletteOpen;
    if (!open) return false;
    if (hit.event.kind === "wheel") return true;
    if (!isPrimaryPress(hit.event)) return false;
    // A modal's own targets register in an effect that flushes a frame
    // after it first paints. In that window the backdrop is the only
    // eligible target, so a second click arriving fast — a double-click
    // on the rail's `[x]`, or an impatient one on `☰ Menu` — would be
    // read as "clicked outside" and dismiss the surface that just
    // opened. Ignore presses until the modal has had that frame.
    if (Date.now() - modalOpenedAtRef.current < MODAL_CLICK_GRACE_MS) {
      return true;
    }
    // Clicking away from a destructive confirmation cancels it — the
    // same dismissal the menu gets, and the safe outcome either way.
    // A click outside is a cancel, which is the safe direction on every
    // surface in this chain — including the uninstall ladder, where it
    // is the same answer Esc gives.
    const dismissal = resolveBackdropDismissal(state);
    if (!dismissal) return false;
    // The theme picker previews live, so cancelling it is two steps:
    // put the palette back before closing, exactly as Esc does. Doing
    // it here rather than in the reducer keeps the swap where every
    // other theme swap already lives — `setActiveTheme` is a module
    // singleton, not state.
    if (
      backdropRevertsThemePreview(state) &&
      isThemeName(state.themePickerOriginal)
    ) {
      setActiveTheme(THEMES[state.themePickerOriginal]);
    }
    dispatch(dismissal);
    return true;
  };
  // Stamped when a backdrop-owning surface opens; read by the handler
  // above. A ref rather than state: it must not trigger a render.
  const modalOpenedAtRef = useRef(0);
  const backdropOwner =
    state.menuOpen ||
    state.contextPanelOpen ||
    state.composerSwitch !== null ||
    state.codingModeMenu !== null ||
    state.issueReport !== null ||
    Boolean(state.uninstall) ||
    Boolean(state.sessionDelete) ||
    state.themePickerOpen ||
    state.sessionPickerOpen ||
    Boolean(state.rewindPicker) ||
    state.slashPaletteOpen;
  useEffect(() => {
    if (backdropOwner) modalOpenedAtRef.current = Date.now();
  }, [backdropOwner]);
  const menuBackdropRef = useRef(menuBackdropHandler);
  menuBackdropRef.current = menuBackdropHandler;
  useEffect(
    () =>
      registry.register({
        ref: contentMouseRef,
        layer: MOUSE_LAYER_MODAL,
        handler: (hit) => menuBackdropRef.current(hit),
      }),
    [registry],
  );

  /**
   * The context menu's backdrop, one rung above the modal one so it is
   * the only fallthrough while the menu's floor is raised. Any press
   * outside the popup dismisses it — left, right or middle, because a
   * press elsewhere plainly means "not one of these verbs".
   *
   * No `MODAL_CLICK_GRACE_MS` here, unlike the operator menu's backdrop
   * above. The opening right-press cannot bounce off this handler: it
   * was claimed by the surface underneath before the menu existed, and
   * its release carries `button: "none"`. A press CAN outrun the popup
   * rows' registration (their targets mount in passive effects, one
   * scheduler hop after the frame), but a timestamp guard cannot cover
   * that hop: its stamp lands in the same passive flush the rows do, so
   * inside the window the guard reads a stale stamp and waves the press
   * through anyway — measured A/B with the guard in and out, identical
   * dismissal counts. All a grace achieves here is swallowing genuine
   * click-outside-to-close for its duration; the hop itself is one
   * macrotask, which only a test harness clicks inside.
   */
  const contextMenuBackdropHandler = (hit: MouseHit): boolean => {
    if (!state.contextMenu) return false;
    if (hit.event.kind === "wheel") return true;
    if (hit.event.kind !== "press") return false;
    dispatch({ type: "context_menu_closed" });
    return true;
  };
  const contextMenuBackdropRef = useRef(contextMenuBackdropHandler);
  contextMenuBackdropRef.current = contextMenuBackdropHandler;
  useEffect(
    () =>
      registry.register({
        ref: contentMouseRef,
        layer: MOUSE_LAYER_CONTEXT_MENU,
        handler: (hit) => contextMenuBackdropRef.current(hit),
      }),
    [registry],
  );

  /**
   * Leave plan mode and tell the agent to carry out what it just
   * proposed.
   *
   * Ordered deliberately: the mode changes *before* the message is sent,
   * because the runtime reads plan mode per tool call and a message that
   * arrived first would hit a turn whose first few calls were still
   * being refused.
   *
   * The message goes through `handleEditorSubmit` rather than straight
   * to `callbacks.onMessageSubmitted`, so it takes exactly the path a
   * typed message takes — history, the log echo, the busy/steer gate —
   * instead of a second submit path that has to be kept in step with it.
   */
  const executePlan = useCallback(
    (mode: CodingMode) => {
      dispatch({ type: "coding_mode_cycled", mode });
      handleEditorSubmit(
        EXECUTE_PLAN_MESSAGE,
        stateRef.current,
        dispatch,
        callbacks,
      );
    },
    [callbacks],
  );

  const dismissPlan = useCallback(
    () => dispatch({ type: "plan_handoff_dismissed" }),
    [],
  );

  useInput((input, key) => {
    navTracker.current?.noteInput("shortcut");
    const appHandled = handleAppKey(input, key, {
      vimClaimsEsc: state.vimMode && vimClaimsEsc(vimEscClaim.current),
      state,
      dispatch,
      callbacks,
      ctrlCArmed,
      setCtrlCArmed,
      sidebarVisible,
      menuLeaderArmed,
      setMenuLeaderArmed,
      activateMenuNode,
      onStepPairs: stepConversationPairs,
      activateComposerSwitch,
      onModelRingCycle: (direction) => cycleModelRing(state, dispatch, callbacks, undefined, direction),   // ATO-2169, ATO-2500
      onPlanExecute: executePlan,
      onPlanDismiss: dismissPlan,
    });
    if (appHandled) return;
    // While the slash-command palette is open, let the (now-focused)
    // editor's own input hook own every keystroke — typing, ↑↓ palette
    // navigation, tab completion, enter to run, esc to close. Routing to
    // a debug-tab panel here would re-interpret letters as hotkeys.
    if (state.slashPaletteOpen) return;
    const panelHandled = routePanelKey(input, key);
    if (panelHandled !== null) {
      handlePanelEscape(key, { panelHandled, editorFocus, dispatch });
      return;
    }
    // Esc back to Run, for the tabs that have no key layer of their own
    // (the Observe five: feed / world / reasoning / logs / llm logs).
    // `handlePanelEscape` above never sees their keys — it runs only
    // when a panel handler claimed something — and this used to be the
    // editor's job, through the `onEscape` it no longer has here.
    if (
      !composerVisible &&
      key.escape &&
      !isPanelModalOpen(state) &&
      state.uiMode === "debug"
    ) {
      dispatch({ type: "ui_mode_set", mode: "chat" });
    }
  });

  // The `@` file palette (ATO-665): composer-local, only on the Run
  // screen and never while the slash palette or a prompt owns the keys.
  const listMentionFiles = useMemo(
    () => (callbacks.listMentionFiles ? () => callbacks.listMentionFiles!() : undefined),
    [callbacks],
  );
  const mentions = useFileMentions({
    buffer: state.inputValue,
    enabled: state.uiMode === "chat" && !state.slashPaletteOpen && !state.pendingApproval,
    listFiles: listMentionFiles,
  });
  /** Complete the highlighted path; `false` when there was none. */
  const acceptMention = useCallback((): boolean => {
    if (!mentions.open) return false;
    const next = mentions.accept();
    if (next === null) return false;
    dispatch({ type: "input_changed", value: next });
    return true;
  }, [mentions]);

  const submit = useCallback(
    (buffer: string) => {
      // Same stale-subscription window as `onEditorChange`: an Enter
      // that arrives while the composer is leaving must not send.
      if (!composerVisibleRef.current) return;
      // Enter on an open `@` palette picks the path, like Tab; with no
      // match it falls through and sends.
      if (acceptMention()) return;
      handleEditorSubmit(buffer, state, dispatch, callbacks);
    },
    [state, callbacks, acceptMention],
  );

  /**
   * The composer's stop chip. Exactly the pair of calls the Esc branch
   * in `handleAppKey` makes — one abort path, whichever way it was
   * asked for. Maintenance can run between turns: stopping it must not
   * mark an idle chat as an aborted turn.
   */
  const onStopRun = useCallback(() => {
    callbacks.onAbort();
    if (state.status === "running" || state.status === "awaiting_approval") dispatch({ type: "abort_requested" });
  }, [callbacks, state.status]);

  const onEditorChange = useCallback(
    (next: string) => {
      // An editor that is unmounting keeps its `useInput` subscription
      // until the passive effect tears it down, one tick later — so the
      // composer leaving the screen still delivers the keystroke that
      // took the operator off the Run screen. Refuse edits whenever the
      // composer is not on screen: its buffer is not reachable then, and
      // a "/" seeded into it would open the slash palette over a panel
      // that owns that key itself.
      if (!composerVisibleRef.current) return;
      // An edit between two NORMAL Escs makes them two gestures (ATO-662).
      vimLastEscAt.current = null;
      dispatch({ type: "input_changed", value: next });
      const prefix = slashPrefix(next);
      if (prefix !== null) {
        dispatch({ type: "slash_palette_opened", query: prefix });
      } else if (state.slashPaletteOpen) {
        dispatch({ type: "slash_palette_closed" });
      }
    },
    [state.slashPaletteOpen],
  );

  // ATO-1153: with the picker open the composer's text searches it. The
  // picker, ↓ and Enter (`handleSessionPickerSubmit`) all read these rows,
  // so the cursor indexes the same list everywhere.
  const searchStatus = callbacks.sessionSearchStatus;
  // ATO-1659: re-render when a background index build finishes.
  useSyncExternalStore(
    searchStatus?.subscribe ?? noSearchStatusSubscribe,
    searchStatus?.version ?? noSearchStatusVersion,
  );
  const pickerSessions = visiblePickerSessions(state, callbacks.searchSessions);
  const pickerSearchQuery = pickerQuery(state);
  const pickerSearching =
    state.sessionPickerOpen &&
    (searchStatus?.building(state.sessionPickerList, pickerSearchQuery) ?? false);
  const pickerQueryRef = useRef(pickerSearchQuery);
  useEffect(() => {
    if (pickerQueryRef.current === pickerSearchQuery) return;
    pickerQueryRef.current = pickerSearchQuery;
    // A new query is a new list: start at its first match.
    if (state.sessionPickerOpen && state.sessionPickerCursor !== 0) {
      dispatch({ type: "session_picker_cursor_set", row: 0 });
    }
  }, [pickerSearchQuery, state.sessionPickerOpen, state.sessionPickerCursor]);

  /**
   * Vim NORMAL Esc Esc (ATO-662): true on the second of two Escs inside
   * the window; the first only starts it.
   */
  const secondVimEsc = (): boolean => {
    const now = Date.now();
    const last = vimLastEscAt.current;
    if (last === null || now - last > VIM_ESC_ESC_WINDOW_MS) {
      vimLastEscAt.current = now;
      return false;
    }
    vimLastEscAt.current = null;
    return true;
  };

  const onEscape = useCallback(() => {
    if (state.themePickerOpen) {
      // Cancel: revert the live-preview swap to the theme active on open.
      if (isThemeName(state.themePickerOriginal)) {
        setActiveTheme(THEMES[state.themePickerOriginal]);
      }
      dispatch({ type: "theme_picker_closed" });
      return;
    }
    if (state.sessionPickerOpen) {
      dispatch({ type: "session_picker_closed" });
      return;
    }
    if (state.rewindPicker) {
      dispatch({ type: "rewind_picker_closed" });
      return;
    }
    if (state.slashPaletteOpen) {
      dispatch({ type: "slash_palette_closed" });
      return;
    }
    if (mentions.open) {
      mentions.dismiss();
      return;
    }
    // Reached only with a draft in the buffer: an empty buffer means
    // Esc was claimed as `abort` before the editor ever saw it. Clearing
    // the draft hands the y / s / e / n keys back.
    // With vim on (ATO-662) this is a NORMAL Esc, and the NORMAL rule
    // holds here too: one Esc keeps the draft, Esc Esc stashes it.
    if (state.pendingApproval) {
      if (state.vimMode) {
        if (secondVimEsc()) dispatch({ type: "input_draft_stashed" });
        return;
      }
      if (state.inputValue.length > 0) {
        dispatch({ type: "input_changed", value: "" });
      }
      return;
    }
    // Esc with the chat scrolled away from the bottom snaps back to
    // the latest reply before doing anything else — avoids a confused
    // "why didn't my Esc abort?" when the operator left the scroll
    // pinned mid-history.
    if (state.chatScrollOffset > 0) {
      dispatch({ type: "chat_scroll_reset" });
      return;
    }
    // A debug panel is open: Esc is the way back to Run, exactly as the
    // hint strip advertises. The Observe tabs (Feed / World / Reasoning /
    // Logs / LLM logs) have no key layer of their own, so `handlePanelEscape`
    // never sees the keypress and the editor — which stays focused there so
    // the operator can keep typing while watching the feed — used to fall
    // through to the quit branch below and kill the agent instead.
    // Only while idle: with a turn in flight the running hint says
    // `[esc] abort`, and `handleAppKey` claims the key for exactly that —
    // navigating away at the same time would make one keypress do two
    // unrelated things.
    if (state.uiMode === "debug" && canAcceptMessage(state)) {
      dispatch({ type: "ui_mode_set", mode: "chat" });
      return;
    }
    // PRECEDENCE, decided rather than inherited from branch order: while
    // a turn is in flight abort wins and the draft is left alone — and
    // the abort itself is claimed by `handleAppKey`, on a subscription
    // that fires whether or not the editor is live, so keeping a copy of
    // the branch here would fire `onAbort` twice per keypress. Abort is
    // the destructive, time-critical action; a draft is cheap to keep —
    // one more Esc, this time idle, clears it. The running hint strip
    // says `abort, draft kept` whenever there is a draft (see
    // `hotkey-hint.tsx`).
    if (!canAcceptMessage(state)) return;
    // Vim NORMAL (ATO-662; INSERT's Esc never gets here, vim takes it).
    // A bare Esc is a no-op: vim users press it by reflex, and a reflex
    // must not throw away the draft or open the menu. Esc Esc clears the
    // draft, and parks it in prompt history so Up brings it back.
    if (state.vimMode) {
      if (!secondVimEsc()) return;
      callbacks.onPromptEnhanceCancel?.();
      dispatch({ type: "input_draft_stashed" });
      return;
    }
    // Idle: Esc never quits. Everywhere else in the TUI it means cancel /
    // back one level, so a single unannounced press killing the agent —
    // and the half-typed message with it — was a trap: no hint strip ever
    // advertised it, while Ctrl+C deliberately asks twice. Quitting stays
    // on Ctrl+C twice and `/quit`; Esc clears the draft first.
    // Idle Esc is also the cancel for a running `/enhance`: it never
    // reaches `onAbort`, so without this the rewrite kept running after
    // the draft it was for had been cleared.
    callbacks.onPromptEnhanceCancel?.();
    if (state.inputValue.length > 0) {
      dispatch({ type: "input_changed", value: "" });
      return;
    }
    // ATO-4564: "esc to pick another" while the starter model downloads.
    if (callbacks.onStarterPickAnother?.()) return;
    // Nothing left to cancel: Esc opens the menu. It is the LAST branch
    // on purpose — abort, close, back and clear-draft all outrank it, so
    // the key keeps every meaning it already had and gains one only when
    // it would otherwise have done nothing. The breadcrumb and the
    // rail's menu chip still open it from anywhere, including mid-turn.
    dispatch({ type: "menu_path_set", path: null });
    dispatch({ type: "menu_cursor_set", cursor: 0 });
    dispatch({ type: "menu_opened" });
  }, [state, callbacks, mentions]);

  /**
   * The composer's stand-down rule. Ink hands a keypress to every
   * subscription, so without this the same `y` would both answer the
   * prompt and type itself into the buffer. The coding-mode menu claims
   * its own ↑↓ / Enter / Esc the same way, so `/mode` cannot also walk
   * the input history or send the draft behind it.
   */
  const composerClaimKey = useCallback(
    (input: string, key: Key) =>
      approvalHotkey(
        state,
        input,
        key,
        state.vimMode && vimClaimsEsc(vimEscClaim.current),
      ) !== null ||
      appendLocalHotkey(state, input, key) !== null ||
      starterSuggestionKeyAction(state, input, key) !== null ||
      modelUpgradeHotkey(state, input, key) !== null ||
      postReplyOfferHotkey(state, input, key) !== null ||
      codingModeMenuOwnsKey(state, key),
    [state],
  );

  const onApprovalPathOpen = useCallback(() => {
    if (!state.pendingApproval?.redirectablePath) return;
    dispatch({
      type: "approval_path_edit_opened",
      path: state.pendingApproval.redirectablePath,
    });
  }, [state.pendingApproval]);

  const onApprovalPathSubmit = useCallback(
    (value: string) => {
      const request = state.pendingApproval;
      if (!request) return;
      const trimmed = value.trim();
      // An empty field is not a decision: keep the prompt up rather
      // than approving a write with no target.
      if (trimmed.length === 0) return;
      submitApprovalPath(request, trimmed, { dispatch, callbacks });
    },
    [state.pendingApproval, callbacks],
  );
  /**
   * Clicking the prompt takes the keyboard back from the rail. Without
   * this the caret moved but the arrow keys still walked the session
   * list, which is the behaviour of no other application anywhere.
   */
  const focusEditorFromClick = useCallback(() => {
    if (state.chatFocus === "editor") return;
    dispatch({ type: "chat_focus_set", focus: "editor" });
  }, [state.chatFocus]);

  // Tab in the editor is reserved for slash-palette completion. Section
  // / sub-tab cycling lives entirely in `handleAppKey` so the same key
  // press cannot be acted on twice (once globally, once here through a
  // stale `state` closure). The editor still consumes Tab without
  // inserting a literal tab character — see `multi-line-editor.tsx`.
  const onTab = useCallback(() => {
    if (acceptMention()) return;
    if (!state.slashPaletteOpen) return;
    const completions = filterSlashCommands(state.slashQuery, skillSlashCommands(state.skillsPanel));
    const chosen = completions[state.slashPaletteCursor];
    if (!chosen) return;
    dispatch({ type: "input_changed", value: `/${chosen.name} ` });
    dispatch({ type: "slash_palette_closed" });
  }, [state.slashPaletteOpen, state.slashQuery, state.slashPaletteCursor, state.skillsPanel, acceptMention]);

  // Live-preview: swap the active palette to the theme at `cursor` (clamped)
  // so the whole UI repaints as the operator moves through the list. The
  // reducer clamps identically when it folds the cursor move.
  const previewThemeAt = useCallback((cursor: number) => {
    const max = THEME_NAMES.length - 1;
    const clamped = Math.min(max, Math.max(0, cursor));
    const name = THEME_NAMES[clamped];
    if (name) setActiveTheme(THEMES[name]);
  }, []);

  const onHistoryPrev = useCallback(() => {
    if (state.themePickerOpen) {
      previewThemeAt(state.themePickerCursor - 1);
      dispatch({ type: "theme_picker_cursor_moved", delta: -1 });
      return;
    }
    if (state.sessionPickerOpen) {
      dispatch({ type: "session_picker_cursor_moved", delta: -1 });
      return;
    }
    if (state.rewindPicker) {
      dispatch({ type: "rewind_picker_cursor_moved", delta: -1 });
      return;
    }
    if (state.slashPaletteOpen) {
      dispatch({ type: "slash_palette_cursor_moved", delta: -1 });
      return;
    }
    if (mentions.open && (mentions.results?.length ?? 0) > 0) {
      mentions.move(-1);
      return;
    }
    dispatch({ type: "input_history_navigated", delta: -1 });
  }, [
    mentions,
    state.slashPaletteOpen,
    state.sessionPickerOpen,
    state.rewindPicker,
    state.themePickerOpen,
    state.themePickerCursor,
  ]);

  const onHistoryNext = useCallback(() => {
    if (state.themePickerOpen) {
      previewThemeAt(state.themePickerCursor + 1);
      dispatch({ type: "theme_picker_cursor_moved", delta: 1 });
      return;
    }
    if (state.sessionPickerOpen) {
      // ATO-1153: a search shows fewer rows than the list; stop on its last.
      if (state.sessionPickerCursor + 1 >= pickerSessions.length) {
        if (pickerQuery(state).trim().length > 0) return;
      }
      dispatch({ type: "session_picker_cursor_moved", delta: 1 });
      // The picker lists the page the rail has loaded; walking to the
      // foot of it fetches the next one. The re-emitted list reaches the
      // open picker too (`recent_sessions_updated` keeps it in step), so
      // the cursor carries on into rows that were not there a key ago.
      if (
        railTailInView(
          state.sessionPickerCursor + 1,
          state.sessionPickerList.length,
        )
      ) {
        callbacks.onSessionsEndReached?.();
      }
      return;
    }
    if (state.rewindPicker) {
      dispatch({ type: "rewind_picker_cursor_moved", delta: 1 });
      return;
    }
    if (state.slashPaletteOpen) {
      dispatch({ type: "slash_palette_cursor_moved", delta: 1 });
      return;
    }
    if (mentions.open && (mentions.results?.length ?? 0) > 0) {
      mentions.move(1);
      return;
    }
    dispatch({ type: "input_history_navigated", delta: 1 });
  }, [
    mentions,
    state.slashPaletteOpen,
    state.sessionPickerOpen,
    state.sessionPickerCursor,
    state.sessionPickerList,
    state.rewindPicker,
    state.inputValue,
    state.sessionPickerDraft,
    pickerSessions,
    state.themePickerOpen,
    state.themePickerCursor,
    callbacks,
  ]);

  // Pin the layout to the live terminal height **only** under a real
  // TTY. ink-testing-library's mock stdout reports a fake `rows` value
  // (or none at all) which would clip the content to ~24 rows and make
  // the smoke tests assert against an overlapped frame. In production
  // the alt-screen + `height={rows}` combo gives us the opencode-style
  // pinned-input-at-bottom UX.
  // Render-phase on purpose: `theme` is a read-at-render proxy, and children
  // render after this body runs, so the flag is already correct for them.
  setBackdropDimmed(
    state.menuOpen || state.contextPanelOpen || state.composerSwitch !== null,
  );

  const isTty = Boolean(process.stdout.isTTY);
  const rootHeight = isTty ? terminalSize.rows : undefined;
  // Rows the content pane actually has, so the overlay can sit on its bottom
  // edge and cap its own height. Same budget the debug pane already uses.
  const menuPaneRows = Math.max(
    6,
    terminalSize.rows - appChromeRows(composerVisible, extraChromeRows),
  );
  // The switch popup gets the pane's *real* row count, floor of none:
  // it sheds its own chrome down to a three-row frame, and handing it
  // the menu's 6-row floor on a shorter pane made it paint over the
  // composer instead of shrinking.
  const switchPaneRows = Math.max(
    0,
    terminalSize.rows - appChromeRows(composerVisible, extraChromeRows),
  );

  // Rows of the stage the composer overlay floats in: the content pane
  // plus the composer's own reserved slot. The growth cap is derived
  // from the stage so the expanded composer always stops short of the
  // hairline under the status bar — see `composer-overlay.tsx`.
  //
  // While a modal-layer surface is up (`modalOwnsInput` — the same
  // predicate that raises the mouse floor above) the overlay clamps to
  // its collapsed shape instead. The menu and the pickers float over
  // the very pane the composer grows into, and the composer paints
  // *after* them, so a tall draft would overpaint the modal's bottom
  // rows — while the raised floor keeps routing clicks on those
  // composer pixels to the invisible modal rows underneath. Collapsing
  // for the modal's lifetime removes both fights; the untouched buffer
  // re-expands the moment the modal closes.
  const composerMaxEditorLines = modalOwnsInput
    ? 1
    : maxComposerEditorLines(
        menuPaneRows + composerCollapsedRows(metaBarRows),
        metaBarRows,
      );
  const promptLlm = selectPromptLlmMeta(state);
  // The backend control carries the health dot the standalone pill used
  // to: `selectComposerBackendMeta` keeps the `localConfigured` guard
  // that stops a fresh install from announcing a server nobody
  // configured is down.
  const promptBackend = selectComposerBackendMeta(state);
  // Managed-local with an empty catalog: the model slot becomes
  // `download model` and points at the pane that pulls one.
  const promptNeedsModelDownload = selectComposerNeedsModelDownload(state);
  // A notice outranks the route for the couple of seconds it is up: it
  // is the answer to a keystroke the operator just made, and the route
  // is ambient.
  useEffect(() => {
    if (!state.composerNotice) return;
    const timer = setTimeout(
      () => dispatch({ type: "composer_notice", text: null }),
      COMPOSER_NOTICE_MS,
    );
    return () => clearTimeout(timer);
  }, [state.composerNotice]);

  // Rail tokens, not page ones: both slots are handed to `PromptMetaBar`,
  // which paints them on the rail ground. `success` / `accentSoft` /
  // `muted` are all picked to be read on the terminal's own page.
  // An unreachable provider outranks the transient composer notice: it
  // is the reason nothing is happening, and it is the one thing the
  // operator needs on screen for as long as it is true. It shares this
  // slot rather than taking a row of its own so the meta-bar keeps its
  // shape — `contextSlot` and `modeSlot` are separate props at the far
  // end and are not touched by it.
  //
  // The counter has to move on its own: between the backoff's
  // `provider_waiting` and the retry's `provider_recovered` the loop
  // emits nothing for as long as the replayed step streams, and a row
  // that only repainted on an event stood frozen through it. One tick a
  // second, armed only while an outage is actually live and still
  // waiting — a `givenUp` badge is past tense and has nothing to count.
  const outage = state.providerOutage;
  const outageTickFrom = outage && !outage.givenUp ? outage.sinceTs : null;
  const outageElapsedMs = useElapsed(outageTickFrom, 1000);
  const outageParts = outage
    ? formatProviderOutageParts(
        outage,
        outageTickFrom === null
          ? undefined
          : outageTickFrom + (outageElapsedMs ?? 0),
      )
    : null;
  const promptLeftSlot =
    outage && outageParts ? (
      <ProviderOutageReadout
        head={outageParts.head}
        tail={outageParts.tail}
        givenUp={outage.givenUp}
        mouseLayer={MOUSE_LAYER_PANEL}
      />
    ) : state.composerNotice ? (
      // A Box that truncates itself: `MetaLeft` hands its slot straight
      // into the row, so the slot owns both its wrapping and its shrink
      // order. The notice yields before the route for the same reason the
      // outage reason does — the route is what the row is for.
      <Box flexShrink={META_SLOT_SHRINK} minWidth={0}>
        <Text color={theme.colors.railSuccess} wrap="truncate">
          {state.composerNotice}
        </Text>
      </Box>
    ) : null;
  // The meta row used to carry `⏎ steer (ctrl+t)` while a turn ran. It
  // is gone: the hint strip two rows below says the same thing in the same
  // words, and its whole job is keys. Two statements of one binding is one
  // too many, and this was the copy the row kept having to drop — a live
  // provider wait took it out, which is how the duplication came to light.
  // Its ~19 columns now belong to the route and to the outage readout's
  // reason at every width, in every state.
  //
  // What the strip gives in exchange: its `⏎` chip is essential
  // (`hotkey-chips.ts`), so the statement survives at every width. `ctrl+t`
  // is rankable and still goes below ~82 columns — there the flip is
  // unadvertised until the strip is allowed to wrap.
  const contextUsage = selectContextUsage(state);
  // The chip renders inside the composer overlay, so its click target
  // registers on the overlay's raised layer — see `composer-overlay.tsx`.
  // One place the mode reaches the runtime, whichever way it was
  // changed — the `ctrl+g M` chord, a click on the chip, or `/mode`.
  // An effect rather than a branch in each entry point, because three
  // call sites applying the same two setters is three chances for one
  // of them to forget.
  const codingMode = state.codingMode;
  const baseApprovalLevel = state.baseApprovalLevel;
  const appliedModeRef = useRef<CodingMode | null>(null);
  useEffect(() => {
    // Skip the first run: the boot state is `default`, which is already
    // what the runtime has, and applying it would clobber a
    // `--no-approval` boot back down to the configured level.
    if (appliedModeRef.current === null) {
      appliedModeRef.current = codingMode;
      return;
    }
    if (appliedModeRef.current === codingMode) return;
    appliedModeRef.current = codingMode;
    const resolved = resolveCodingMode(codingMode, baseApprovalLevel);
    callbacks.onCodingModeChanged?.(codingMode, resolved);
    dispatch({
      type: "system_message",
      text: codingModeLook(codingMode).summary,
    });
  }, [codingMode, baseApprovalLevel, callbacks]);

  /**
   * Step the number of tasks the prompt carries.
   *
   * Applied on the spot rather than staged behind a confirm: the
   * selector *is* the setting, and the panel is already showing what
   * this value costs, so there is nothing left for a second keystroke to
   * confirm. `buildPrompt` reads `getConfig()` on every build, so the
   * write plus the cache reset is the whole of the hot-apply and the
   * next turn is packed against it.
   *
   * The clamp lives in the reducer so the number on screen can never be
   * one the config would reject; this only reports a write that failed.
   */
  const stepConversationPairs = useCallback((delta: number) => {
    const cap = stateRef.current.contextUsage.conversationPairsCap;
    // Nothing has been built yet, so there is no selector on screen and
    // no honest base to step from. The reducer refuses the same case;
    // writing here anyway would leave the config saying one thing and
    // the panel another.
    if (cap <= 0) return;
    // The ref, not the rendered state. `stateRef` is refreshed during
    // render, so two presses landing in one tick read the same base and
    // step to the same number — while the reducer, applying each in
    // turn, arrives somewhere else. Whatever was last persisted is the
    // honest base, and it is known here synchronously.
    const current =
      selectedPairsRef.current ??
      stateRef.current.contextPanelPairsDraft ??
      cap;
    const next = Math.max(
      CONVERSATION_MAX_PAIRS_MIN,
      Math.min(CONVERSATION_MAX_PAIRS_MAX, current + delta),
    );
    if (next === current) return;
    // Write first, then move the number. The other order leaves the
    // panel showing a value the config never took: the write is
    // tmp-file-then-rename, so a failure leaves the old value on disk
    // and every later prompt packed against it, while the selector — and
    // the whole projection above it — insists on the new one. Nothing
    // would ever reconcile them either, because the draft is retired
    // only when a prompt is built against the number it holds.
    try {
      persistConversationMaxPairs(next);
    } catch (err) {
      dispatch({
        type: "system_message",
        text: `could not change the task limit: ${(err as Error).message}`,
      });
      return;
    }
    selectedPairsRef.current = next;
    dispatch({ type: "context_pairs_selected", pairs: next });
  }, []);

  // The chip follows the operator's draft task count the instant the
  // selector moves; the panel keeps the measured view and projects the
  // draft itself, so the two stay in step. See
  // `selectComposerContextUsage`.
  const composerContextUsage = selectComposerContextUsage(state);
  // ATO-569: spend and the account's limit beside the gauge, only the
  // parts that have data. Measured by `selectMetaBarFit` with the same
  // label function, so the planner reserves exactly what is drawn.
  const usageNow = Date.now();
  const usageReadout =
    usageReadoutLabel(state.sessionUsage, usageNow) !== null ? (
      <UsageReadout
        usage={state.sessionUsage}
        now={usageNow}
        fusion={promptBackend.kind === "fusion"}
      />
    ) : null;
  // ATO-631: the last step's speed and KV-cache share, so a slow reply
  // says whether the prompt was being re-read or the reply written
  // slowly. Measured by `selectMetaBarFit` with the same label function.
  const stepSpeedReadout =
    stepSpeedReadoutLabel(state.metrics.stepSpeedLast) !== null ? (
      <StepSpeedReadout
        speed={state.metrics.stepSpeedLast}
        fusion={promptBackend.kind === "fusion"}
      />
    ) : null;
  // ATO-490: the `/think` level, when one is picked.
  const thinkReadout =
    thinkReadoutLabel(state.reasoningLevel) !== null ? (
      <ThinkReadout
        level={state.reasoningLevel}
        fusion={promptBackend.kind === "fusion"}
      />
    ) : null;
  // ATO-2500: `fav 2/3` while the next turn runs on a favorite. Measured by `selectMetaBarFit` too.
  const ringReadout =
    selectModelRingReadout(state) !== null ? (
      <ModelRingReadout state={state} fusion={promptBackend.kind === "fusion"} />
    ) : null;
  const promptContextSlot =
    composerContextUsage || usageReadout || stepSpeedReadout || thinkReadout || ringReadout ? (
      <Box flexDirection="row" flexShrink={0}>
        {composerContextUsage ? (
          <ContextChip
            usage={composerContextUsage}
            layer={MOUSE_LAYER_PANEL}
            fusion={promptBackend.kind === "fusion"}
          />
        ) : null}
        {stepSpeedReadout}
        {thinkReadout}
        {ringReadout}
        {usageReadout}
      </Box>
    ) : null;
  // Always drawn, including in `default`. A control that appears only
  // once you are in an unusual mode is a control nobody discovers, and
  // the chip is the only place the app says which rules are in force.
  const promptModeSlot = (
    <CodingModeChip
      mode={state.codingMode}
      layer={MOUSE_LAYER_PANEL}
      fusion={promptBackend.kind === "fusion"}
    />
  );

  // Below the floor the app cannot be drawn at all — Ink 7 overlaps a
  // frame taller than the terminal rather than clipping it, so what came
  // out of an eight-row window was two UIs painted over each other. This
  // branch sits above the onboarding one deliberately: the first-run
  // screen is the *first* thing a new operator sees, and it is the one
  // that has no idea yet that the window is the problem.
  //
  // Below every hook, like the onboarding branch, so the hook order is
  // identical whichever way this goes and a resize across the floor is
  // an ordinary re-render.
  if (isTerminalTooSmall(terminalSize.columns, terminalSize.rows)) {
    return (
      <TerminalTooSmall
        columns={terminalSize.columns}
        rows={terminalSize.rows}
      />
    );
  }

  // The first-run flow replaces the app rather than layering over it.
  // Every hook above still runs — the branch sits below all of them — but
  // nothing of the chrome is drawn: no status bar, no rail, no composer,
  // no hint strip but the flow's own, pinned to the last row.
  if (state.onboarding) {
    return (
      <MouseProvider
        registry={registry}
        dispatch={dispatch}
        callbacks={callbacks}
        getState={getState}
      >
        <ContextMenuProvider>
          {/*
          No paddingLeft here, unlike the chat frame below: the flow owns
          the gutter itself (see the screen's root box), so its splash
          click target spans the full terminal width, inset included.
        */}
          <Box
            flexDirection="column"
            ref={contentMouseRef}
            {...(rootHeight ? { height: rootHeight } : {})}
          >
            <OnboardingScreen
              state={state}
              onboarding={state.onboarding}
              dispatch={dispatch}
              callbacks={callbacks}
              ctrlCArmed={ctrlCArmed}
            />
            {/* The flow's root box sits at the terminal origin with no
              padding, so the click cell needs no pane offset here. */}
            <ContextMenuPopup
              menu={state.contextMenu}
              paneLeft={0}
              paneTop={0}
              availableRows={terminalSize.rows}
              availableColumns={terminalSize.columns}
            />
          </Box>
        </ContextMenuProvider>
      </MouseProvider>
    );
  }

  return (
    <MouseProvider
      registry={registry}
      dispatch={dispatch}
      callbacks={callbacks}
      getState={getState}
    >
      <ContextMenuProvider>
        <Box
          flexDirection="column"
          paddingLeft={ROOT_PADDING_COLUMNS}
          ref={contentMouseRef}
          {...(rootHeight ? { height: rootHeight } : {})}
        >
          {/*
        The rail carries the brand, the version and the way to the menu,
        but NOT where you are — so the one-row bar stays either way and
        keeps the breadcrumb on screen. When the rail is up the bar drops
        its own brand lockup, since two copies of it read as a rendering
        bug rather than as chrome.
      */}
          <Box flexShrink={0}>
            <StatusBar
              state={state}
              width={terminalSize.columns - ROOT_PADDING_COLUMNS}
              brand={!sidebarVisible}
              railRestore={sidebarRestorable}
            />
          </Box>
          {/*
        The design separates the top bar and the hint strip from the
        content with a hairline. In a terminal that is a row of box-drawing
        characters — the one honest way to draw a 1px rule when the
        smallest unit you own is a cell.
      */}
          <Rule width={terminalSize.columns - ROOT_PADDING_COLUMNS} />
          <Box
            flexDirection="row"
            flexGrow={1}
            flexShrink={1}
            overflow="hidden"
          >
            {sidebarVisible ? (
              <Sidebar
                width={sidebarWidth}
                maxSessionRows={sidebarRows.sessions}
                maxTaskRows={sidebarRows.tasks}
                sessions={state.recentSessions}
                sessionsCursor={state.sidebarCursor}
                sessionDrag={state.sidebarDrag}
                currentSessionId={state.session.sessionId}
                tasks={selectSidebarTasks(state.tasksPanel.rows)}
                runningTaskCount={countRunningTasks(state.tasksPanel.rows)}
                tasksCursor={state.sidebarTasksCursor}
                activeSection={state.sidebarSection}
                focused={sidebarFocused}
              />
            ) : null}
            <Box
              flexDirection="column"
              flexGrow={1}
              overflow="hidden"
              {...(sidebarVisible ? { paddingLeft: RAIL_GUTTER_COLUMNS } : {})}
            >
              {/*
            The composer's stage: everything the overlay may float over.
            It is `relative` so the overlay's `bottom: 0` lands on the
            row just above the hint strip, and it clips (`overflow
            hidden`) so a buffer taller than the cap accounts for can
            never climb under the status bar — Ink 7 would overlap
            rather than clip an over-tall frame at the root.
          */}
              <Box
                flexDirection="column"
                flexGrow={1}
                flexShrink={1}
                overflow="hidden"
                position="relative"
              >
                <Box
                  flexDirection="column"
                  flexGrow={1}
                  flexShrink={1}
                  overflow="hidden"
                  position="relative"
                >
                  {state.uiMode === "chat" ? (
                    <ChatLog
                      state={state}
                      dispatch={dispatch}
                      onPlanExecute={executePlan}
                      onPlanDismiss={dismissPlan}
                      onStarterSuggestionsShown={callbacks.onStarterSuggestionsShown}
                    />
                  ) : (
                    <DebugPane
                      state={state}
                      maxVisible={maxVisibleRows}
                      composerVisible={composerVisible}
                      onMcpAddJsonChange={(json) =>
                        dispatch({ type: "mcp_add_json_changed", json })
                      }
                      onMcpAddSubmit={(json) =>
                        callbacks.onMcpAddServerSubmit?.(json)
                      }
                      onMcpAddCancel={() =>
                        dispatch({ type: "mcp_add_modal_closed" })
                      }
                    />
                  )}
                  {state.uninstall ? (
                    <UninstallModal
                      flow={state.uninstall}
                      availableRows={menuPaneRows}
                      availableColumns={
                        terminalSize.columns -
                        4 -
                        (sidebarVisible ? sidebarWidth : 0)
                      }
                      onCancel={() => dispatch({ type: "uninstall_closed" })}
                      onContinue={() =>
                        dispatch({ type: "uninstall_review_accepted" })
                      }
                      onFocus={(cursor) =>
                        dispatch({ type: "uninstall_cursor_set", cursor })
                      }
                      onDesktopFocus={(cursor) =>
                        dispatch({
                          type: "uninstall_desktop_cursor_set",
                          cursor,
                        })
                      }
                      onDesktopAnswer={(answer) =>
                        answerDesktopQuestion(answer, {
                          state,
                          dispatch,
                          callbacks,
                        })
                      }
                    />
                  ) : null}
                  {state.sessionDelete ? (
                    <SessionDeleteModal
                      confirm={state.sessionDelete}
                      availableRows={menuPaneRows}
                      availableColumns={
                        terminalSize.columns -
                        4 -
                        (sidebarVisible ? sidebarWidth : 0)
                      }
                      onConfirm={(sessionId) => {
                        callbacks.onSessionDeleteConfirmed?.(sessionId);
                        dispatch({ type: "session_delete_closed" });
                      }}
                      onCancel={() =>
                        dispatch({ type: "session_delete_closed" })
                      }
                      onFocus={(cursor) =>
                        dispatch({ type: "session_delete_cursor_set", cursor })
                      }
                    />
                  ) : null}
                  {state.contextPanelOpen ? (
                    <ContextPanel
                      usage={contextUsage}
                      availableRows={menuPaneRows}
                      availableColumns={
                        terminalSize.columns -
                        4 -
                        (sidebarVisible ? sidebarWidth : 0)
                      }
                      reservedForReply={state.session.completionMaxTokens}
                      pairsDraft={state.contextPanelPairsDraft}
                      onStepPairs={stepConversationPairs}
                      detail={state.contextPanelDetail}
                    />
                  ) : null}
                  <ComposerSwitchPopup
                    state={state}
                    availableRows={switchPaneRows}
                    availableColumns={
                      terminalSize.columns -
                      4 -
                      (sidebarVisible ? sidebarWidth : 0)
                    }
                    onActivate={activateComposerSwitch}
                  />
                  {state.codingModeMenu ? (
                    // Same pane geometry as the route switch: both hang off a
                    // control on the composer's toolbar, so both belong at the
                    // bottom of the content pane rather than in the middle of
                    // the window.
                    <CodingModePopup
                      cursor={state.codingModeMenu.cursor}
                      active={state.codingMode}
                      availableRows={switchPaneRows}
                      availableColumns={
                        terminalSize.columns -
                        4 -
                        (sidebarVisible ? sidebarWidth : 0)
                      }
                      onActivate={(mode) =>
                        dispatch({ type: "coding_mode_cycled", mode })
                      }
                    />
                  ) : null}
                  {state.issueReport ? (
                    <IssueReportPopup
                      report={state.issueReport}
                      availableRows={switchPaneRows}
                      availableColumns={
                        terminalSize.columns -
                        4 -
                        (sidebarVisible ? sidebarWidth : 0)
                      }
                    />
                  ) : null}
                  {state.menuOpen ? (
                    <MenuPopup
                      state={state}
                      availableRows={menuPaneRows}
                      availableColumns={
                        terminalSize.columns -
                        4 -
                        (sidebarVisible ? sidebarWidth : 0)
                      }
                      onActivate={activateMenuNode}
                    />
                  ) : null}
                </Box>
                {state.pendingApproval ? (
                  <Box flexShrink={0}>
                    <ApprovalModal
                      request={state.pendingApproval}
                      pathDraft={state.approvalPathDraft}
                      onPathOpen={onApprovalPathOpen}
                      onPathChange={(value) =>
                        dispatch({ type: "approval_path_edit_changed", value })
                      }
                      onPathSubmit={onApprovalPathSubmit}
                      onPathCancel={() =>
                        dispatch({ type: "approval_path_edit_closed" })
                      }
                      previewPage={
                        state.approvalPreviewPage?.approvalId ===
                        state.pendingApproval.approvalId
                          ? state.approvalPreviewPage.page
                          : null
                      }
                      onPreviewPage={() =>
                        dispatch({ type: "approval_preview_paged" })
                      }
                      alwaysArmed={
                        state.approvalAlwaysArmed ===
                        state.pendingApproval.approvalId
                      }
                      onSecretSubmit={(value) =>
                        state.pendingApproval
                          ? submitShellSecret(state.pendingApproval, value, {
                              dispatch,
                              onSecretInput: callbacks.onSecretInput,
                            })
                          : false
                      }
                    />
                  </Box>
                ) : null}
                {state.sessionPickerOpen ? (
                  <Box flexShrink={0}>
                    <SessionPicker
                      sessions={pickerSessions}
                      query={pickerQuery(state)}
                      cursor={state.sessionPickerCursor}
                      currentSessionId={state.session.sessionId}
                      morePages={state.recentSessionsMorePages}
                      searching={pickerSearching}
                    />
                  </Box>
                ) : null}
                {state.rewindPicker ? (
                  <Box flexShrink={0}>
                    <RewindPicker
                      points={state.rewindPicker.points}
                      cursor={state.rewindPicker.cursor}
                      choice={state.rewindPicker.choice ?? null}
                    />
                  </Box>
                ) : null}
                {state.themePickerOpen ? (
                  <Box flexShrink={0}>
                    <ThemePicker
                      cursor={state.themePickerCursor}
                      original={state.themePickerOriginal}
                    />
                  </Box>
                ) : null}
                {state.slashPaletteOpen ? (
                  <SlashPalette
                    query={state.slashQuery}
                    cursor={state.slashPaletteCursor}
                    commands={filterSlashCommands(state.slashQuery, skillSlashCommands(state.skillsPanel))}
                  />
                ) : null}
                {mentions.open && composerVisible ? (
                  <FileMentionPalette
                    results={mentions.results}
                    cursor={mentions.cursor}
                    onSelect={mentions.select}
                    onActivate={acceptMention}
                  />
                ) : null}
                {state.tasksPanel.cancelConfirm ? (
                  <Box flexShrink={0}>
                    <TasksCancelModal
                      confirm={state.tasksPanel.cancelConfirm}
                    />
                  </Box>
                ) : null}
                {state.projectTrustPrompt ? (
                  <Box flexShrink={0}>
                    <ProjectTrustModal prompt={state.projectTrustPrompt} />
                  </Box>
                ) : null}
                {!state.projectTrustPrompt && state.appendLocalPrompt ? (
                  <Box flexShrink={0}>
                    <AppendLocalQuestionModal prompt={state.appendLocalPrompt} />
                  </Box>
                ) : null}
                {state.modelUpgradePrompt && modelUpgradePromptVisible(state) ? (
                  <Box flexShrink={0}>
                    <ModelUpgradeLine prompt={state.modelUpgradePrompt} />
                  </Box>
                ) : null}
                {state.updatePrompt ? (
                  <Box flexShrink={0}>
                    <UpdateModal
                      current={state.updatePrompt.current}
                      latest={state.updatePrompt.latest}
                    />
                  </Box>
                ) : null}
                {state.postReplyOffer && postReplyOfferVisible(state) ? (
                  <Box flexShrink={0}>
                    <PostReplyOfferLine offer={state.postReplyOffer} />
                  </Box>
                ) : null}
                {state.updateStatus === "running" ? (
                  <Box flexShrink={0}>
                    <UpdateIndicator />
                  </Box>
                ) : null}
                {state.updateStatus === "done" ? (
                  <Box flexShrink={0}>
                    <UpdateRestartPrompt />
                  </Box>
                ) : null}
                {composerVisible ? (
                  <>
                    {/* The live checklist (ATO-486): above the queue,
                        so the composer's own strip stays next to it. */}
                    <PlanStrip plan={state.plan} width={mainColumnWidth} />
                    <QueuedMessages
                      queued={state.queuedMessages}
                      width={mainColumnWidth}
                    />
                    {/*
                The composer holds exactly this slot in the flex column
                — its collapsed height, whatever the buffer holds — and
                paints itself over the stage from the overlay below.
                Growing in the flow instead is the bug this replaces:
                every newline compressed the chat log and reflowed the
                whole screen.
              */}
                    <ComposerSlot metaRows={metaBarRows} />
                    <ComposerOverlay>
                      <PromptShell
                        fusion={promptBackend.kind === "fusion"}
                        value={state.inputValue}
                        placeholder={
                          // While a plan is on offer the field says what typing into
                          // it would *do*. The buttons above cover running and
                          // dropping the plan; this is the third option, and the
                          // composer is the one place it can be said without adding
                          // a fourth control to say it.
                          state.planHandoff
                            ? "Type to change the plan — it stays in plan mode…"
                            : state.nextStepSuggestion !== null
                              ? ghostSuggestionPlaceholder(state.nextStepSuggestion)
                              : "Type a message or `/` for commands…"
                        }
                        // No rotation while a plan is on offer. `PromptShell`
                        // resolves `rotated ?? placeholder`, so a rotating pool —
                        // which is never empty — outranks the specific line above
                        // and the plan hint could never appear on screen at all.
                        // The offer is the one moment the field has something
                        // particular to say, so it says it instead of rotating.
                        rotatingPlaceholders={
                          state.planHandoff || state.nextStepSuggestion !== null
                            ? NO_ROTATION
                            : PROMPT_PLACEHOLDERS
                        }
                        backend={promptBackend}
                        model={promptLlm.model}
                        provider={promptLlm.provider}
                        needsModelDownload={promptNeedsModelDownload}
                        leftSlot={promptLeftSlot}
                        contextSlot={promptContextSlot}
                        modeSlot={promptModeSlot}
                        fit={metaBarFit}
                        running={state.status === "running" || Boolean(state.contextCompactions[state.session.sessionId ?? ""])}
                        onStop={onStopRun}
                        focus={editorFocus}
                        disabled={!canTypeMessage(state)}
                        claimKey={composerClaimKey}
                        onChange={onEditorChange}
                        onSubmit={submit}
                        onEscape={onEscape}
                        onTab={onTab}
                        onAutocomplete={onTab}
                        maxVisibleLines={composerMaxEditorLines}
                        mouseLayer={MOUSE_LAYER_PANEL}
                        onClickFocus={focusEditorFromClick}
                        onSelectionChange={(hasSelection) =>
                          dispatch({
                            type: "composer_selection_changed",
                            hasSelection,
                          })
                        }
                        onCopy={(text) =>
                          dispatch({
                            type: "composer_notice",
                            text: `copied ${text.length} character${text.length === 1 ? "" : "s"}`,
                          })
                        }
                        onHistoryPrev={onHistoryPrev}
                        onHistoryNext={onHistoryNext}
                        vim={state.vimMode}
                        vimEscClaim={vimEscClaim.current}
                      />
                    </ComposerOverlay>
                  </>
                ) : null}
                {/*
            Last child of the stage, so it paints over everything the
            stage holds — the composer overlay included, which is where
            most right-clicks land. The pane offsets are the stage's
            screen cell, derived from the same numbers that lay it out:
            2 chrome rows above (status bar + hairline), and the root
            padding plus the rail and its gutter to the left. The menu
            is anchored to an absolute click cell, and Ink margins
            offset from the parent box, so the popup subtracts these.
          */}
                <ContextMenuPopup
                  menu={state.contextMenu}
                  paneLeft={
                    ROOT_PADDING_COLUMNS +
                    (sidebarVisible ? sidebarWidth + RAIL_GUTTER_COLUMNS : 0)
                  }
                  paneTop={2}
                  availableRows={
                    menuPaneRows +
                    (composerVisible ? composerCollapsedRows(metaBarRows) : 0)
                  }
                  availableColumns={
                    terminalSize.columns -
                    ROOT_PADDING_COLUMNS -
                    (sidebarVisible ? sidebarWidth + RAIL_GUTTER_COLUMNS : 0)
                  }
                />
              </Box>
              <HotkeyHint
                state={state}
                ctrlCArmed={ctrlCArmed}
                menuLeaderArmed={menuLeaderArmed}
                width={mainColumnWidth}
                maxRows={hintRowBudget}
              />
            </Box>
          </Box>
        </Box>
      </ContextMenuProvider>
    </MouseProvider>
  );
}
