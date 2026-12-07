import { handleUpdateKey } from "./update/update-key-bindings.js";
import { handleProjectTrustKey } from "./project-trust/project-trust-key-bindings.js";
import { handlePostReplyOfferKey } from "./post-reply-offer/post-reply-offer-key-bindings.js";
import type { PostReplyOfferAnswer } from "./post-reply-offer/post-reply-offer-state.js";
import type { RepeatCadence } from "../runtime/offers/index.js";
import { handleAppendLocalKey } from "./append-local-question/append-local-question-key-bindings.js";
import { CODING_MODES, type CodingMode } from "./coding-mode/coding-mode.js";
import type { IssueReportLevel } from "./issue-report/report-levels.js";
import type { IssueReportToggle } from "./issue-report/issue-report-state.js";
import { handleComposerSwitchKey } from "./composer-switch/composer-switch-key-bindings.js";
import type { ComposerSwitchRow } from "./composer-switch/composer-switch-rows.js";
import { handleContextPanelKey } from "./context/context-panel-keys.js";
import { modelRingKeyDirection } from "./model-ring/model-ring-keys.js";
import type { ModelRingDirection } from "./model-ring/model-ring.js";
import type { Key } from "ink";
import {
  canGrantCategory,
  canGrantShape,
  describeMcpToolGrant,
  type ApprovalGrantScope,
  type ApprovalRequest,
} from "../approval/approval-gate.js";
import { formatApprovalCategory } from "../approval/approval-level.js";
import {
  canGrantAlways,
  describeAlwaysRule,
} from "../approval/approval-rules.js";
import { approvalPreviewTruncated } from "./approval-preview-pages.js";
import type { WhileBusySubmitMode } from "../config/index.js";
import {
  handleMenuKey,
  isMenuLeaderKey,
  resolveLeaderChord,
} from "./menu/menu-keys.js";
import type { MenuNode } from "./menu/menu-registry.js";
import { cycleNavSlot, type NavSlot } from "./section.js";
import { selectSidebarTasks } from "./sidebar-tasks-selector.js";
import {
  handleSessionMoveKey,
  handleSessionPinKey,
  railTailInView,
} from "./session-rail/index.js";
import type { TuiAction } from "./tui-action.js";
import type { TuiState } from "./tui-state.js";
import { handleUninstallKey } from "./uninstall/uninstall-key-bindings.js";
import type { UninstallChoice } from "./uninstall/uninstall-state.js";
import { handleIssueReportKey } from "./issue-report/issue-report-key-bindings.js";
import { isShellSecretRequest } from "./secret-input/secret-input-keys.js";
import { starterSuggestionKeyAction } from "./starter-suggestions/starter-suggestion-keys.js";
import { handleModelUpgradeKey } from "./local-models/model-upgrade-key-bindings.js";
import type { ModelUpgradeAnswer } from "./local-models/model-upgrade-prompt.js";

/**
 * Number of **terminal rows** a single PageUp / PageDown keypress
 * scrolls (chat scroll offset is line-based since the smooth-scroll
 * refactor). Approximates "⅓ viewport" — measured / clamped by
 * `ChatLog` against the real content height, so a slightly generous
 * value is harmless on short chats and feels right on long ones.
 */
const CHAT_PAGE_DELTA = 8;
const CHAT_WHEEL_ARROW_DELTA = 2;

export interface AppKeyCallbacks {
  /** Optional: the bigger-model line was answered (ATO-4567). */
  onModelUpgradeAnswered?(answer: ModelUpgradeAnswer): void;
  /**
   * Resolve a pending approval. `grant` records a session-scoped point
   * exception alongside the approval: `"category"` (`s`) silences the
   * request's whole category, `"shape"` (`a`, shell only) silences the
   * request's command binary. Absent = this call only (`y`).
   */
  /**
   * Approve the pending call at a target the operator typed instead of
   * the one proposed. The runtime hands the raw string to the tool,
   * which resolves and re-categorises it — see `os.fs.write`.
   */
  onApprovalRetarget?(approvalId: string, path: string): void;
  /**
   * A chat message submitted while an approval prompt is up. It denies
   * that one call with the message as its reason (so the model reads
   * the operator's words as the tool result) and lands the same text in
   * the running turn.
   */
  onApprovalReply?(approvalId: string, message: string): void;
  /** The operator confirmed "delete the session?" for this thread. */
  onSessionDeleteConfirmed?(sessionId: string): void;
  /**
   * The word was typed and Enter pressed (and, when the desktop app
   * shares the state folder, its separate question answered): take the
   * app down and remove it.
   */
  onUninstallConfirmed?(choice: UninstallChoice): void;
  /** Issue-report popup: a level was chosen (enter or 1-3). */
  onIssueReportPickRequested?(level: IssueReportLevel, state: TuiState): void;
  /** Issue-report popup: the operator confirmed sending. */
  onIssueReportSendRequested?(): void;
  /** Issue-report popup: `i` / `l` flipped a checkbox on the confirm step. */
  onIssueReportToggleRequested?(option: IssueReportToggle): void;
  /** Issue-report popup: dismissed on any step. */
  onIssueReportCloseRequested?(): void;
  onApprovalDecision(
    approvalId: string,
    approved: boolean,
    grant?: ApprovalGrantScope,
  ): void;
  /** Ctrl+C on an approval prompt: the deny that follows also stops the turn (ATO-4571 analytics). */
  onApprovalAborted?(approvalId: string): void;
  onAbort(): void;
  /** Persist the Enter-while-busy mode after a Ctrl+T flip. */
  onWhileBusyModePersistRequested?(mode: WhileBusySubmitMode): void;
  /** Open a fresh OS terminal window running atomic-agent (Ctrl+N, `/window`). */
  onNewWindowRequested?(): void;
  onQuit(how?: "quit" | "ctrl_c"): void;
  /** Optional — called when Enter is pressed on the focused sidebar row. */
  onSessionSwitchRequested?(sessionId: string): void;
  /** Shift+↑/↓ in the rail: put the selected session on slot `toIndex`. */
  onSessionMoveRequested?(sessionId: string, toIndex: number): void;
  /**
   * The cursor is at the end of the sessions the rail has loaded: ask
   * the host for the next page. The rail reads the store one page at a
   * time, so this is how the list past the first page is reached.
   */
  onSessionsEndReached?(): void;
  /** `p` in the rail, or a row's `↑`: pin the selected session, or release it. */
  onSessionPinToggled?(sessionId: string): void;
  /**
   * Optional — called when Enter is pressed on a sidebar Tasks row.
   * The handler is expected to switch to the Tasks debug tab and open
   * the detail view for `taskId`.
   */
  onSidebarTaskActivated?(taskId: string): void;
  /** Optional — called when the user accepts the startup update offer. */
  onUpdateConfirmed?(): void;
  /** Optional — the startup folder trust question was answered: `y` trusts, `n` declines (ATO-298). */
  onProjectTrustAnswered?(answer: "trust" | "decline"): void;
  /** Optional — the startup last-resort fallback question was answered: `y` keeps, `n` turns off (ATO-1461). */
  onAppendLocalAnswered?(answer: "keep" | "off"): void;
  /** Optional: the post-reply offer line was answered (ATO-4569, ATO-4570). */
  onPostReplyOfferAnswered?(answer: PostReplyOfferAnswer, cadence?: RepeatCadence, hour?: number): void;
  /**
   * Optional — called when the user presses any key after a self-update
   * settled (`updateStatus === "done"`) to re-exec the freshly-installed
   * binary. The handler is expected to arrange the process restart; the
   * key binding additionally dispatches `quit_requested` so Ink unmounts.
   */
  onUpdateRestart?(): void;
}

export interface AppKeyContext {
  state: TuiState;
  dispatch: (action: TuiAction) => void;
  callbacks: AppKeyCallbacks;
  /** True if a prior Ctrl+C is still armed inside the double-press window. */
  ctrlCArmed: boolean;
  /** Called when this key press should arm (or disarm) the Ctrl+C quit. */
  setCtrlCArmed: (armed: boolean) => void;
  /**
   * Whether the sidebar is currently rendered (depends on terminal
   * width). Tab cycles `editor → sidebar(sessions) → sidebar(tasks)
   * → editor` only when this is `true` *and* the UI is in chat mode;
   * otherwise Tab falls through to the nav-slot cycle. Ctrl+B always
   * cycles nav slots forward regardless of sidebar visibility, so
   * power users have a single key to walk the dashboard even when
   * the sidebar steals plain Tab.
   */
  sidebarVisible: boolean;
  /** True while a `ctrl+g` leader is waiting for its chord key. */
  menuLeaderArmed: boolean;
  setMenuLeaderArmed: (armed: boolean) => void;
  /** Navigate to a place, or run an action's slash command. */
  /** `via` is `shortcut` for a `ctrl+g` chord, `menu` (the default) from the open menu. */
  activateMenuNode: (node: MenuNode, via?: "menu" | "shortcut") => void;
  /**
   * Switches the transcript cap to auto, for `a` on the open context
   * panel. Optional: surfaces without a config writer simply do not
   * bind the key.
   */
  /**
   * Steps the context panel's task selector. A callback rather than an
   * action because the work is a config write, and the reducer is pure.
   */
  onStepPairs?: (delta: number) => void;
  /** Run the row picked in one of the composer's route switches. */
  activateComposerSwitch: (row: ComposerSwitchRow) => void;
  /** Ctrl+P: the next favorite model (ATO-2169); alt+p (Option as Meta on a Mac) / ctrl+shift+p (kitty keyboard protocol) the previous one (ATO-2500). Optional, like the hand-off chords. */
  onModelRingCycle?: (direction: ModelRingDirection) => void;
  /**
   * Carry out the plan on offer under `mode`, for the plan hand-off
   * chords. Optional: a surface that draws no hand-off binds no keys.
   */
  onPlanExecute?: (mode: CodingMode) => void;
  /** Decline the plan on offer without leaving plan mode. */
  onPlanDismiss?: () => void;
  /**
   * Vim (ATO-662) spends an Esc right now: the composer is live in
   * INSERT, has a half-typed command, or just spent the Esc being
   * handled. None of the global Esc meanings may fire on such an Esc
   * (`components/vim/vim-esc-claim.ts`). Absent means vim is off.
   */
  vimClaimsEsc?: boolean;
}

/**
 * The chord each plan verb answers to.
 *
 * Deliberately the same shape, and two of the same letters, as
 * {@link APPROVAL_CHORDS}: both are a short-lived verdict taken while
 * the composer stays live underneath, so both have to be modified keys —
 * a bare `y` is text someone is typing. Sharing the keys is safe because
 * the two offers can never be on screen together: an approval exists
 * only inside a running turn, and the hand-off is only ever raised by a
 * turn that has *finished*. The approval branch is still checked first,
 * so if that assumption ever breaks the safety-critical prompt wins.
 */
export const PLAN_CHORDS = {
  /** Run it, editing freely here and asking about everything else. */
  auto: "y",
  /** Run it and stop asking altogether. */
  bypass: "b",
  /** Put the plan away; stay in plan mode. */
  dismiss: "d",
} as const;

/**
 * Global key-binding reducer executed outside the editor focus. Returns
 * `true` when the key was handled (the editor should ignore it). This
 * function is side-effectful (calls into `callbacks`) but the state
 * mutation funnels through `dispatch`, preserving reducer purity.
 */
/**
 * A debug-tab surface that owns its own keys is open — a modal, a
 * confirm dialog, a wizard, or a focused text field. While one is up,
 * global claims (nav cycling, the running Esc-abort) must bow out so
 * the surface keeps its keystrokes.
 */
export function isPanelModalOpen(state: TuiState): boolean {
  const tasksTabBusy =
    state.uiMode === "debug" &&
    state.activeTab === "tasks" &&
    (state.tasksPanel.mode === "create" ||
      state.tasksPanel.cancelConfirm !== null ||
      state.tasksPanel.searchOpen);
  const skillsTabBusy =
    state.uiMode === "debug" &&
    state.activeTab === "skills" &&
    (state.skillsPanel.mode === "detail" ||
      state.skillsPanel.mode === "hub" ||
      state.skillsPanel.installConfirm !== null ||
      state.skillsPanel.removeConfirm !== null);
  const memoryTabBusy =
    state.uiMode === "debug" &&
    state.activeTab === "memory" &&
    state.memoryPanel.mode === "detail";
  const localModelsTabBusy =
    state.uiMode === "debug" &&
    state.activeTab === "models" &&
    (state.localModelsPanel.mode === "backendUpdate" ||
      state.localModelsPanel.removeConfirmId !== null ||
      state.localModelsPanel.notifyPrompt !== null);
  // Telegram tab disables the editor outright (the panel owns letter
  // hotkeys), so on entry Tab/Shift+Tab still cycle. The "busy" flag
  // applies only when a modal is open and Tab/letters need to be
  // captured by the modal layer instead of cycling away from it.
  const telegramTabBusy =
    state.uiMode === "debug" && state.telegramPanel.mode !== "list";
  // MCP tab is "busy" while a modal is open: the add-server modal
  // owns its own MultiLineEditor and the panel must keep capturing
  // letter/Tab keys; the remove-confirm modal claims `y`/`n` and Esc
  // so the global nav cycler cannot eat the confirmation keystrokes.
  const mcpTabBusy =
    state.uiMode === "debug" &&
    state.activeTab === "mcp" &&
    (state.mcpPanel.addModal !== null || state.mcpPanel.removeConfirm !== null);
  const providersTabBusy =
    state.uiMode === "debug" &&
    state.activeTab === "providers" &&
    (state.providersPanel.wizard !== null ||
      state.providersPanel.removeConfirm !== null);
  const llmTabBusy =
    state.uiMode === "debug" &&
    state.activeTab === "llm" &&
    (state.providersPanel.wizard !== null ||
      state.providersPanel.removeConfirm !== null ||
      state.localModelsPanel.mode === "backendUpdate" ||
      state.localModelsPanel.pull !== null ||
      state.localModelsPanel.removeConfirmId !== null ||
      state.localModelsPanel.embeddingRemoveConfirmId !== null ||
      state.localModelsPanel.embeddingOnboardingPrompt !== null ||
      state.localModelsPanel.notifyPrompt !== null ||
      state.providersPanel.chatModelPicker !== null ||
      state.llmPanel.externalUrlDraft !== null ||
      state.llmPanel.externalCompatSteerUrl !== null ||
      state.llmPanel.stopLocalDaemonsPrompt !== null ||
      // The Local pane's model detail view owns Esc (back to the list).
      (state.llmPanel.mode === "local" &&
        state.localModelsPanel.mode === "detail") ||
      // Focused inline model filter is a text-entry surface: Tab/Ctrl+B
      // must not cycle the nav away mid-typing.
      (state.llmPanel.mode === "cloud" &&
        state.llmPanel.cloudModelFilterFocused));
  // The remove / allow-code question claims y / Esc: Tab must not leave
  // it armed behind the user, and Esc must cancel it, not the turn.
  const pluginsTabBusy =
    state.uiMode === "debug" &&
    state.activeTab === "plugins" &&
    state.pluginsPanel.mode !== "list";
  return (
    tasksTabBusy ||
    pluginsTabBusy ||
    skillsTabBusy ||
    memoryTabBusy ||
    localModelsTabBusy ||
    telegramTabBusy ||
    mcpTabBusy ||
    providersTabBusy ||
    llmTabBusy
  );
}

/**
 * Tab would accept the next-step suggestion (ATO-1095): there is one,
 * the composer is empty and focused, no plan is on offer (its own hint
 * owns the field then), and nothing else claims Tab — the slash
 * palette, an approval, a menu or the context panel.
 */
export function canAcceptNextStepSuggestion(state: TuiState): boolean {
  return (
    state.nextStepSuggestion !== null &&
    state.inputValue.length === 0 &&
    !state.planHandoff &&
    state.uiMode === "chat" &&
    state.chatFocus === "editor" &&
    !state.slashPaletteOpen &&
    !state.pendingApproval &&
    !state.menuOpen &&
    !state.contextPanelOpen
  );
}

/**
 * True when this Ctrl+C will be seen by the composer as "copy": a live
 * selection AND a focused editor. The conditions after the flag mirror
 * the states of `editorFocus` (tui-app.tsx) a selection can coexist
 * with — sidebar focus, an open menu / context panel, and an armed
 * leader all leave the selection standing while taking the keyboard
 * away, and Ctrl+C must keep its global meaning there.
 */
function composerOwnsCtrlC(state: TuiState, menuLeaderArmed: boolean): boolean {
  return (
    state.composerHasSelection &&
    state.uiMode === "chat" &&
    state.chatFocus === "editor" &&
    !state.menuOpen &&
    !state.contextPanelOpen &&
    !menuLeaderArmed
  );
}

/**
 * The keys the coding-mode menu acts on while it is up: ↑↓ move its
 * cursor, Enter applies the row, Esc closes it.
 *
 * The menu leaves the composer focused on purpose (any other key closes
 * it and types through), so the composer's `claimKey` consults this to
 * stand down for exactly these four. Without it the same ↑ also walked
 * the input history behind the menu, and the same Enter applied the
 * mode *and* sent whatever that walk had put in the buffer.
 */
export function codingModeMenuOwnsKey(state: TuiState, key: Key): boolean {
  if (!state.codingModeMenu) return false;
  return key.upArrow || key.downArrow || key.return || key.escape;
}

/**
 * No overlay owns the keys the abort confirm uses (ATO-4565): the slash
 * palette, the theme / session / rewind pickers and any panel modal. The
 * same set Esc stands down for before it arms the abort.
 */
function abortConfirmFree(state: TuiState): boolean {
  return (
    !state.slashPaletteOpen &&
    !state.themePickerOpen &&
    !state.sessionPickerOpen &&
    !state.rewindPicker &&
    !isPanelModalOpen(state)
  );
}

export function handleAppKey(
  input: string,
  key: Key,
  ctx: AppKeyContext,
): boolean {
  const { state, dispatch, callbacks, ctrlCArmed, setCtrlCArmed } = ctx;
  // The right-click cut/copy/paste menu is dismissed by the next
  // keystroke, whatever it is — the way GUI menus behave. Esc is
  // consumed (its only meaning was "close this"); every other key falls
  // through and keeps its ordinary meaning after the close. Above the
  // onboarding swallow on purpose: the menu opens on onboarding editors
  // too, and the flow's key hook never learns it exists.
  if (state.contextMenu) {
    dispatch({ type: "context_menu_closed" });
    if (key.escape) return true;
  }
  // The first-run flow owns the whole terminal while it is up: there is
  // no chat, no panel and no menu behind it for a key to reach, and the
  // screen subscribes to `useInput` itself. Swallow everything here so a
  // keystroke is never acted on twice — except Ctrl+C, which must quit
  // from setup exactly as it quits from anywhere else.
  if (state.onboarding && !(key.ctrl && input === "c")) {
    // Any other key breaks an armed quit chord here too — the swallow
    // below never reaches the disarm that chat keys pass through, and
    // ctrl+c, x, ctrl+c must not quit during setup when it would not
    // have quit from chat.
    setCtrlCArmed(false);
    return true;
  }
  // Above the session dialog and above approvals: while the uninstall
  // ladder is up it is the only thing on screen that can be answered,
  // and a key that leaks past it would be a key aimed at a transcript
  // the operator has already stopped looking at.
  if (state.uninstall) {
    return handleUninstallKey(input, key, ctx);
  }
  if (state.sessionDelete) {
    return handleSessionDeleteKey(input, key, ctx);
  }
  // The plan hand-off. Below the ladders and below approvals, and
  // reached only while an offer is actually standing — outside that the
  // letters are ordinary text and must reach the draft untouched.
  if (state.planHandoff && key.ctrl && !key.meta) {
    const lower = input.toLowerCase();
    if (lower === PLAN_CHORDS.auto) {
      ctx.onPlanExecute?.("auto");
      return true;
    }
    if (lower === PLAN_CHORDS.bypass) {
      ctx.onPlanExecute?.("bypass");
      return true;
    }
    if (lower === PLAN_CHORDS.dismiss) {
      ctx.onPlanDismiss?.();
      return true;
    }
  }
  // The issue-report popup is modal: it owns every key while it is up.
  // Above the approval keys, or `y` / `n` / a digit typed at the popup
  // would answer a pending approval instead. Ctrl+C alone falls
  // through, so the app's quit path stays reachable under it.
  if (state.issueReport && !(key.ctrl && input === "c")) {
    handleIssueReportKey(input, key, state.issueReport, ctx);
    return true;
  }
  // Only the visible thread's question is answerable from the
  // keyboard. The reducer never arms `pendingApproval` for another
  // session (a background request surfaces as a notice instead), but
  // the keys must not trust that invariant blind: a foreign request
  // here would otherwise turn Ctrl+C into a cross-session deny plus a
  // visible-turn abort in one press. Unmatched, keys fall through to
  // their ordinary meanings.
  if (
    state.pendingApproval &&
    state.pendingApproval.sessionId === state.session.sessionId
  ) {
    // A secret's masked field (ATO-2486) owns the keyboard: no key of
    // it may reach a panel, the rail or a hotkey behind the card.
    if (isShellSecretRequest(state.pendingApproval)) {
      handleApprovalKey(input, key, state.pendingApproval, ctx);
      return true;
    }
    return handleApprovalKey(input, key, state.pendingApproval, ctx);
  }
  // A settled successful self-update parks the UI on a "press any key to
  // restart" prompt. The first keystroke (whatever it is) re-execs the new
  // binary; `quit_requested` then unmounts Ink so the restart handoff runs.
  if (state.updateStatus === "done") {
    callbacks.onUpdateRestart?.();
    dispatch({ type: "quit_requested" });
    return true;
  }
  // The folder trust question claims only y / n / Esc, ahead of the
  // update offer: it decides what the very first turn may load.
  if (state.projectTrustPrompt && handleProjectTrustKey(input, key, ctx)) {
    return true;
  }
  // The last-resort fallback question (ATO-1461) waits behind the trust
  // question and claims only y / k / n / t / Esc the same way.
  if (!state.projectTrustPrompt && state.appendLocalPrompt && handleAppendLocalKey(input, key, ctx)) {
    return true;
  }
  // The bigger-model line (ATO-4567) claims only its ctrl chords and Esc
  // on an empty composer, and only when nothing above is asking.
  if (state.modelUpgradePrompt && handleModelUpgradeKey(input, key, ctx)) {
    return true;
  }
  // The update offer claims only y / n / Esc; anything else (Ctrl+C in
  // particular) falls through to the normal handlers below.
  if (state.updatePrompt && handleUpdateKey(input, key, ctx)) {
    return true;
  }
  // The post-reply offer (ATO-4569, ATO-4570) waits behind every startup
  // question and claims only its chords, Esc and the arrows on an empty
  // composer, and only on the chat view with no menu, palette, picker or
  // confirm up (`postReplyOfferVisible`), so it never takes their keys.
  if (state.postReplyOffer && handlePostReplyOfferKey(input, key, ctx)) {
    return true;
  }
  // The mode menu is a dropdown on the composer's toolbar, so it takes
  // the keys while it is up — above the operator menu, so a keystroke
  // aimed past the dropdown closes it on the way through rather than
  // landing on both surfaces at once.
  if (state.codingModeMenu) {
    if (key.escape) {
      dispatch({ type: "coding_mode_menu_closed" });
      return true;
    }
    if (key.upArrow || key.downArrow) {
      dispatch({
        type: "coding_mode_menu_cursor_moved",
        delta: key.downArrow ? 1 : -1,
      });
      return true;
    }
    if (key.return) {
      const picked = CODING_MODES[state.codingModeMenu.cursor];
      if (picked) dispatch({ type: "coding_mode_cycled", mode: picked });
      return true;
    }
    // Anything else closes the menu and is then handled normally: a
    // dropdown that swallowed every keystroke would strand an operator
    // who opened it by accident mid-sentence.
    dispatch({ type: "coding_mode_menu_closed" });
  }
  // The menu and its leader sit above every panel guard on purpose: they are
  // the way out of a panel, so a panel must never be able to swallow them.
  if (
    handleMenuKey(input, key, {
      state,
      dispatch,
      activate: ctx.activateMenuNode,
    })
  ) {
    return true;
  }
  // Below the menu on purpose: the `ctrl+g` leader should still reach
  // the menu's chords from an open context panel, and activating a
  // destination closes the panel.
  if (
    handleContextPanelKey(input, key, {
      state,
      dispatch,
      ...(ctx.onStepPairs ? { onStepPairs: ctx.onStepPairs } : {}),
    })
  ) {
    return true;
  }
  // Same rung, same reason: the composer's route switches let ctrl-chords
  // through so the global chords stay live from inside one. They open only
  // where the composer is the surface the operator is looking at — on a
  // Manage tab the row is off screen, and a switch anchored to it would
  // be a popup with no visible owner.
  if (
    handleComposerSwitchKey(input, key, {
      state,
      dispatch,
      activate: ctx.activateComposerSwitch,
      canOpen:
        state.uiMode === "chat" &&
        !state.slashPaletteOpen &&
        !state.pendingApproval &&
        !state.themePickerOpen &&
        !state.sessionPickerOpen &&
        !state.rewindPicker &&
        !isPanelModalOpen(state),
    })
  ) {
    return true;
  }
  if (ctx.menuLeaderArmed) {
    ctx.setMenuLeaderArmed(false);
    const node = resolveLeaderChord(input, key);
    if (node) {
      ctx.activateMenuNode(node, "shortcut");
      return true;
    }
    // An unclaimed *bare* key is swallowed rather than passed on: a
    // mistyped leader must not leak a letter into the prompt or fire a
    // panel hotkey. A modified key was never a chord, though — it means
    // the operator changed their mind — so it only disarms and then falls
    // through to the bindings below, where `ctrl+c` still aborts the turn.
    if (!key.ctrl && !key.meta) return true;
  }
  if (!state.slashPaletteOpen && isMenuLeaderKey(input, key)) {
    ctx.setMenuLeaderArmed(true);
    return true;
  }
  if (
    ctx.sidebarVisible &&
    state.uiMode === "chat" &&
    state.chatFocus === "sidebar"
  ) {
    if (handleSidebarKey(input, key, ctx)) return true;
  }
  if (key.ctrl && input === "c") {
    // With text selected in the composer, Ctrl+C copies it — the
    // convention every terminal-adjacent editor follows. The editor owns
    // that; arming the quit chord here would make the same keystroke
    // mean two things at once.
    // …but only while the composer is actually FOCUSED to receive it.
    // The flag alone is not enough: it is set by a component that
    // unmounts on every Observe / Manage tab, and it survives Tab into
    // the sidebar, an open menu, or an armed leader — all states where
    // the editor's own handler is inactive. Standing down then would
    // leave Ctrl+C claimed by nobody: no abort, no quit, until focus
    // returned. Mirror the parts of `editorFocus` that can coexist with
    // a live selection.
    if (composerOwnsCtrlC(state, ctx.menuLeaderArmed)) return false;
    if (ctrlCArmed) {
      // Quit first, so the turn it stops reports `cancel_by: app`.
      callbacks.onQuit("ctrl_c");
      callbacks.onAbort();
      dispatch({ type: "quit_requested" });
      return true;
    }
    setCtrlCArmed(true);
    if (state.status === "running") {
      // ATO-4565: a running reply is stopped only after `1`, as with Esc;
      // a second Ctrl+C still quits (Claude Code, Codex CLI). Not armed
      // under the overlays Esc stands down for: a `1` typed there is theirs.
      if (abortConfirmFree(state)) dispatch({ type: "abort_armed" });
    } else if (state.status === "awaiting_approval") {
      callbacks.onAbort();
      dispatch({ type: "abort_requested" });
    } else if (state.contextCompactions[state.session.sessionId ?? ""]) {
      callbacks.onAbort();
    }
    return true;
  }
  setCtrlCArmed(false);
  // Ctrl+T flips what Enter does while a turn is running (steer <-> queue).
  // Alt/Shift/Ctrl+Enter are all "insert newline" in the editor, so the
  // mode cannot live on a Return modifier; an explicit, visible toggle is
  // the honest alternative. Guarded like the other global claims so a
  // panel modal or the palette never has the mode flipped under it, and
  // placed after the Ctrl+C disarm so a flip cannot ride an armed quit.
  if (
    key.ctrl &&
    !key.shift &&
    !key.meta &&
    input === "t" &&
    !state.pendingApproval &&
    !state.slashPaletteOpen &&
    !isPanelModalOpen(state)
  ) {
    const next = state.whileBusyMode === "steer" ? "queue" : "steer";
    dispatch({ type: "while_busy_mode_changed", mode: next });
    callbacks.onWhileBusyModePersistRequested?.(next);
    return true;
  }
  // Ctrl+P switches to the next favorite model (ATO-2169, pi's
  // app.model.cycleForward); alt+p and ctrl+shift+p to the previous one
  // (ATO-2500, model-ring-keys.ts), where the terminal can send them:
  // Option as Meta on a Mac, the kitty keyboard protocol. Free since the menu moved to Esc; the
  // editor never claims them. Same guards as Ctrl+T.
  const ringStep = modelRingKeyDirection(input, key, ctx.vimClaimsEsc);
  if (
    ringStep !== null &&
    !state.pendingApproval &&
    !state.slashPaletteOpen &&
    !isPanelModalOpen(state) &&
    ctx.onModelRingCycle
  ) {
    ctx.onModelRingCycle(ringStep);
    return true;
  }
  // Esc aborts a turn in flight — the binding the hint strip advertises
  // for the whole time `status === "running"`. It is claimed here, not
  // in the editor's own Esc handler, because the editor runs its own
  // `useInput` subscription (it stays live mid-turn so the next message
  // can be drafted) and its Esc ladder deliberately leaves abort to this
  // layer, so the key aborts once whichever subscription fires first.
  // Overlays that own Esc themselves keep it; a pending approval already
  // returned above. Between turns Esc can cancel context maintenance
  // without arming an agent-turn abort: no completed steps are being
  // discarded then. With vim on (ATO-662), the Esc that leaves INSERT or
  // drops a half-typed command is vim's alone: typing `x`, Esc, `1`
  // mid-turn must not abort, and leaving INSERT must not stop a
  // compaction. A bare Esc in NORMAL still arms the abort.
  if (
    key.escape &&
    !ctx.vimClaimsEsc &&
    (state.status === "running" || Boolean(state.contextCompactions[state.session.sessionId ?? ""])) &&
    !state.slashPaletteOpen &&
    !state.themePickerOpen &&
    !state.sessionPickerOpen &&
    !state.rewindPicker &&
    // A panel modal / confirm / wizard / focused field owns Esc for its
    // own cancel; aborting the run out from under it would make one
    // keypress do two unrelated things (and some of those surfaces run
    // their own useInput, which Ink fires regardless of ours).
    !isPanelModalOpen(state)
  ) {
    // Scroll-reset keeps its precedence: Esc with the chat scrolled away
    // from the bottom snaps back to the latest reply before doing
    // anything else — the rung this branch now runs ahead of, and the
    // reason a mid-run PageUp + Esc must not destroy the turn. Only in
    // chat mode; on a debug tab the chat is off-screen, so a stale
    // offset there would just make Esc look dead.
    if (state.uiMode === "chat" && state.chatScrollOffset > 0) {
      dispatch({ type: "chat_scroll_reset" });
      return true;
    }
    if (state.status !== "running") {
      callbacks.onAbort();
      return true;
    }
    // Esc arms; `1` below confirms. Aborting a turn throws away every
    // step it has taken, and Esc is the most reflexive key on the strip
    // — the same one that clears a draft, closes an overlay and snaps
    // the chat back. One keystroke was too cheap for the one action
    // that cannot be undone.
    dispatch({ type: "abort_armed" });
    return true;
  }
  // The confirm half, accepted two ways because the terminal decides
  // which one arrives. Esc followed by a character IS the Alt-prefix
  // encoding: press the two quickly and Ink never reports a lone Esc at
  // all, it reports `1` with `meta`. Requiring the armed flag would
  // make the chord work or not depending on how fast it was typed. So
  // `meta+1` on a running turn completes it on its own, and a `1` after
  // a reported Esc completes it too. `ctrl` is still excluded: ctrl+1
  // belongs to tab switching. In vim INSERT that Alt-prefixed `1` is the
  // Esc vim takes to leave INSERT, so it does not count (ATO-662).
  if (
    state.status === "running" &&
    input === "1" &&
    abortConfirmFree(state) &&
    !key.ctrl &&
    (state.abortArmed || (key.meta && !ctx.vimClaimsEsc))
  ) {
    callbacks.onAbort();
    dispatch({ type: "abort_requested" });
    return true;
  }
  // Anything else stands the chord down. Done before the rest of the
  // pipeline so the disarming key still does its own job: the cost of a
  // stray Esc is one keystroke that did nothing, not a mode the
  // operator has to notice and leave.
  if (state.abortArmed && !key.escape) {
    dispatch({ type: "abort_disarmed" });
  }
  if (
    state.uiMode === "chat" &&
    !state.slashPaletteOpen &&
    !state.pendingApproval
  ) {
    // ATO-4566: the empty chat's suggestion list. Ahead of the scroll,
    // which has nothing to scroll on an empty chat anyway.
    const starter = starterSuggestionKeyAction(state, input, key);
    if (starter) {
      dispatch(starter);
      return true;
    }
    if (shouldTreatArrowAsChatScroll(input, key, state)) {
      dispatch({
        type: "chat_scrolled",
        delta: key.upArrow ? CHAT_WHEEL_ARROW_DELTA : -CHAT_WHEEL_ARROW_DELTA,
      });
      return true;
    }
    if (key.pageUp) {
      dispatch({ type: "chat_scrolled", delta: CHAT_PAGE_DELTA });
      return true;
    }
    if (key.pageDown) {
      dispatch({ type: "chat_scrolled", delta: -CHAT_PAGE_DELTA });
      return true;
    }
  }
  const debugTabBusy = isPanelModalOpen(state);
  // Ctrl+N opens a fresh OS terminal window running atomic-agent in the
  // same working dir. The editor never sees ctrl-modified letters
  // (it handles only ctrl+a/e/u/k/w/c), so no keystroke is stolen.
  if (
    !debugTabBusy &&
    !state.slashPaletteOpen &&
    !state.pendingApproval &&
    key.ctrl &&
    !key.shift &&
    !key.meta &&
    input === "n"
  ) {
    callbacks.onNewWindowRequested?.();
    return true;
  }
  // Ctrl+B is the dedicated nav-cycle escape valve: it always advances
  // one nav slot forward regardless of where focus currently is. This
  // is the key power users press when they want to reach Observe /
  // Manage without first clearing sidebar focus or re-pressing Tab to
  // walk through both sidebar panes.
  if (
    !debugTabBusy &&
    !state.slashPaletteOpen &&
    !state.pendingApproval &&
    key.ctrl &&
    !key.shift &&
    !key.meta &&
    input === "b"
  ) {
    const next = cycleNavSlot(state, 1);
    applyNavSlot(dispatch, next);
    return true;
  }
  // Tab on an empty composer takes the greyed next-step suggestion
  // (ATO-1095). Ahead of the routing below, which would otherwise move
  // focus to the rail; the slash palette keeps its own Tab.
  if (
    !debugTabBusy &&
    key.tab &&
    !key.shift &&
    canAcceptNextStepSuggestion(state)
  ) {
    dispatch({ type: "next_step_suggestion_accepted" });
    return true;
  }
  // Tab / Shift+Tab routing:
  //   - In chat mode with the sidebar visible, plain Tab cycles
  //     editor → sidebar(sessions) → sidebar(tasks) → editor so the
  //     operator can reach the rail with a single key. The
  //     in-sidebar transition (sessions ↔ tasks) is handled in
  //     `handleSidebarKey`; the path here covers the "land into the
  //     sidebar from the editor" leg.
  //   - Shift+Tab always cycles nav slots backward — same key surface
  //     as before so muscle memory survives.
  //   - Outside chat (debug mode) or with sidebar collapsed, plain
  //     Tab cycles nav slots forward as a fallback so power users on
  //     narrow terminals are not stranded.
  if (
    !debugTabBusy &&
    !state.slashPaletteOpen &&
    key.tab &&
    !state.pendingApproval
  ) {
    if (key.shift) {
      const prev = cycleNavSlot(state, -1);
      applyNavSlot(dispatch, prev);
      return true;
    }
    if (
      ctx.sidebarVisible &&
      state.uiMode === "chat" &&
      state.chatFocus === "editor"
    ) {
      // Land in the sidebar at the section the operator left last.
      dispatch({ type: "chat_focus_set", focus: "sidebar" });
      return true;
    }
    const next = cycleNavSlot(state, 1);
    applyNavSlot(dispatch, next);
    return true;
  }
  return false;
}

/**
 * Last-resort Esc handling for the debug (Observe / Manage) panels,
 * called by `TuiApp` after the active panel's own key layer declined
 * the key. Esc that nobody claimed goes home to Run — the single
 * "back" gesture out of a panel, which previously did not exist (the
 * only way back was cycling Tab through every remaining sub-tab).
 *
 * Precedence is preserved by the caller passing `panelHandled`: modals,
 * search inputs, detail views and half-typed forms consume Esc in their
 * own layer first and never reach here. `editorFocus` guards the tabs
 * that leave the chat editor focused — there the editor's own input
 * hook owns Esc (scroll-reset / quit; abort is claimed earlier, by
 * `handleAppKey`) and must not double-act.
 *
 * Returns `true` when the key was consumed.
 */
export function handlePanelEscape(
  key: Key,
  opts: {
    panelHandled: boolean;
    editorFocus: boolean;
    dispatch: (action: TuiAction) => void;
  },
): boolean {
  if (!key.escape || opts.panelHandled || opts.editorFocus) return false;
  opts.dispatch({ type: "ui_mode_set", mode: "chat" });
  return true;
}

function shouldTreatArrowAsChatScroll(
  input: string,
  key: Key,
  state: TuiState,
): boolean {
  if (!key.upArrow && !key.downArrow) return false;
  if (input.length > 0) return false;
  if (state.chatFocus !== "editor") return false;
  if (state.sessionPickerOpen) return false;
  if (state.rewindPicker) return false;
  if (state.themePickerOpen) return false;
  if (state.inputValue.length > 0) return false;
  if (state.inputHistoryCursor !== null) return false;
  return true;
}

/**
 * Sidebar-focus key handler: navigates the active pane (Sessions or
 * Tasks), advances Tab through the panes, and dispatches the right
 * activation callback on Enter. Returns `true` when the key was
 * consumed so the global handler does not fall through to the
 * nav-cycle / editor pipeline.
 */
function handleSidebarKey(
  input: string,
  key: Key,
  ctx: AppKeyContext,
): boolean {
  const { state, dispatch, callbacks } = ctx;
  if (key.escape) {
    dispatch({ type: "chat_focus_set", focus: "editor" });
    return true;
  }
  // Tab cycles within the sidebar: sessions → tasks → editor (out).
  // Shift+Tab is left for the global handler so power users can step
  // back through the global nav slots from inside the rail too.
  if (key.tab && !key.shift) {
    if (state.sidebarSection === "sessions") {
      dispatch({ type: "sidebar_section_focused", section: "tasks" });
      return true;
    }
    // Already on Tasks → exit the rail and resume editor focus. Then
    // restore the section to "sessions" so the next Tab-in lands on
    // the same place the operator started.
    dispatch({ type: "chat_focus_set", focus: "editor" });
    dispatch({ type: "sidebar_section_focused", section: "sessions" });
    return true;
  }
  // Ctrl+B mirrors the VS Code gesture: drop sidebar focus back to
  // the editor without cycling through the second pane.
  if (key.ctrl && !key.shift && !key.meta && input === "b") {
    dispatch({ type: "chat_focus_set", focus: "editor" });
    return true;
  }
  // Shift+↑/↓ moves the selected session row; checked before the plain
  // arrows because Ink reports the chord with `upArrow` set as well.
  if (handleSessionMoveKey(key, ctx)) return true;
  if (key.upArrow) {
    if (state.sidebarSection === "tasks") {
      dispatch({ type: "sidebar_tasks_cursor_moved", delta: -1 });
    } else {
      dispatch({ type: "sidebar_cursor_moved", delta: -1 });
    }
    return true;
  }
  if (key.downArrow) {
    if (state.sidebarSection === "tasks") {
      dispatch({ type: "sidebar_tasks_cursor_moved", delta: 1 });
    } else {
      dispatch({ type: "sidebar_cursor_moved", delta: 1 });
      // The rail holds one page of the store. Reaching the foot of it is
      // the request for the next one — asked for after the move, so a
      // cursor already parked on the last row still asks.
      if (
        railTailInView(state.sidebarCursor + 1, state.recentSessions.length)
      ) {
        callbacks.onSessionsEndReached?.();
      }
    }
    return true;
  }
  // FINDING: deleting a thread was mouse-only, while the `[x]` is
  // painted whether or not mouse reporting is on — `/mouse off`, a
  // terminal without reporting, or simply keyboard-first operators had
  // a visible control they could not reach. Delete / `x` opens the same
  // confirmation the mark does.
  if (
    state.sidebarSection === "sessions" &&
    (key.delete || (!key.ctrl && !key.meta && input.toLowerCase() === "x"))
  ) {
    const entry = state.recentSessions[state.sidebarCursor];
    if (entry) {
      dispatch({
        type: "session_delete_requested",
        sessionId: entry.sessionId,
        preview: entry.preview,
      });
    }
    return true;
  }
  // `p` is the keyboard twin of the row's `↑`, for the same reason `x`
  // is the twin of `[x]`: the mark is painted whether or not mouse
  // reporting is on.
  if (handleSessionPinKey(input, key, ctx)) return true;
  if (key.return) {
    if (state.sidebarSection === "tasks") {
      const visible = selectSidebarTasks(state.tasksPanel.rows);
      const row = visible[state.sidebarTasksCursor] ?? visible[0];
      if (row && callbacks.onSidebarTaskActivated) {
        callbacks.onSidebarTaskActivated(row.id);
      }
      return true;
    }
    const entry = state.recentSessions[state.sidebarCursor];
    if (entry && callbacks.onSessionSwitchRequested) {
      callbacks.onSessionSwitchRequested(entry.sessionId);
    }
    return true;
  }
  // Swallow letter-keys while sidebar is focused so they do not bleed
  // into the editor through the global useInput hook.
  if (input.length > 0 && !key.ctrl && !key.meta) return true;
  return false;
}

/**
 * Apply a nav slot — the one place that knows "run" means chat mode and
 * every other slot is a debug tab. Exported so a click on a status-bar
 * pill lands the operator in exactly the same state Tab would.
 */
export function applyNavSlot(
  dispatch: (action: TuiAction) => void,
  slot: NavSlot,
): void {
  if (slot.kind === "run") {
    dispatch({ type: "ui_mode_set", mode: "chat" });
    return;
  }
  dispatch({ type: "ui_mode_set", mode: "debug" });
  dispatch({ type: "tab_changed", tab: slot.tab });
}

/**
 * Human confirmation line for a just-issued session grant, dropped into
 * the chat transcript so the operator sees the grant land in the same
 * place approval decisions surface. Active-session grants are otherwise
 * invisible until a matching request goes silent; this is the honesty at
 * the point of action while the Privacy-panel listing is a follow-up.
 */
function grantConfirmation(
  request: ApprovalRequest,
  scope: ApprovalGrantScope,
): string {
  if (scope === "always") {
    // Unlike a session grant this one is saved: say where it went.
    return `saved: ${describeAlwaysRule(request)} (rule kept in approval-rules.json in the agent's state folder)`;
  }
  if (scope === "shape" && request.commandShape) {
    return `granted: ${request.commandShape} commands for this session`;
  }
  const mcpTool = describeMcpToolGrant(request);
  if (mcpTool !== null) return `granted: ${mcpTool} for this session`;
  if (request.grantKey !== undefined) {
    return `granted: ${formatApprovalCategory(request.category)} to ${request.grantKey} for this session`;
  }
  return `granted: ${formatApprovalCategory(request.category)} for this session`;
}

/**
 * Resolve a pending approval: tell the runtime, then fold the decision
 * into the reducer (and, for a grant, print the confirmation line).
 * Shared by the key handler and the approval modal's clickable
 * buttons — one implementation, so the two can never disagree about
 * what "approve" means.
 */
export function decideApproval(
  request: ApprovalRequest,
  approved: boolean,
  ctx: {
    dispatch: (action: TuiAction) => void;
    callbacks: Pick<AppKeyCallbacks, "onApprovalDecision">;
  },
  grant?: ApprovalGrantScope,
): void {
  // Call through without a trailing `undefined`: the callback's arity
  // is observable (tests spy on it, hosts may inspect `arguments`).
  if (grant) {
    ctx.callbacks.onApprovalDecision(request.approvalId, approved, grant);
  } else {
    ctx.callbacks.onApprovalDecision(request.approvalId, approved);
  }
  ctx.dispatch({
    type: "approval_resolved",
    approvalId: request.approvalId,
    approved,
  });
  if (approved && grant) {
    ctx.dispatch({
      type: "system_message",
      text: grantConfirmation(request, grant),
    });
  }
}

/** What a keystroke means to the approval prompt, if anything. */
export type ApprovalHotkey =
  | "approve"
  | "grant_category"
  | "grant_shape"
  | "grant_always"
  | "edit_path"
  | "view_full"
  | "deny"
  | "abort";

/**
 * The chord each approval verb answers to, and the label the button
 * prints beside it.
 *
 * **Why chords and not letters.** The chat composer stays live while a
 * prompt is up — that is how an operator answers the agent in words
 * instead of a verdict — so a bare `y` is ambiguous by construction.
 * The old rule resolved it with the buffer: with nothing typed the
 * letters decided, and from the first character on every key was text.
 * That works right up until someone starts a message with "yes, but…",
 * at which point the `y` has already approved the call. A modified key
 * is never text, so the ambiguity does not arise and the buffer no
 * longer has to arbitrate.
 *
 * **Why these four letters.** Every one of them is unclaimed both by
 * the app's global chords and by the live editor underneath. That is
 * the whole constraint, and it is tighter than it looks:
 *
 *   - `ctrl+a` / `ctrl+e` / `ctrl+u` / `ctrl+k` / `ctrl+w` are the
 *     editor's own line-editing bindings (`multi-line-editor-keys.ts`).
 *     Claiming one would fix the typing collision in one direction and
 *     open it in the other — an operator mid-message would lose
 *     delete-word to a *deny*.
 *   - `ctrl+c` / `ctrl+g` / `ctrl+l` / `ctrl+n` / `ctrl+o` /
 *     `ctrl+q` / `ctrl+r` / `ctrl+t` / `ctrl+x` are global. (`ctrl+p`
 *     left this set when the menu moved to Esc, but stays off the
 *     table: a chord that meant "menu" for years must not start
 *     approving commands.)
 *   - `ctrl+s` is XOFF, which a terminal outside our raw mode (screen,
 *     an ssh hop with flow control on) can still eat.
 *
 * That leaves `ctrl+y`, `ctrl+d`, `ctrl+f` and `ctrl+b`.
 *
 * **`ctrl+n` saves an "Allow always" rule (ATO-1142), on the second
 * press (ATO-2759).** Global, but the new-window chord stands down while
 * an approval is pending (see `handleAppKey`), so a press there did
 * nothing before; it is offered only where `canGrantAlways` holds and
 * the button names the rule it saves. The rule is the one verb that
 * outlives the app, and `n` reads as "no" in this program's y/n dialogs,
 * so the first press only arms it and relabels the button; the second
 * saves. Same shape as the "press Ctrl+C again to exit" chord in Claude
 * Code and Codex. A click on the button is deliberate and saves at once.
 *
 * **`ctrl+z` pages the full command (ATO-876).** It is not a verdict,
 * so it may be the odd one out: it is offered only while the preview
 * is cut, and every press shows the next page of the whole command,
 * back to the excerpt after the last. `ctrl+v` (paste), `ctrl+j`
 * (newline), `ctrl+h` / `ctrl+i` / `ctrl+m` (backspace, tab and return
 * on most terminals) were taken; `ctrl+z` reaches the app as a key
 * because the TUI runs in raw mode, where it does not suspend.
 *
 * **Why `ctrl+b` does two jobs.** `[a]` (grant this command shape) is
 * offered only for a `shell` request, and `[e]` (edit the target path)
 * only where `redirectablePath` is set — which `os.fs.write` is the
 * only tool that does. The two can never be on screen together, so
 * they are one slot in the prompt and one chord on the keyboard. The
 * button says which one it currently is; `approval-key-arbitration`
 * pins the exclusivity so a future tool cannot quietly break it.
 */
export const APPROVAL_CHORDS = {
  approve: "y",
  deny: "d",
  grantCategory: "f",
  /** Shape grant and path edit share this — see above. */
  contextual: "b",
  /** Next page of a cut preview; only while the preview is cut. */
  viewFull: "z",
  /** Save an "Allow always" rule; only where `canGrantAlways` holds. */
  grantAlways: "n",
} as const;

/**
 * Resolve a keystroke against the pending approval prompt — the single
 * place that decides whether a key is a *decision* or ordinary *text*.
 *
 * Both key layers consult this: `handleApprovalKey` to act, and the
 * composer's `claimKey` guard to stand down. One function, so the two
 * can never disagree and double-handle a keystroke.
 */
export function approvalHotkey(
  state: TuiState,
  input: string,
  key: Key,
  vimClaimsEsc = false,
): ApprovalHotkey | null {
  const request = state.pendingApproval;
  if (!request) return null;
  // Never a verdict on another session's request — same scope guard as
  // `handleAppKey`, kept here too because the composer's claimKey
  // consults this function directly.
  if (request.sessionId !== state.session.sessionId) return null;
  // The target field owns every key while it is open.
  if (state.approvalPathDraft !== null) return null;
  // A secret the person types (ATO-2486): the masked field takes the
  // typing; Esc and the deny chord skip it, nothing approves it.
  if (isShellSecretRequest(request)) {
    if (key.escape) return "deny";
    return key.ctrl && !key.meta && input.toLowerCase() === APPROVAL_CHORDS.deny ? "deny" : null;
  }
  // Esc keeps the old rule, and keeps it for the old reason: it is the
  // editor's "clear the draft" key too, so only an empty buffer lets it
  // abort the run. Unlike the letters it was never a *decision* — the
  // worst a misread Esc does is throw away a half-typed message.
  // With vim on, an Esc that only leaves INSERT (or drops a half-typed
  // command) is never the answer either (ATO-662).
  if (key.escape) {
    return vimClaimsEsc || state.inputValue.length > 0 ? null : "abort";
  }
  // Everything else is a chord. `meta` is excluded rather than ignored:
  // alt+y on a Mac terminal is a character, not a verdict.
  if (!key.ctrl || key.meta) return null;
  const lower = input.toLowerCase();
  // A question (ATO-489) is answered from the composer, never approved.
  if (lower === APPROVAL_CHORDS.approve) {
    return request.category === "user_question" ? null : "approve";
  }
  if (lower === APPROVAL_CHORDS.deny) return "deny";
  if (lower === APPROVAL_CHORDS.grantCategory && canGrantCategory(request)) {
    return "grant_category";
  }
  if (lower === APPROVAL_CHORDS.grantAlways && canGrantAlways(request)) {
    return "grant_always";
  }
  if (lower === APPROVAL_CHORDS.contextual) {
    if (canGrantShape(request)) return "grant_shape";
    if (canEditPath(request)) return "edit_path";
  }
  if (lower === APPROVAL_CHORDS.viewFull && approvalPreviewTruncated(request)) {
    return "view_full";
  }
  return null;
}

/** Whether this request offers a retarget (`[e]`). */
export function canEditPath(request: ApprovalRequest): boolean {
  return (
    typeof request.redirectablePath === "string" &&
    request.redirectablePath.length > 0
  );
}

/**
 * Approve the pending call at `path` instead of the proposed target.
 * The prompt closes here; whether that path needs another prompt is the
 * tool's call, not the UI's — a target on a different rung of the
 * ladder comes back as a fresh request.
 */
export function submitApprovalPath(
  request: ApprovalRequest,
  path: string,
  ctx: {
    dispatch: (action: TuiAction) => void;
    callbacks: Pick<AppKeyCallbacks, "onApprovalRetarget">;
  },
): void {
  ctx.callbacks.onApprovalRetarget?.(request.approvalId, path);
  ctx.dispatch({ type: "approval_path_edit_closed" });
  ctx.dispatch({
    type: "approval_resolved",
    approvalId: request.approvalId,
    approved: true,
  });
}

/**
 * Keys for the "delete the session?" dialog. `y` deletes, `n` / Esc
 * cancels, ←/→ and Tab move between the two controls, Enter runs the
 * focused one — which starts on Cancel, so a reflexive Enter is a
 * no-op rather than a lost thread.
 *
 * Every other key is swallowed: while a destructive confirmation is up,
 * a stray letter must not reach the rail or the composer behind it.
 */
function handleSessionDeleteKey(
  input: string,
  key: Key,
  ctx: AppKeyContext,
): boolean {
  const { state, dispatch, callbacks } = ctx;
  const confirm = state.sessionDelete;
  if (!confirm) return false;
  // Ctrl+C is "stop everything", and while this dialog was up it reached
  // no layer at all — the operator could not abort a running turn or arm
  // the quit chord without dismissing the dialog first. Close it and let
  // the global handler have the key.
  if (key.ctrl && input === "c") {
    dispatch({ type: "session_delete_closed" });
    return false;
  }
  if (key.ctrl || key.meta) return false;
  const lower = input.toLowerCase();
  const close = (): void => dispatch({ type: "session_delete_closed" });
  if (key.escape || lower === "n") {
    close();
    return true;
  }
  if (lower === "y") {
    callbacks.onSessionDeleteConfirmed?.(confirm.sessionId);
    close();
    return true;
  }
  if (key.leftArrow || key.rightArrow || key.tab) {
    dispatch({
      type: "session_delete_cursor_set",
      cursor: confirm.cursor === "yes" ? "cancel" : "yes",
    });
    return true;
  }
  if (key.return) {
    if (confirm.cursor === "yes") {
      callbacks.onSessionDeleteConfirmed?.(confirm.sessionId);
    }
    close();
    return true;
  }
  return true;
}

function handleApprovalKey(
  input: string,
  key: Key,
  request: ApprovalRequest,
  ctx: AppKeyContext,
): boolean {
  // Ctrl+C keeps aborting even with a draft in the buffer: it is the
  // "stop everything" key, not a prompt answer.
  if (key.ctrl && input === "c") {
    ctx.callbacks.onApprovalAborted?.(request.approvalId);
    decideApproval(request, false, ctx);
    ctx.callbacks.onAbort();
    ctx.dispatch({ type: "abort_requested" });
    return true;
  }
  switch (approvalHotkey(ctx.state, input, key, ctx.vimClaimsEsc)) {
    case "approve":
      decideApproval(request, true, ctx);
      return true;
    case "grant_category":
      decideApproval(request, true, ctx, "category");
      return true;
    case "grant_shape":
      decideApproval(request, true, ctx, "shape");
      return true;
    case "grant_always":
      // The rule is saved for the project and outlives the app, and
      // ctrl+n means "new window" everywhere else, so the first press
      // only arms it; the second one saves (ATO-2759).
      if (ctx.state.approvalAlwaysArmed !== request.approvalId) {
        ctx.dispatch({ type: "approval_always_armed", approvalId: request.approvalId });
        return true;
      }
      decideApproval(request, true, ctx, "always");
      return true;
    case "edit_path":
      ctx.dispatch({
        type: "approval_path_edit_opened",
        path: request.redirectablePath ?? "",
      });
      return true;
    case "view_full":
      ctx.dispatch({ type: "approval_preview_paged" });
      return true;
    case "deny":
      decideApproval(request, false, ctx);
      return true;
    case "abort":
      decideApproval(request, false, ctx);
      ctx.callbacks.onAbort();
      ctx.dispatch({ type: "abort_requested" });
      return true;
    default:
      return false;
  }
}
