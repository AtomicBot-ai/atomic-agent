import {
  dispatchSlashCommand,
  ENHANCE_USAGE,
  type SlashDispatchResult,
} from "./commands/slash-command-handler.js";
import { runRunModeVerb } from "./commands/run-mode-verb.js";
import { runModelModeCommand } from "./commands/model-mode-command.js";
import { runModelRingCommand } from "./model-ring/model-ring-actions.js";
import { runPersonaCommand } from "./commands/persona-command.js";
import { queueMoveLine } from "./commands/queue-move-command.js";
import { describeThinkLevel } from "./commands/think-command.js";
import {
  parseSlashCommand,
  slashPrefix,
} from "./commands/slash-command-parser.js";
import {
  filterSlashCommands,
  resolveSlashCommand,
  skillSlashCommands,
} from "./commands/slash-commands.js";
import type { TuiAction } from "./tui-action.js";
import { formatTuiStatus } from "./status-snapshot-tui.js";
import { formatWhy } from "./why-snapshot-tui.js";
import { runUsageHistoryCommand } from "./commands/usage-history-command.js";
import { isKnownLocalModelId } from "../local-llm/index.js";
import { NOTHING_TO_RESUME } from "./interrupted-turn-notice.js";
import {
  isThemeName,
  setActiveTheme,
  THEME_NAMES,
  THEMES,
} from "./theme/theme.js";
import type { TuiAppCallbacks } from "./tui-app.js";
import { runExternalEdit } from "./editor/index.js";
import {
  describeUserQuestionAnswer,
  parseTypedUserQuestionAnswer,
} from "../approval/user-question.js";
import type { WhileBusySubmitMode } from "../config/index.js";
import {
  canAcceptMessage,
  canTypeMessage,
  type TuiState,
} from "./tui-state.js";
import { pickerQuery, visiblePickerSessions } from "./session-rail/session-search.js";
import { approvalSessionOnScreen } from "./commands/command-shell-session.js";
import { submitWhenShellDone } from "./commands/command-shell-submit.js";
import { isShellSecretRequest } from "./secret-input/secret-input-keys.js";

type Dispatch = (action: TuiAction) => void;

/**
 * Pure-ish submit pipeline: inspects the current TUI state and the
 * editor buffer, then either dispatches a reducer action, forwards a
 * message to the orchestrator, or runs a slash command. Kept out of
 * `tui-app.tsx` so the app shell stays under the 300-LOC budget and the
 * submit logic is unit-reachable.
 */
export function handleEditorSubmit(
  buffer: string,
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  if (state.themePickerOpen) {
    handleThemePickerSubmit(state, dispatch, callbacks);
    return;
  }

  if (state.sessionPickerOpen) {
    handleSessionPickerSubmit(state, dispatch, callbacks);
    return;
  }

  if (state.rewindPicker) {
    handleRewindPickerSubmit(state, dispatch, callbacks);
    return;
  }

  const trimmed = buffer.trim();
  if (trimmed.length === 0) return;

  /**
   * 1) `/name` or `/name args` for a **registered** command: run from the
   *    live buffer first, independent of palette state (avoids stale
   *    `slashQuery` / wrong highlight on Enter).
   * 2) Unknown `/token`: show an error, never treat as a user message.
   * 3) Palette: partial input (`/h`, or `/` only) uses the highlight.
   * 4) A lone `/` with no palette is a no-op (never send to the model).
   */
  if (trimmed.startsWith("/")) {
    const parsed = parseSlashCommand(trimmed);
    if (parsed !== null) {
      const resolved = resolveSlashCommand(parsed.name, skillSlashCommands(state.skillsPanel));
      if (resolved !== null) {
        runSlashCommand(trimmed, state, dispatch, callbacks);
        return;
      }
      if (parsed.name.length > 0) {
        runSlashCommand(trimmed, state, dispatch, callbacks);
        return;
      }
    }
  }

  if (state.slashPaletteOpen) {
    const query = slashPrefix(trimmed) ?? "";
    const completions = filterSlashCommands(query, skillSlashCommands(state.skillsPanel));
    const maxRow = Math.max(0, completions.length - 1);
    const safeCursor = Math.min(state.slashPaletteCursor, maxRow);
    const chosen = completions[safeCursor];
    if (chosen) {
      runSlashCommand(`/${chosen.name}`, state, dispatch, callbacks, "palette");
      return;
    }
  }

  if (trimmed.startsWith("/")) {
    return;
  }

  // A secret a shell job asks for (ATO-2486) is typed into its masked
  // field, never here: composer text must not become a steer or a deny
  // reason while one is up (the composer is unfocused then; this keeps
  // a stray submit honest).
  if (isShellSecretRequest(state.pendingApproval)) return;

  // An `ask_user` question (ATO-489): what was typed is the answer, a
  // number, several, or the person's own words. One that does not fit
  // keeps the question open and says why.
  const question = state.pendingApproval?.question;
  if (
    question &&
    state.pendingApproval &&
    state.pendingApproval.sessionId === state.session.sessionId &&
    callbacks.onQuestionAnswer
  ) {
    const { approvalId } = state.pendingApproval;
    const answer = parseTypedUserQuestionAnswer(question, trimmed);
    if (typeof answer === "string") {
      dispatch({ type: "system_message", text: `Not an answer to the question: ${answer}.` });
      return;
    }
    callbacks.onQuestionAnswer(approvalId, answer);
    dispatch({ type: "approval_resolved", approvalId, approved: true });
    dispatch({ type: "system_message", text: `You answered. ${describeUserQuestionAnswer(answer)}` });
    return;
  }

  // A prompt is waiting for a verdict and the operator typed prose
  // instead. That IS the verdict: this one call is denied with their
  // words as the reason — so the model reads "put it in ~/Documents"
  // rather than a bare refusal — and the same text lands in the running
  // turn, which keeps going. Slash commands are handled above and stay
  // local to the TUI, so `/privacy` under a prompt is still just
  // `/privacy`.
  // Scoped to the visible session's own request: typed prose must never
  // become the model-visible deny reason for a question some background
  // thread asked (the reducer keeps foreign requests out of the slot;
  // this guard keeps the submit honest even if one slipped in). A
  // foreign request falls through to the ordinary steer/queue path.
  if (
    state.pendingApproval &&
    state.pendingApproval.sessionId === state.session.sessionId &&
    callbacks.onApprovalReply
  ) {
    const { approvalId } = state.pendingApproval;
    dispatch({ type: "message_steered", text: trimmed });
    callbacks.onApprovalReply(approvalId, trimmed);
    // The reply IS the verdict, so the prompt has to close here. Without
    // this the runtime resolves the call but the UI stays in approval
    // mode forever: `handleAppKey` keeps routing every key into
    // `handleApprovalKey` (no menu, no Tab, no quit chord) and
    // `modalOwnsInput` keeps every base-layer click inert.
    dispatch({ type: "approval_resolved", approvalId, approved: false });
    return;
  }

  // A turn is already in flight. Two ways to land the message, chosen
  // by `whileBusyMode` (Ctrl+T, or `/steer` / `/queue` for one message):
  //   steer — fold it into the running turn at its next step boundary
  //   queue — park it and run it as its own turn afterwards
  // Either way it is never dropped, which is the whole point.
  if (!canAcceptMessage(state)) {
    if (!canTypeMessage(state)) return;
    submitWhileBusy(trimmed, state.whileBusyMode, dispatch, callbacks);
    return;
  }
  dispatch({ type: "message_submitted" });
  // `@path` mentions of files in the working directory are inlined here
  // (src/mentions/; a promise while `@diff`, `@git:N`, a link or
  // `@problems` are read, sent in order by the host). Only on this idle path: a steer or a queued
  // message is matched back to its pending strip entry by its text, so
  // those keep their `@path` as words the model can read itself.
  const expanded = callbacks.expandFileMentions?.(trimmed) ?? trimmed;
  if (typeof expanded === "string") callbacks.onMessageSubmitted(expanded);
  else if (callbacks.onMessageSubmittedLater) callbacks.onMessageSubmittedLater(expanded);
  else void expanded.then((text) => callbacks.onMessageSubmitted(text), () => callbacks.onMessageSubmitted(trimmed));
}

/**
 * Commit the highlighted theme from the interactive picker: the palette was
 * already live-previewed by the arrow handlers, so here we just persist the
 * choice, store the name (re-render), and close the overlay. Esc handling
 * (revert) lives in the app shell's `onEscape`.
 */
function handleThemePickerSubmit(
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  const name = THEME_NAMES[state.themePickerCursor];
  if (name) {
    setActiveTheme(THEMES[name]);
    callbacks.onThemePersistRequested?.(name);
    dispatch({ type: "theme_set", name });
  }
  dispatch({ type: "theme_picker_closed" });
  dispatch({ type: "input_changed", value: "" });
}

function handleSessionPickerSubmit(
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  // ATO-1153: the rows on screen, narrowed by the typed search if any.
  const rows = visiblePickerSessions(state, callbacks.searchSessions);
  const entry = rows[Math.min(state.sessionPickerCursor, rows.length - 1)];
  if (entry && callbacks.onSessionSwitchRequested) {
    // The search is not a draft: put the draft back before the switch
    // parks the buffer with the thread being left (ATO-37).
    if (state.inputValue !== state.sessionPickerDraft) {
      dispatch({ type: "input_changed", value: state.sessionPickerDraft });
    }
    // No clear after this one: the switch has already parked the buffer
    // with the thread being left and put the target's own draft in it
    // (`session_switched`), and clearing now would throw that away.
    callbacks.onSessionSwitchRequested(entry.sessionId);
    return;
  }
  // A search that matches nothing: Enter waits for a better one.
  if (!entry && pickerQuery(state).trim().length > 0) return;
  dispatch({ type: "session_picker_closed" });
  dispatch({ type: "input_changed", value: "" });
}

/**
 * Enter on the `/rewind` picker (ATO-1057). On the list it picks the
 * highlighted question and asks the orchestrator what a rewind there
 * would touch; the box then offers "Chat and files / Chat only / Files
 * only" (ATO-2467). Enter on a choice closes the box and hands it to
 * the orchestrator, which does it or says in the chat why it could not.
 * Enter while the files are still being checked does nothing.
 */
function handleRewindPickerSubmit(
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  const picker = state.rewindPicker;
  if (!picker) return;
  const choice = picker.choice;
  if (choice) {
    if (choice.facts === null) return;
    const scope = choice.options[choice.cursor];
    dispatch({ type: "rewind_picker_closed" });
    if (scope !== undefined) {
      callbacks.onRewindScopeChosen?.(choice.point.turnIndex, choice.point.text, scope);
    }
    return;
  }
  const point = picker.points[picker.cursor];
  if (!point || !callbacks.onRewindRequested) {
    dispatch({ type: "rewind_picker_closed" });
    return;
  }
  dispatch({ type: "rewind_choice_requested", point });
  callbacks.onRewindRequested(point.turnIndex, point.text);
}

/**
 * Bare `/enhance`. From the menu the composer still holds the person's
 * draft, so that is what gets enhanced; typed or picked in the palette
 * the buffer is the command itself, and the answer is the usage line.
 * Either way the buffer is left as it was.
 */
function runEnhanceCurrentDraft(
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  const draft = state.inputValue.trim();
  if (draft.length === 0 || draft.startsWith("/")) {
    dispatch({ type: "runtime_info", line: ENHANCE_USAGE });
    dispatch({ type: "system_message", text: ENHANCE_USAGE });
    // A buffer holding the command itself (`/enhance`, or `/enh` from the
    // palette) has done its job; an empty one has nothing to clear.
    if (draft.length > 0) dispatch({ type: "input_changed", value: "" });
    return;
  }
  dispatch({ type: "input_changed", value: draft });
  callbacks.onPromptEnhanceRequested?.(draft);
}

/**
 * The message a skill or plugin command turns into. A plugin command is
 * rendered from its template (`$ARGUMENTS`, `$1`..`$9`) and then sent
 * exactly as if the user had typed it.
 */
function prepareInvocationText(result: SlashDispatchResult, callbacks: TuiAppCallbacks, state: TuiState): string | Promise<string> {
  if (result.messageText !== undefined) return result.messageText;
  if (result.skillInvocation) {
    if (!callbacks.prepareSkillInvocation) throw new Error("Skill invocation is unavailable");
    const { name, input } = result.skillInvocation;
    return callbacks.prepareSkillInvocation(name, input);
  }
  if (!result.pluginCommandInvocation || !callbacks.preparePluginCommand) throw new Error("Plugin commands are unavailable");
  const { name, args } = result.pluginCommandInvocation;
  // An own command with shell lines (ATO-2441) comes back as a promise; they ask in the chat on screen.
  const text = callbacks.preparePluginCommand(name, args, approvalSessionOnScreen(state));
  if (typeof text !== "string") return text;
  if (text.trim().length === 0) throw new Error(`plugin command /${name} rendered an empty message`);
  return text;
}

/**
 * Count a built-in slash command as `ui_action` (ATO-1465): only the
 * registry's canonical name (`/report`, an alias counts as its command),
 * never the arguments. Skills, plugin commands and unknown input are not
 * reported, since their names are the operator's own. The runtime drops
 * the event while analytics is off.
 */
export function reportBuiltInSlashCommand(
  raw: string,
  via: "slash" | "palette" | "menu",
  callbacks: Pick<TuiAppCallbacks, "onUiAction">,
): void {
  if (!callbacks.onUiAction) return;
  const parsed = parseSlashCommand(raw);
  if (parsed === null) return;
  const builtIn = resolveSlashCommand(parsed.name);
  if (builtIn === null) return;
  try {
    callbacks.onUiAction(`/${builtIn.name}`, via);
  } catch {
    // Analytics must never get in the way of the command.
  }
}

export function runSlashCommand(
  raw: string,
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
  /** How the command was run; `menu` is also what `/feedback` reads (ATO-1467). */
  via: "slash" | "palette" | "menu" = "slash",
): void {
  reportBuiltInSlashCommand(raw, via, callbacks);
  const result: SlashDispatchResult = dispatchSlashCommand(raw, skillSlashCommands(state.skillsPanel));
  if (result.skillInvocation || result.pluginCommandInvocation || result.messageText !== undefined) {
    if (!canTypeMessage(state)) return;
    try {
      const text = prepareInvocationText(result, callbacks, state);
      dispatch({ type: "slash_palette_closed" });
      if (typeof text !== "string") {
        submitWhenShellDone(text, result.pluginCommandInvocation?.name ?? "command", state, dispatch, callbacks, submitWhileBusy);
      } else if (canAcceptMessage(state)) {
        dispatch({ type: "message_submitted" });
        callbacks.onMessageSubmitted(text);
      } else {
        submitWhileBusy(text, state.whileBusyMode, dispatch, callbacks);
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      dispatch({ type: "system_message", text });
      callbacks.onSkillsRefreshRequested?.();
    }
    return;
  }
  if (result.triggerDebugBundleDump) {
    callbacks.onDebugBundleExportRequested?.(state);
  }
  if (result.triggerIssueReport) {
    callbacks.onIssueReportRequested?.();
  }
  if (result.openUrl) {
    callbacks.onOpenUrlRequested?.(result.openUrl);
  }
  if (result.feedbackVerb) {
    callbacks.onFeedbackRequested?.(
      result.feedbackVerb,
      via === "menu" ? "menu" : undefined,
    );
  }
  if (result.triggerUninstallPlan) {
    callbacks.onUninstallPlanRequested?.();
  }
  if (result.triggerOnboardingRerun) {
    runOnboardingRerun(state, dispatch, callbacks);
  }
  // Swap the active palette before dispatching `theme_set` so the forced
  // re-render reads the new colours through the theme proxy, then persist the
  // choice to the user config (`/theme <name>` direct path).
  if (result.setThemeName && isThemeName(result.setThemeName)) {
    setActiveTheme(THEMES[result.setThemeName]);
    callbacks.onThemePersistRequested?.(result.setThemeName);
  }
  // Bare `/steer` / `/queue` are the persisting form, so they take the same
  // callback as Ctrl+T (`app-key-bindings.ts`) and land in the same
  // `persistUserWhileBusySubmit` helper — one write path, one error path.
  // `/steer <msg>` sets `submitWhileBusy` instead and never reaches here,
  // which is what keeps a one-off from moving the default.
  if (result.setWhileBusyMode) {
    callbacks.onWhileBusyModePersistRequested?.(result.setWhileBusyMode);
  }
  for (const action of result.actions) {
    if (routeOrchestratorAction(action, callbacks)) continue;
    dispatch(action);
  }
  if (result.systemMessage) {
    dispatch({ type: "runtime_info", line: result.systemMessage });
    dispatch({ type: "system_message", text: result.systemMessage });
  }
  if (result.clearBuffer) dispatch({ type: "input_changed", value: "" });
  dispatch({ type: "slash_palette_closed" });
  if (result.submitWhileBusy) {
    const { mode, text } = result.submitWhileBusy;
    // `/steer foo` / `/queue foo` on an idle session is just "send foo".
    if (canAcceptMessage(state)) {
      dispatch({ type: "message_submitted" });
      callbacks.onMessageSubmitted(text);
    } else if (canTypeMessage(state)) {
      submitWhileBusy(text, mode, dispatch, callbacks);
    } else {
      // Quitting: nothing can run this message any more. Say so instead
      // of clearing the buffer over a silent drop.
      dispatch({
        type: "system_message",
        text: `quitting — "${text}" was not sent`,
      });
    }
  }
  if (result.queueVerb)
    runQueueVerb(result.queueVerb, state, dispatch, callbacks);
  if (result.queueMove) {
    // ATO-2476: `/queue next` / `/queue move` reorder what is parked.
    const line = queueMoveLine(result.queueMove, state.queuedMessages, (from, to) =>
      callbacks.onQueueMoveRequested?.(from, to) ?? false);
    dispatch({ type: "runtime_info", line });
    dispatch({ type: "system_message", text: line });
  }
  if (result.triggerStatusSnapshot) {
    const text = formatTuiStatus(state, Date.now());
    dispatch({ type: "runtime_info", line: text.split("\n")[0] ?? text });
    dispatch({ type: "system_message", text });
  }
  if (result.triggerWhySnapshot) {
    dispatch({ type: "system_message", text: formatWhy(state) });
  }
  if (result.usageHistoryArgs !== undefined) runUsageHistoryCommand(result.usageHistoryArgs, dispatch);   // ATO-2442
  if (result.runModeVerb)
    runRunModeVerb(result.runModeVerb, state, dispatch, callbacks);
  if (result.modelModeCommand) {
    runModelModeCommand(result.modelModeCommand, dispatch);
    callbacks.onSkillsRefreshRequested?.();
  }
  if (result.modelRingCommand) runModelRingCommand(result.modelRingCommand, state, dispatch);
  if (result.personaCommand) runPersonaCommand(result.personaCommand, dispatch);
  // ATO-490: `/think`. The level reaches the orchestrator, which sends it on the next turns.
  if (result.reasoningLevel !== undefined) callbacks.onReasoningLevelChanged?.(result.reasoningLevel);
  if (result.thinkShow) {
    dispatch({ type: "system_message", text: describeThinkLevel(state.reasoningLevel ?? "auto") });
  }
  if (result.learnCommand) {
    if (callbacks.onLearnCommand) callbacks.onLearnCommand(result.learnCommand);
    else dispatch({ type: "system_message", text: "learned skills are not available here" });
  }
  if (result.fusionWorkerAction !== undefined) {
    const worker = result.fusionWorkerAction;
    if (state.session.sessionId === null || callbacks.onFusionWorkerAction === undefined) {
      dispatch({ type: "system_message", text: "no fusion worker is running here" });
    } else {
      callbacks.onFusionWorkerAction(
        state.session.sessionId,
        worker.taskId,
        worker.action,
        worker.action === "steer" ? worker.text : undefined,
      );
    }
  }
  if (result.fusionRunAction !== undefined) {
    runFusionRunAction(result.fusionRunAction, state, dispatch, callbacks);
  }
  if (result.resumeInterruptedTurn) {
    runResumeInterruptedTurn(state, dispatch, callbacks);
  }
  if (result.backgroundJobsCommand !== undefined) {
    // ATO-2437: `/ps`, `/stop`; the runtime answers with the line to show.
    const text =
      callbacks.onBackgroundJobsCommand?.(state.session.sessionId, result.backgroundJobsCommand) ??
      "no background jobs in this chat";
    dispatch({ type: "system_message", text });
  }
  if (result.runModeWorkers !== undefined) {
    callbacks.onFusionWorkersChangeRequested?.(result.runModeWorkers);
  }
  if (result.runModeRole !== undefined) {
    callbacks.onFusionRoleChangeRequested?.(result.runModeRole.role, result.runModeRole.pin);
  }
  if (result.runModeListRoles) callbacks.onFusionRolesListRequested?.();
  if (result.runModeAutoPlace !== undefined) {
    callbacks.onFusionAutoPlaceChangeRequested?.(result.runModeAutoPlace.on, result.runModeAutoPlace.providerId);
  }
  if (result.compactionVerb) callbacks.onCompactionRequested?.(result.compactionVerb, result.compactionInstructions);
  if (result.mcpAuthVerb) {
    callbacks.onMcpAuthRequested?.(result.mcpAuthVerb.name, result.mcpAuthVerb.action);
  }
  if (result.goalCommand) callbacks.onGoalCommand?.(result.goalCommand);
  if (result.enhancePromptText !== undefined) {
    callbacks.onPromptEnhanceRequested?.(result.enhancePromptText);
  }
  if (result.enhanceCurrentDraft) runEnhanceCurrentDraft(state, dispatch, callbacks);
  if (result.sideQuestionText !== undefined) {
    callbacks.onSideQuestionRequested?.(result.sideQuestionText);
  }
  if (result.councilCommand) callbacks.onCouncilCommand?.(result.councilCommand);
  if (result.externalEdit) runExternalEdit(result.externalEdit, state, dispatch, callbacks);
  if (result.triggerNewWindow) callbacks.onNewWindowRequested?.();
  if (result.triggerAbort) callbacks.onAbort();
  if (result.triggerQuit) {
    callbacks.onAbort();
    callbacks.onQuit();
  }
  if (result.triggerSessionPicker) callbacks.onSessionPickerRequested?.();
  if (result.sessionsTrash) callbacks.onSessionsTrashRequested?.(result.sessionsTrash);
  if (result.triggerSessionNew) {
    if (result.sessionNewWorktree) callbacks.onSessionNewRequested?.({ worktree: true });
    else callbacks.onSessionNewRequested?.();
  }
  if (result.triggerRewindPicker) callbacks.onRewindPickerRequested?.();
  if (result.chatExport) callbacks.onChatExportRequested?.(result.chatExport);
  if (result.localServersArgs) callbacks.onLocalServersRequested?.(result.localServersArgs);
  if (result.triggerIncognitoSession === true) callbacks.onIncognitoSessionRequested?.();
  if (result.triggerMemoryDump) callbacks.onMemoryDumpRequested?.();
  if (result.triggerSkillCatalogDump) callbacks.onSkillCatalogRequested?.();
  if (result.persistLlamaUrl) {
    callbacks.onPersistLlamaUrl?.(result.persistLlamaUrl);
  }
  if (result.taskCancelId)
    callbacks.onTaskCancelConfirmed?.(result.taskCancelId);
  if (result.taskRunId) callbacks.onTaskRunNowRequested?.(result.taskRunId);
  if (result.skillEnableName)
    callbacks.onSkillEnableRequested?.(result.skillEnableName);
  if (result.skillDisableName)
    callbacks.onSkillDisableRequested?.(result.skillDisableName);
  if (result.skillHubBrowse) callbacks.onSkillHubOpen?.();
  if (result.skillHubSearchQuery !== undefined) {
    callbacks.onSkillHubSearch?.(result.skillHubSearchQuery);
  }
  if (result.skillHubInstallId)
    callbacks.onSkillHubInstall?.(result.skillHubInstallId);
  if (result.localModelsPullModelId) {
    if (isKnownLocalModelId(result.localModelsPullModelId)) {
      callbacks.onLocalModelsPullRequested?.(result.localModelsPullModelId, undefined, "other");
    } else {
      reportUnknownLocalModel(result.localModelsPullModelId, dispatch);
    }
  }
  if (result.localModelsEngine) callbacks.onLocalModelsEngineRequested?.(result.localModelsEngine);
  if (result.localModelsUseModelId) {
    if (isKnownLocalModelId(result.localModelsUseModelId)) {
      callbacks.onLocalModelsSetActiveRequested?.(result.localModelsUseModelId, "other");
    } else {
      reportUnknownLocalModel(result.localModelsUseModelId, dispatch);
    }
  }
  if (result.localModelsUpgradeVerb !== undefined)
    callbacks.onLocalModelsUpgradeRequested?.(result.localModelsUpgradeVerb);
  if (result.triggerLocalModelsStatus)
    void callbacks.onLocalModelsStatusRequested?.();
  if (result.telegramVerb) {
    runTelegramVerb(result.telegramVerb, callbacks);
  }
  if (result.analyticsVerb) {
    switch (result.analyticsVerb) {
      case "enable":
        void callbacks.onAnalyticsSetEnabledRequested?.(true);
        break;
      case "disable":
        void callbacks.onAnalyticsSetEnabledRequested?.(false);
        break;
      case "status":
        callbacks.onPrivacyRefreshRequested?.();
        break;
    }
  }
  if (result.mouseVerb) {
    callbacks.onMouseSupportRequested?.(
      result.mouseVerb === "status" ? null : result.mouseVerb === "on",
    );
  }
  // `/steps`: the toggle needs the live value, which the pure dispatcher
  // does not have. Applied here, then written to `tui.showSteps`.
  if (result.showStepsVerb) {
    const on =
      result.showStepsVerb === "toggle"
        ? !state.showSteps
        : result.showStepsVerb === "on";
    dispatch({ type: "show_steps_set", on });
    callbacks.onShowStepsPersistRequested?.(on);
  }
  // `/verbose`: same shape as `/steps`, written to `tui.verboseSteps`.
  if (result.verboseStepsVerb) {
    const on =
      result.verboseStepsVerb === "toggle"
        ? !state.verboseSteps
        : result.verboseStepsVerb === "on";
    dispatch({ type: "verbose_steps_set", on });
    callbacks.onVerboseStepsPersistRequested?.(on);
    dispatch({
      type: "system_message",
      text: on
        ? "verbose steps on: each finished step gets a plain note under its tool card (/verbose off to hide)"
        : "verbose steps off",
    });
  }
  // `/pet` (ATO-2513): same shape as `/verbose`, written to `tui.pet`.
  if (result.petVerb) {
    const on = result.petVerb === "toggle" ? !state.pet : result.petVerb === "on";
    dispatch({ type: "pet_set", on });
    callbacks.onPetPersistRequested?.(on);
    dispatch({
      type: "system_message",
      text: on
        ? "pet on: it sits in the top bar and shows what the agent is doing (/pet off to hide)"
        : "pet off",
    });
  }
  // `/vim`: same shape as `/steps`, written to `tui.vimMode` (ATO-662).
  if (result.vimVerb) {
    const on =
      result.vimVerb === "toggle" ? !state.vimMode : result.vimVerb === "on";
    dispatch({ type: "vim_mode_set", on });
    callbacks.onVimModePersistRequested?.(on);
  }
  // `/llm fallback local-first on|off` (ATO-2434): the write is the
  // Fallback orchestrator's; the pane the actions opened shows the result.
  if (result.fallbackLocalFirst !== undefined) {
    callbacks.onFallbackLocalFirstSetRequested?.(result.fallbackLocalFirst);
  }
}

/**
 * `/model pull <id>` and `/model use <id>` with an id outside the
 * catalog used to open the LLM tab and do nothing else, which reads as
 * a hang. Say why nothing is happening.
 */
function reportUnknownLocalModel(id: string, dispatch: Dispatch): void {
  const text = `unknown local model "${id}" — the LLM tab lists the catalog ids`;
  dispatch({ type: "runtime_info", line: text });
  dispatch({ type: "system_message", text });
}

/**
 * Slash actions whose only handler is an orchestrator on the event bus.
 *
 * Dispatch feeds the React reducer only; the bus the orchestrators
 * listen on is bridged into the reducer one way
 * (`bus.subscribe(dispatch)`), so a request like these, dispatched,
 * is a reducer no-op that never reaches the code that does the work.
 * Each one goes through the callback `tui-command` binds to the
 * orchestrator method instead. Returns true when the action was
 * routed (and must not be dispatched as well).
 *
 * `slash-bus-routing.test.ts` fails when a slash command starts
 * emitting a bus-handled action that is not routed here.
 */
function routeOrchestratorAction(
  action: TuiAction,
  callbacks: TuiAppCallbacks,
): boolean {
  switch (action.type) {
    case "providers_set_active_text":
      // `/llm provider <id>`: the switch (registry swap, config write,
      // feed line, route chip) is `ProvidersOrchestrator.setActiveText`.
      callbacks.onProvidersSetActiveText?.(action.id);
      return true;
    case "providers_refresh_requested":
      // Bare `/llm` and `/llm fallback`: the same refresh the tab
      // entry runs, which also re-mirrors the fallback chain. Needed
      // when the LLM tab is already active, where the tab-entry
      // effect does not fire again.
      callbacks.onProvidersTabRefresh?.();
      return true;
    case "providers_chat_model_picker_requested":
      // `ProvidersOrchestrator.openChatModelPicker` owns the
      // `/v1/models` fetch.
      callbacks.onProvidersChatModelPickerRequested?.(action.providerId);
      return true;
    case "providers_contract_probe_requested":
      // `/llm check`: `ProvidersOrchestrator.runContractProbe`.
      callbacks.onProvidersContractProbeRequested?.(action.providerId);
      return true;
    case "providers_inline_models_ensure_requested":
      // `/model`: the inline Cloud-pane catalog ensure,
      // `ProvidersOrchestrator.ensureInlineModels`.
      callbacks.onProvidersInlineModelsEnsureRequested?.(action.providerId);
      return true;
    case "local_models_daemon_restart_requested":
      // `/llm restart`: `LocalModelsOrchestrator.restartDaemon`.
      void callbacks.onLocalModelsDaemonRestartRequested?.();
      return true;
    case "memory_refresh_requested":
      // `/memory`: reload the list on the requested channel now, not
      // on the next tick of a loop that may still hold another one.
      callbacks.onMemoryRefreshRequested?.({
        channel: action.channel,
        notesArchiveFilter: action.notesArchiveFilter,
        searchQuery: action.searchQuery,
      });
      return true;
    case "mcp_refresh_requested":
      // `/mcp`: `McpOrchestrator.refresh`.
      callbacks.onMcpRefreshRequested?.();
      return true;
    default:
      return false;
  }
}

/**
 * `/onboarding` only opens on an idle session. The flow replaces the
 * whole app — no composer, no stop button, no approval prompt — so
 * mounting it over a running turn would hide the one thing that turn
 * may be waiting on. Refused rather than queued: a setup that springs
 * open whenever the turn happens to end would land on someone mid-read.
 */
function runOnboardingRerun(
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  if (!canAcceptMessage(state)) {
    if (!canTypeMessage(state)) return;
    const text =
      "setup can't open while a turn is running — wait for it or /abort, then /onboarding";
    dispatch({ type: "runtime_info", line: text });
    dispatch({ type: "system_message", text });
    return;
  }
  callbacks.onOnboardingRerunRequested?.();
}

/**
 * Land a message that was submitted while a turn was running, in the
 * requested mode. Split out so `/steer` and `/queue` can reuse it for a
 * one-off override without flipping the persisted default.
 */
export function submitWhileBusy(
  text: string,
  mode: WhileBusySubmitMode,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  if (mode === "steer" && callbacks.onMessageSteered) {
    dispatch({ type: "message_steered", text });
    callbacks.onMessageSteered(text);
    return;
  }
  dispatch({ type: "message_queued", text });
  callbacks.onMessageSubmitted(text);
}

/**
 * `/fusion [resume|discard] [runId]` (ATO-617). A resume is sent as the
 * person's own turn — the same path as a skill invocation — so the
 * orchestrator continues the run with `fusion.delegate { resume }`, in
 * the transcript, where its result is merged like any fan-out.
 */
function runFusionRunAction(
  request: NonNullable<SlashDispatchResult["fusionRunAction"]>,
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  const sessionId = state.session.sessionId;
  if (sessionId === null) {
    dispatch({ type: "system_message", text: "no unfinished fusion run in this session" });
    return;
  }
  if (request.action !== "resume") {
    if (callbacks.onFusionRunAction === undefined) {
      dispatch({ type: "system_message", text: "no unfinished fusion run in this session" });
      return;
    }
    callbacks.onFusionRunAction(sessionId, request.action, request.runId);
    return;
  }
  if (!canTypeMessage(state)) return;
  const text = callbacks.prepareFusionResume?.(sessionId, request.runId) ?? null;
  if (text === null) {
    dispatch({
      type: "system_message",
      text:
        request.runId === undefined
          ? "no unfinished fusion run in this session"
          : `no unfinished fusion run ${request.runId} in this session`,
    });
    return;
  }
  dispatch({ type: "slash_palette_closed" });
  if (canAcceptMessage(state)) {
    dispatch({ type: "message_submitted" });
    callbacks.onMessageSubmitted(text);
  } else {
    submitWhileBusy(text, "queue", dispatch, callbacks);
  }
}

/**
 * `/resume` (ATO-448): continue the last turn of this session when a
 * restart cut it off. Sent as the person's own turn, like a fusion
 * resume; the runtime records it as resumed, so a second `/resume` says
 * there is nothing to resume.
 */
function runResumeInterruptedTurn(
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  const sessionId = state.session.sessionId;
  if (!canTypeMessage(state)) return;
  const text =
    sessionId === null
      ? null
      : (callbacks.prepareInterruptedTurnResume?.(sessionId) ?? null);
  if (text === null) {
    dispatch({ type: "system_message", text: NOTHING_TO_RESUME });
    return;
  }
  dispatch({ type: "slash_palette_closed" });
  if (canAcceptMessage(state)) {
    dispatch({ type: "message_submitted" });
    callbacks.onMessageSubmitted(text);
  } else {
    submitWhileBusy(text, "queue", dispatch, callbacks);
  }
}

/**
 * `/queue` needs the live queue to render, which `dispatchSlashCommand`
 * (a pure buffer -> result function) cannot see. The listing is built
 * here from `TuiState`; `clear` also tells the orchestrator to drop its
 * own copy so the two never diverge.
 */
function runQueueVerb(
  verb: NonNullable<SlashDispatchResult["queueVerb"]>,
  state: TuiState,
  dispatch: Dispatch,
  callbacks: TuiAppCallbacks,
): void {
  if (verb === "clear") {
    callbacks.onQueueClearRequested?.();
    const line =
      state.queuedMessages.length === 0
        ? "queue: already empty"
        : `queue: dropped ${state.queuedMessages.length} parked message${
            state.queuedMessages.length === 1 ? "" : "s"
          }`;
    dispatch({ type: "runtime_info", line });
    dispatch({ type: "system_message", text: line });
    return;
  }
  const text = formatQueueListing(state.queuedMessages);
  dispatch({ type: "runtime_info", line: text.split("\n")[0] ?? text });
  dispatch({ type: "system_message", text });
}

/** Multi-line `/queue` listing for the chat transcript. */
export function formatQueueListing(queued: readonly string[]): string {
  if (queued.length === 0) {
    return "queue: (empty) \u2014 messages sent while a turn is running are parked here";
  }
  const header = `queue (${queued.length} message${queued.length === 1 ? "" : "s"})`;
  const lines = queued.map(
    (text, i) => `  ${i + 1}. ${text.replace(/\s+/g, " ").trim()}`,
  );
  // ATO-2476: the numbers above are the ones the reorder verbs take.
  const hint = queued.length > 1 ? ["  reorder: /queue next <n> | /queue move <n> <place>"] : [];
  return [header, ...lines, ...hint].join("\n");
}

function runTelegramVerb(
  verb: NonNullable<SlashDispatchResult["telegramVerb"]>,
  callbacks: TuiAppCallbacks,
): void {
  switch (verb) {
    case "enable":
    case "start":
      void callbacks.onTelegramSetEnabledRequested?.(true);
      return;
    case "disable":
    case "stop":
      void callbacks.onTelegramSetEnabledRequested?.(false);
      return;
    case "restart":
      void callbacks.onTelegramRestartRequested?.();
      return;
    case "pair":
      void callbacks.onTelegramStartPairingRequested?.();
      return;
    case "clear-token":
      void callbacks.onTelegramClearTokenRequested?.();
      return;
    case "clear-owner":
      void callbacks.onTelegramClearOwnerRequested?.();
      return;
  }
}
