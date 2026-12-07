import {
  CODING_MODES,
  codingModeLook,
  type CodingMode,
} from "../coding-mode/coding-mode.js";
import type { WhileBusySubmitMode } from "../../config/index.js";
import type { TuiAction } from "../tui-action.js";
import { normalizeLocalLlmBaseUrl } from "../persist-user-local-models-config.js";
import { isThemeName, THEME_NAMES } from "../theme/theme.js";
import { DISCORD_INVITE_URL } from "../community-links.js";
import { parseRunModeCommand } from "./dispatch-run-mode.js";
import { parseSlashCommand } from "./slash-command-parser.js";
import { resolveSlashCommand, SLASH_COMMANDS, type SlashCommandDef } from "./slash-commands.js";
import { renderToolsOverview, renderToolsSearch } from "./tools-listing.js";
import { renderSettingsOverview, renderSettingsSearch } from "./settings-listing.js";
import { parseModelModeCommand, MODEL_MODE_USAGE, type ModelModeCommand } from "./model-mode-command.js";
import { parseGoalCommand, type GoalCommand } from "./goal-command.js";
import { parseQueueMoveCommand, type QueueMove } from "./queue-move-command.js";
import { compactionInstructionsError, normalizeCompactionInstructions } from "../../runtime/compaction-instructions.js";
import { parsePersonaCommand, type PersonaCommand } from "./persona-command.js";
import { describeThinkLevel, parseThinkCommand } from "./think-command.js";
import type { ReasoningLevel } from "../../llm/reasoning-levels.js";
import { parseLearnCommand, type LearnCommand } from "../../skills/learning/learn-command.js";
import { parseExportCommand, type ChatExportRequest } from "./export-command.js";
import { parseSessionsArgs, type SessionsTrashRequest } from "../session-trash/session-trash-command.js";
import { MODEL_RING_USAGE, parseModelRingCommand, type ModelRingCommand } from "../model-ring/model-ring-command.js";
import { parseResearchCommand } from "./research-command.js";
import { formatKeysHelp } from "./keys-help.js";
import { parseCouncilCommand, type CouncilCommand } from "./council-command.js";
import { parsePsCommand, parseStopCommand, type BackgroundJobsCommand } from "./ps-command.js";
import { isStarterUpgradeVerb, type StarterUpgradeVerb } from "../local-models/starter-upgrade-verbs.js";

export interface SlashDispatchCallbacks {
  onAbort(): void;
  onQuit(how?: "quit" | "ctrl_c"): void;
}

export interface SlashDispatchResult {
  readonly skillInvocation?: { name: string; input: string };
  /** A plugin command: the caller renders its template and sends it as the message. */
  readonly pluginCommandInvocation?: { name: string; args: string };
  /** A built-in command that becomes a message, sent as typed (`/research`, ATO-2133). */
  readonly messageText?: string;
  readonly modelModeCommand?: ModelModeCommand;
  /** `/model favorite …` (ATO-2169): the submit path reads and writes the ring. */
  readonly modelRingCommand?: ModelRingCommand;
  /**
   * Reducer actions the caller should dispatch in order. Empty when the
   * command was unknown or required no state change.
   */
  readonly actions: readonly TuiAction[];
  /** Text to inject into the chat log as a system confirmation. */
  readonly systemMessage?: string;
  readonly compactionVerb?: "run" | "show";
  /** `/compact <text>` (ATO-661): what the summary must keep. */
  readonly compactionInstructions?: string;
  /** `/mcp auth <name>` / `/mcp signout <name>`: browser sign-in of a remote server. */
  readonly mcpAuthVerb?: { action: "signin" | "signout"; name: string };
  /** `/goal …` (ATO-451): the orchestrator acts on the open chat's goal. */
  readonly goalCommand?: GoalCommand;
  /** `/persona …` (ATO-54): the submit path writes the config and reports. */
  readonly personaCommand?: PersonaCommand;
  /** `/learn …` (ATO-67): the skills orchestrator lists or undoes learned skills. */
  readonly learnCommand?: LearnCommand;
  /**
   * `/think <level>` (ATO-490): the caller hands the level to the
   * orchestrator, which sends it on the next turns; the action in
   * `actions` updates the composer readout.
   */
  readonly reasoningLevel?: ReasoningLevel;
  /** Bare `/think`: the caller says the level in force (it holds the state). */
  readonly thinkShow?: boolean;
  /**
   * `/enhance <text>`: the draft to rewrite. The buffer is left holding
   * the draft itself, and the caller hands the rewrite back to it.
   */
  readonly enhancePromptText?: string;
  /**
   * `/btw <question>` (ATO-1152): ask the model a side question with the
   * chat as context. The caller runs it; nothing lands in the session.
   */
  readonly sideQuestionText?: string;
  /** `/council …` (ATO-2432): run, stop or explain the model council; the caller runs it. */
  readonly councilCommand?: CouncilCommand;
  /**
   * Bare `/enhance` (typed, from the palette or from the menu): enhance
   * whatever draft the composer holds, if it holds one. Only the caller
   * can see the composer, so it decides; the buffer is never cleared.
   */
  readonly enhanceCurrentDraft?: boolean;
  /**
   * `/edit` (ATO-655): open the composer draft, or `text` when given, in
   * the operator's `$VISUAL` / `$EDITOR`. Only the caller can see the
   * composer and hand the terminal over, so it does the rest.
   */
  readonly externalEdit?: { readonly text?: string };
  /** When true the editor buffer should be cleared after dispatch. */
  readonly clearBuffer: boolean;
  /** When true the caller should invoke `onAbort`. */
  readonly triggerAbort: boolean;
  /** When true the caller should invoke `onQuit`. */
  readonly triggerQuit: boolean;
  /** When true the caller should ask the orchestrator to open the session picker. */
  readonly triggerSessionPicker: boolean;
  /** `/sessions --deleted | --restore <n|id>` (ATO-2474): list or restore chats in Trash. */
  readonly sessionsTrash?: SessionsTrashRequest;
  /** `/rewind` (ATO-1057): ask the orchestrator to open the rewind picker. */
  readonly triggerRewindPicker?: boolean;
  /** `/export [format] [path]` (ATO-1054): the orchestrator writes the open chat. */
  readonly chatExport?: ChatExportRequest;
  /** `/servers [action ...]` (ATO-2490): the words after `/servers`, run like `atomic-agent local-servers`. */
  readonly localServersArgs?: readonly string[];
  /** When true the caller should ask the orchestrator to start a fresh session. */
  readonly triggerSessionNew: boolean;
  /** With `triggerSessionNew`: start the session in its own git worktree (`/new worktree`). */
  readonly sessionNewWorktree?: boolean;
  /** `/incognito` (ATO-586): start a fresh incognito chat. */
  readonly triggerIncognitoSession?: boolean;
  /** When true the caller should open a new OS terminal window (`/window`). */
  readonly triggerNewWindow: boolean;
  /** When true the caller should ask the orchestrator to dump the user profile. */
  readonly triggerMemoryDump: boolean;
  /** When true the caller should ask the orchestrator to list the skill catalog in chat. */
  readonly triggerSkillCatalogDump: boolean;
  /** When true the caller should write the TUI debug zip (`/dump`). */
  readonly triggerDebugBundleDump: boolean;
  /** When true the caller should open the issue-report popup (`/report`). */
  readonly triggerIssueReport: boolean;
  /** An http(s) URL the caller should open in the OS browser (`/discord`). */
  readonly openUrl?: string;
  /**
   * `/feedback` (ATO-1467): `open` opens the interview form, `never`
   * hides the rare invite for good. The caller owns both.
   */
  readonly feedbackVerb?: "open" | "never";
  /** When true the caller should forward the raw buffer as a normal message. */
  readonly forwardAsMessage: boolean;
  /** When set, caller should probe this URL, persist on success, then refresh UI. */
  readonly persistLlamaUrl?: string;
  /** Task id to cancel via the orchestrator (`/task cancel <id>`). */
  readonly taskCancelId?: string;
  /** Task id to run immediately via `TaskRunner.runOne` (`/task run <id>`). */
  readonly taskRunId?: string;
  /** Skill name to enable via the orchestrator (`/skill enable <name>`). */
  readonly skillEnableName?: string;
  /** Skill name to disable via the orchestrator (`/skill disable <name>`). */
  readonly skillDisableName?: string;
  /** When true, browse the skill hub (`/skills browse`). */
  readonly skillHubBrowse?: boolean;
  /** Hub search query (`/skills search <query>`). */
  readonly skillHubSearchQuery?: string;
  /** Hub install identifier (`/skills install <owner/repo[/path]>`). */
  readonly skillHubInstallId?: string;
  readonly localModelsPullModelId?: string;
  readonly localModelsUseModelId?: string;
  /** `/model upgrade [download|not-now|switch|later]` (ATO-4567); `""` repeats where the offer stands. */
  readonly localModelsUpgradeVerb?: StarterUpgradeVerb;
  readonly localModelsEngine?: "atomic-core" | "llama-server";
  readonly triggerLocalModelsStatus?: boolean;
  /**
   * Theme name the caller should activate via `setActiveTheme` before
   * dispatching the `theme_set` re-render action (`/theme <name>`).
   */
  readonly setThemeName?: string;
  /**
   * `/telegram <verb>` side-effect requested by the user. Each verb
   * maps to a single orchestrator method; the caller (submit-handler)
   * dispatches by switch.
   */
  readonly telegramVerb?:
    | "enable"
    | "disable"
    | "start"
    | "stop"
    | "restart"
    | "pair"
    | "clear-token"
    | "clear-owner";
  /**
   * `/analytics <verb>` (or `/privacy analytics <verb>`) side-effect.
   * `enable` / `disable` toggle the opt-out; `status` just re-reads the
   * persisted flag into the UI. The caller (submit-handler) maps this to
   * the privacy orchestrator.
   */
  readonly analyticsVerb?: "enable" | "disable" | "status";
  /**
   * `/queue` side-effect. `list` renders the parked messages into chat —
   * the listing needs `TuiState`, which this pure dispatcher does not
   * have, so the caller formats it. `clear` additionally asks the
   * orchestrator to drop its own copy of the queue.
   */
  readonly queueVerb?: "list" | "clear";
  /** `/queue next <n>` / `/queue move <n> <place>` (ATO-2476): reorder the parked messages. */
  readonly queueMove?: QueueMove;
  /**
   * `/steer <msg>` or `/queue <msg>`: land this one message in the given
   * mode without touching the persisted default. Ignored when no turn is
   * running (the caller submits it normally instead).
   */
  readonly submitWhileBusy?: { mode: WhileBusySubmitMode; text: string };
  /**
   * Bare `/steer` / `/queue`: the new Enter-while-busy default. The
   * `while_busy_mode_changed` action flips the live state; this asks the
   * caller to also write it to `tui.whileBusySubmit` through
   * `onWhileBusyModePersistRequested` — the same callback Ctrl+T uses, so
   * every route to the setting shares one persist path. Deliberately
   * unset by the message-carrying form, which is a one-off.
   */
  readonly setWhileBusyMode?: WhileBusySubmitMode;
  /**
   * `/mouse [on|off]` — flip terminal mouse reporting at runtime, or
   * report the current state with no argument. The caller owns the
   * escape sequences and the config write, because both live outside
   * React (see `tui-command.ts`).
   */
  readonly mouseVerb?: "on" | "off" | "status";
  /**
   * `/steps [on|off]` — always show steps (ATO-963). Bare `/steps` is
   * `toggle`. The caller sets `TuiState.showSteps` and writes
   * `tui.showSteps` through `onShowStepsPersistRequested`.
   */
  readonly showStepsVerb?: "on" | "off" | "toggle";
  /**
   * `/verbose [on|off]` (ATO-34): one plain note per finished step. Bare
   * `/verbose` is `toggle`; the caller sets `TuiState.verboseSteps`.
   */
  readonly verboseStepsVerb?: "on" | "off" | "toggle";
  /**
   * `/pet [on|off]` (ATO-2513): the terminal pet in the top bar. Bare
   * `/pet` is `toggle`; the caller sets `TuiState.pet` and writes `tui.pet`.
   */
  readonly petVerb?: "on" | "off" | "toggle";
  /**
   * `/vim [on|off]` — vim keys in the composer (ATO-662). Bare `/vim` is
   * `toggle`. The caller sets `TuiState.vimMode` and writes
   * `tui.vimMode` through `onVimModePersistRequested`.
   */
  readonly vimVerb?: "on" | "off" | "toggle";
  /**
   * `/llm fallback local-first on|off` (ATO-2434): the caller writes
   * `llm.fallback.localFirst` through `onFallbackLocalFirstSetRequested`.
   * The `actions` open the Fallback pane, which shows the new value or
   * the reason the write was refused.
   */
  readonly fallbackLocalFirst?: boolean;
  /**
   * `/uninstall`: measure the install and feed the result back as
   * `uninstall_plan_loaded`. Nothing is removed on this path — the
   * dialog it opens is what eventually asks for that.
   */
  readonly triggerUninstallPlan?: boolean;
  /**
   * `/onboarding`: clear the first-run stamps and open the flow from its
   * splash. The caller refuses it while a turn is running — the flow
   * takes over the whole terminal, approval prompts included.
   */
  readonly triggerOnboardingRerun?: boolean;
  /**
   * `/runmode <mode>` picks a run mode, `/runmode status` prints what it
   * resolves to. Both need the live state / orchestrator, which only the
   * caller (`submit-handler.ts`) can reach.
   */
  readonly runModeVerb?:
    import("../../config/index.js").RunModeName | "status" | "swap";
  /** `/runmode workers N`: persist the fusion worker count. */
  readonly runModeWorkers?: number;
  /** `/runmode role ...` / `/runmode roles`: set or list the fusion roles. */
  readonly runModeRole?: import("./dispatch-run-mode.js").RunModeCommand["role"];
  readonly runModeListRoles?: boolean;
  /** `/runmode autoplace on [provider] | off` (ATO-2817). */
  readonly runModeAutoPlace?: import("./dispatch-run-mode.js").RunModeCommand["autoPlace"];
  /**
   * `/status` (ATO-965): print a status snapshot of the running turn. It
   * is built from `TuiState`, which this pure dispatcher cannot see, so
   * the caller (`submit-handler.ts`) formats it.
   */
  readonly triggerStatusSnapshot?: boolean;
  /**
   * `/why` (ATO-34): explain the last step. Built from `TuiState`, so
   * the caller (`submit-handler.ts`) formats it.
   */
  readonly triggerWhySnapshot?: boolean;
  /**
   * `/worker stop|escalate <id>` and `/worker steer <id> <text>`: act on
   * one running fusion worker of the current session (ATO-66, ATO-568).
   * Needs the runtime, so the caller runs it. `text` is set for `steer`
   * only.
   */
  readonly fusionWorkerAction?: FusionWorkerAction;
  /**
   * `/fusion [resume|discard] [runId]`: list, continue or drop a fusion
   * run of the current session that a restart cut off (ATO-617). Needs
   * the runtime, so the caller runs it.
   */
  readonly fusionRunAction?: {
    action: "list" | "resume" | "discard";
    runId?: string;
  };
  /**
   * `/usage [options]` (ATO-2442): the per-day history over every chat,
   * with the same options as `atomic-agent usage`. The file is read on
   * the submit path (`usage-history-command.ts`), not here.
   */
  readonly usageHistoryArgs?: string;
  /**
   * `/resume`: continue the current session's last turn when a restart
   * cut it off (ATO-448). Needs the runtime, so the caller runs it.
   */
  readonly resumeInterruptedTurn?: true;
  /**
   * `/ps`, `/stop [id]` (ATO-2437): list or stop the current session's
   * background jobs. Needs the runtime, so the caller runs it.
   */
  readonly backgroundJobsCommand?: BackgroundJobsCommand;
}

export type FusionWorkerAction =
  | { action: "stop" | "escalate"; taskId: string }
  | { action: "steer"; taskId: string; text: string };

/**
 * The arguments of `/worker`: `stop <id>`, `escalate <id>`, or
 * `steer <id> <note…>` where the note is the rest of the line as typed
 * (inner spacing kept, ends trimmed). `null` for anything else, so the
 * caller prints the usage instead of acting on a guess.
 */
export function parseWorkerCommand(args: string): FusionWorkerAction | null {
  const match = /^\s*(\S+)(?:\s+(\S+))?(?:\s+([\s\S]*))?$/.exec(args);
  if (match === null) return null;
  const [, verb, taskId, rest] = match;
  if (taskId === undefined || taskId.length === 0) return null;
  const tail = (rest ?? "").trim();
  if (verb === "stop" || verb === "escalate") {
    return tail.length === 0 ? { action: verb, taskId } : null;
  }
  if (verb === "steer") {
    return tail.length === 0 ? null : { action: "steer", taskId, text: tail };
  }
  return null;
}

/**
 * Pure dispatcher: converts the buffered editor string into a set of
 * reducer actions + side-effect flags. Keeping side-effect invocation in
 * the caller makes the handler unit-testable and lets the reducer stay
 * pure.
 */
export function dispatchSlashCommand(buffer: string, skills: readonly SlashCommandDef[] = []): SlashDispatchResult {
  const parsed = parseSlashCommand(buffer);
  if (parsed === null) {
    return {
      actions: [],
      clearBuffer: false,
      triggerAbort: false,
      triggerQuit: false,
      triggerSessionPicker: false,
      triggerSessionNew: false,
      triggerNewWindow: false,
      triggerMemoryDump: false,
      triggerSkillCatalogDump: false,
      triggerDebugBundleDump: false,
      triggerIssueReport: false,
      forwardAsMessage: true,
      persistLlamaUrl: undefined,
    };
  }
  const resolved = resolveSlashCommand(parsed.name, skills);
  if (resolved === null) {
    return {
      actions: [],
      systemMessage: `unknown command: /${parsed.name}`,
      clearBuffer: true,
      triggerAbort: false,
      triggerQuit: false,
      triggerSessionPicker: false,
      triggerSessionNew: false,
      triggerNewWindow: false,
      triggerMemoryDump: false,
      triggerSkillCatalogDump: false,
      triggerDebugBundleDump: false,
      triggerIssueReport: false,
      forwardAsMessage: false,
      persistLlamaUrl: undefined,
    };
  }
  if (resolved.skillName) {
    return pureActions([], { skillInvocation: { name: resolved.skillName, input: parsed.args } });
  }
  if (resolved.pluginCommand) {
    return pureActions([], { pluginCommandInvocation: { name: resolved.pluginCommand, args: parsed.args } });
  }
  switch (resolved.name) {
    case "report":
      // The popup is the feedback; a system line here would be noise
      // behind a modal.
      return pureActions([], { triggerIssueReport: true });
    case "discord":
      // ATO-1465: the browser opens it, and the line in the chat is the
      // fallback over SSH, where there is no browser to open.
      return pureActions([], {
        openUrl: DISCORD_INVITE_URL,
        systemMessage: `Join us on Discord: ${DISCORD_INVITE_URL}`,
      });
    case "feedback":
      return dispatchFeedbackSub(parsed.args);
    case "dump":
      return pureActions([], {
        triggerDebugBundleDump: true,
        systemMessage:
          "debug bundle started — watch the runtime feed for the zip path when done",
      });
    case "help":
      return pureActions([], {
        systemMessage: formatSlashCommandHelp(),
      });
    case "mouse":
      return dispatchMouseSub(parsed.args);
    case "theme":
      return dispatchThemeSub(parsed.args);
    case "mode":
      return dispatchModeSub(parsed.args);
    case "clear":
      return pureActions([{ type: "chat_cleared" }], {
        systemMessage: "chat cleared",
      });
    case "queue":
      return dispatchQueueSub(parsed.args);
    case "status":
      return pureActions([], { triggerStatusSnapshot: true });
    case "why":
      return pureActions([], { triggerWhySnapshot: true });
    case "ps":
    case "stop": {
      const parsedJobs = resolved.name === "ps" ? parsePsCommand(parsed.args) : parseStopCommand(parsed.args);
      return parsedJobs.ok
        ? pureActions([], { backgroundJobsCommand: parsedJobs.command })
        : pureActions([], { systemMessage: parsedJobs.usage });
    }
    case "steer":
      return dispatchSteerSub(parsed.args);
    case "worker": {
      const action = parseWorkerCommand(parsed.args);
      if (action === null) {
        return pureActions([], {
          systemMessage:
            "usage: /worker stop <id> | /worker escalate <id> | /worker steer <id> <note> — the id is in [brackets] on the worker's row",
        });
      }
      return pureActions([], { fusionWorkerAction: action });
    }
    case "fusion": {
      const [verb = "", runId, ...rest] = parsed.args.trim().split(/\s+/).filter((part) => part.length > 0);
      const action =
        verb === "" ? "list" : verb === "resume" || verb === "discard" ? verb : null;
      if (action === null || rest.length > 0 || (action === "list" && runId !== undefined)) {
        return pureActions([], {
          systemMessage:
            "usage: /fusion (list unfinished runs) | /fusion resume [run id] | /fusion discard [run id]",
        });
      }
      return pureActions([], {
        fusionRunAction: { action, ...(runId === undefined ? {} : { runId }) },
      });
    }
    case "resume":
      if (parsed.args.trim().length > 0) {
        return pureActions([], {
          systemMessage: "usage: /resume (continues the last reply a restart cut off; takes no arguments)",
        });
      }
      return pureActions([], { resumeInterruptedTurn: true });
    case "abort":
      return pureActions([{ type: "abort_requested" }], {
        triggerAbort: true,
        systemMessage: "abort requested",
      });
    case "quit":
      return pureActions([{ type: "quit_requested" }], {
        triggerQuit: true,
        systemMessage: "exiting",
      });
    case "uninstall":
      // Opens the ladder; it does not uninstall anything. The dialog
      // owns every decision from here, and the caller measures the disk
      // so the first screen can say what it costs.
      return pureActions([{ type: "uninstall_opened" }], {
        triggerUninstallPlan: true,
      });
    case "onboarding":
      // The flow is the feedback, like `/report`'s popup: no system line
      // behind a surface that replaces the chat.
      return pureActions([], { triggerOnboardingRerun: true });
    case "debug":
      return pureActions([{ type: "ui_mode_toggled" }]);
    case "compact": {
      if (parsed.args === "show") return pureActions([], { compactionVerb: "show" });
      // Any other text says what the summary must keep, like `/compact keep the failing test names`.
      const invalid = compactionInstructionsError(parsed.args);
      if (invalid) return pureActions([], { systemMessage: `usage: /compact [show | what to keep]; ${invalid}.` });
      const instructions = normalizeCompactionInstructions(parsed.args);
      return pureActions([], { compactionVerb: "run", ...(instructions ? { compactionInstructions: instructions } : {}) });
    }
    case "goal": {
      const goal = parseGoalCommand(parsed.args);
      return goal.kind === "error"
        ? pureActions([], { systemMessage: goal.message })
        : pureActions([], { goalCommand: goal });
    }
    case "btw": {
      const question = parsed.args.trim();
      return question.length === 0
        ? pureActions([], { systemMessage: SIDE_QUESTION_USAGE })
        : pureActions([], { sideQuestionText: question });
    }
    case "council":
      return pureActions([], { councilCommand: parseCouncilCommand(parsed.args) });
    case "research": {
      const research = parseResearchCommand(parsed.args);
      return research.kind === "usage"
        ? pureActions([], { systemMessage: research.message })
        : pureActions([], { messageText: research.text });
    }
    case "persona":
      return pureActions([], { personaCommand: parsePersonaCommand(parsed.args) });
    case "think": {
      const think = parseThinkCommand(parsed.args);
      if (think.kind === "show") return pureActions([], { thinkShow: true });
      if (think.kind === "error") return pureActions([], { systemMessage: think.message });
      return pureActions([{ type: "reasoning_level_set", level: think.level }], {
        reasoningLevel: think.level,
        systemMessage: describeThinkLevel(think.level, think.fromOff === true),
      });
    }
    case "learn":
      return pureActions([], { learnCommand: parseLearnCommand(parsed.args) });
    case "enhance":
      // Opt-in and never sends: the draft goes back into the composer
      // right away, and the rewrite replaces it there for review.
      return parsed.args === ""
        ? pureActions([], { enhanceCurrentDraft: true, clearBuffer: false })
        : pureActions([{ type: "input_changed", value: parsed.args }], {
            enhancePromptText: parsed.args,
            clearBuffer: false,
          });
    case "edit":
      // The buffer is the caller's to replace with what the editor saved.
      return pureActions([], {
        externalEdit: parsed.args === "" ? {} : { text: parsed.args },
        clearBuffer: false,
      });
    case "context":
      // ATO-2453: `/context detail` opens it with each MCP server's
      // tools listed, as Claude Code's `/context` lists MCP tools.
      return pureActions([
        /^details?$/i.test(parsed.args.trim())
          ? { type: "context_panel_detail_shown" }
          : { type: "context_panel_toggled" },
      ]);
    case "usage":
      // ATO-2442: bare `/usage` is this chat's cost and limits, then the
      // last days over every chat; with options (`/usage --days 30
      // --tools`) only the history. The submit path reads the file.
      return parsed.args.trim() === ""
        ? pureActions([{ type: "usage_report_requested", now: Date.now() }], { usageHistoryArgs: "" })
        : pureActions([], { usageHistoryArgs: parsed.args });
    case "chat":
      return pureActions([{ type: "ui_mode_set", mode: "chat" }]);
    case "observe":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "feed" },
      ]);
    case "manage":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "tasks" },
      ]);
    case "feed":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "feed" },
      ]);
    case "logs":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "logs" },
      ]);
    case "reasoning":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "reasoning" },
      ]);
    case "world":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "world" },
      ]);
    case "expand":
      return dispatchExpandSub(parsed.args);
    case "collapse":
      // Folds every finished turn back into its line and closes every
      // tool card, so `/collapse` undoes `/expand all` in one step.
      return pureActions([
        { type: "turn_expand_set", scope: "all", expanded: false },
        { type: "tool_expand_all_set", expanded: false },
      ]);
    case "steps":
      return dispatchStepsSub(parsed.args);
    case "verbose":
      return dispatchVerboseSub(parsed.args);
    case "pet":
      return dispatchPetSub(parsed.args);
    case "vim":
      return dispatchVimSub(parsed.args);
    case "session":
      return pureActions([], {
        systemMessage: "use /sessions to switch, /new to start fresh",
      });
    case "sessions": {
      // ATO-2474: `--deleted` lists the chats in Trash, `--restore` brings one back.
      const wanted = parseSessionsArgs(parsed.args);
      if ("picker" in wanted) return pureActions([], { triggerSessionPicker: true });
      if ("usage" in wanted) return pureActions([], { systemMessage: wanted.usage });
      return pureActions([], { sessionsTrash: wanted.trash });
    }
    case "new":
      // `/new worktree`: the session gets a git worktree of its own (ATO-576).
      if (/^(--)?worktree$/i.test(parsed.args.trim())) {
        return pureActions([], { triggerSessionNew: true, sessionNewWorktree: true });
      }
      return pureActions([], { triggerSessionNew: true });
    case "rewind":
      return pureActions([], { triggerRewindPicker: true });
    case "export":
      return pureActions([], { chatExport: parseExportCommand(parsed.args) });
    case "servers":
      return pureActions([], { localServersArgs: parsed.args.split(/\s+/).filter(Boolean) });
    case "incognito":
      return pureActions([], { triggerIncognitoSession: true });
    case "window":
      return pureActions([], { triggerNewWindow: true });
    case "sidebar":
      // Pure state, so no trigger flag: the toggle rides `actions` the
      // way `/expand` and `/collapse` do, and the keyboard gets the
      // same flip the rail's « control gives the mouse.
      return pureActions([{ type: "sidebar_collapse_toggled" }]);
    case "tools":
      return dispatchToolsSub(parsed.args);
    case "settings": {
      // ATO-41: every config.json key with its default and description.
      const query = parsed.args.trim();
      return pureActions([], {
        systemMessage: query.length === 0 ? renderSettingsOverview() : renderSettingsSearch(query),
      });
    }
    case "skills":
      return dispatchSkillsSub(parsed.args);
    case "skill":
      return dispatchSkillSub(parsed.args);
    case "memory":
      return dispatchMemorySub(parsed.args);
    case "mcp":
      return dispatchMcpSub(parsed.args);
    case "integrations":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "integrations" },
        { type: "integrations_message_cleared" },
      ]);
    case "swarm":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "swarm" },
        { type: "swarm_message_cleared" },
      ]);
    case "plugins":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "plugins" },
        { type: "plugins_message_cleared" },
      ]);
    case "llm":
      return dispatchLlmSub(parsed.args);
    case "model":
      return dispatchModelsSub(parsed.args, parsed.name);
    case "tasks":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "tasks" },
      ]);
    case "task":
      return dispatchTaskSub(parsed.args);
    case "telegram":
      return dispatchTelegramSub(parsed.args);
    case "import":
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "import" },
      ]);
    case "privacy":
      return dispatchPrivacySub(parsed.args);
    case "analytics":
      return dispatchAnalyticsSub(parsed.args);
    case "runmode": {
      const cmd = parseRunModeCommand(parsed.args);
      if (cmd.error) return pureActions([], { systemMessage: cmd.error });
      if (cmd.openSwitch) {
        // The composer's own popup, on its backend control: no second
        // list of the same three modes to keep in step.
        return pureActions([
          { type: "composer_switch_opened", kind: "backend" },
        ]);
      }
      if (cmd.workers !== undefined)
        return pureActions([], { runModeWorkers: cmd.workers });
      if (cmd.role !== undefined) return pureActions([], { runModeRole: cmd.role });
      if (cmd.listRoles) return pureActions([], { runModeListRoles: true });
      if (cmd.autoPlace !== undefined) return pureActions([], { runModeAutoPlace: cmd.autoPlace });
      if (cmd.swap) return pureActions([], { runModeVerb: "swap" });
      return pureActions([], { runModeVerb: cmd.status ? "status" : cmd.mode });
    }
    default:
      return pureActions([], {
        systemMessage: `command /${resolved.name} not yet implemented`,
      });
  }
}

/** One block of text for `/help`, built from the canonical command registry. */
function formatSlashCommandHelp(): string {
  const lines = SLASH_COMMANDS.map((cmd) => {
    const aliasPart =
      cmd.aliases && cmd.aliases.length > 0
        ? ` (aliases: ${cmd.aliases.map((a) => `/${a}`).join(", ")})`
        : "";
    return `  /${cmd.name}${aliasPart} — ${cmd.description}`;
  });
  return ["slash commands:", ...lines, "", formatKeysHelp()].join("\n");
}

/**
 * `/queue` — bare switches the Enter-while-busy mode to `queue`, persists
 * it, and lists what is currently parked; `clear` (alias `drop`) empties
 * it; anything else is a one-off message to park without changing the
 * mode. The `queue_changed` action is dispatched optimistically so the
 * strip above the prompt disappears immediately;
 * `ChatOrchestrator.clearQueue` then re-publishes the authoritative empty
 * queue.
 */
function dispatchQueueSub(args: string): SlashDispatchResult {
  const raw = args.trim();
  const verb = raw.toLowerCase();
  if (verb === "clear" || verb === "drop") {
    return pureActions([{ type: "queue_changed", queued: [] }], {
      queueVerb: "clear",
    });
  }
  if (verb === "mode" || verb === "default") {
    return pureActions([{ type: "while_busy_mode_changed", mode: "queue" }], {
      setWhileBusyMode: "queue",
      systemMessage: "Enter now queues behind the running turn",
    });
  }
  const move = parseQueueMoveCommand(raw);
  if (move) return pureActions([], { queueMove: move });
  if (raw.length > 0) {
    return pureActions([], {
      submitWhileBusy: { mode: "queue", text: raw },
    });
  }
  // Bare `/queue` stays a side-effect-free listing: the menu node and
  // the `/queue N parked` chip both invite running it just to look, so
  // looking must not silently persist a mode change.
  return pureActions([], { queueVerb: "list" });
}

/**
 * `/steer` — bare switches the Enter-while-busy mode to `steer` and
 * persists it; `/steer <message>` lands one message in the running turn
 * without changing the persisted default.
 */
function dispatchSteerSub(args: string): SlashDispatchResult {
  const raw = args.trim();
  if (raw.length > 0) {
    return pureActions([], {
      submitWhileBusy: { mode: "steer", text: raw },
    });
  }
  return pureActions([{ type: "while_busy_mode_changed", mode: "steer" }], {
    setWhileBusyMode: "steer",
    systemMessage:
      "enter now steers the running turn (ctrl+t or /queue switches back)",
  });
}

/**
 * `/mode` opens the menu; `/mode <name>` sets one directly, which is the
 * one path that skips it — a name typed in full is already a decision,
 * and making it open a menu to confirm what it just said would be a
 * second question about a settled matter. Names are matched on the
 * chip's own label as well as the identifier, because the label is what
 * the operator can see and being told the visible name is wrong would
 * be absurd.
 *
 * `accept-edits` still resolves to `auto`: it was the name this mode
 * shipped under, and a rename is not a reason to reject a word somebody
 * already learned.
 */
function dispatchModeSub(args: string): SlashDispatchResult {
  const raw = args.trim().toLowerCase();
  if (raw.length === 0) {
    // Bare `/mode` opens the menu rather than advancing the ring, so
    // every route to this control — the chip, the chord, the command —
    // ends at the same four rows with the same four explanations.
    return pureActions([{ type: "coding_mode_menu_opened" }]);
  }
  const wanted = raw.replace(/[\s_]+/g, "-");
  const RETIRED_NAMES: Readonly<Record<string, CodingMode>> = {
    "accept-edits": "auto",
  };
  const match =
    CODING_MODES.find(
      (mode) =>
        mode === wanted ||
        codingModeLook(mode).label.replace(/\s+/g, "-") === wanted,
    ) ?? RETIRED_NAMES[wanted];
  if (!match) {
    return pureActions([], {
      systemMessage: `unknown mode: ${args.trim()} — try ${CODING_MODES.join(", ")}`,
    });
  }
  return pureActions([{ type: "coding_mode_cycled", mode: match }]);
}

export const ENHANCE_USAGE =
  "usage: /enhance <your prompt>, or type a prompt and pick Enhance prompt from the menu. Rewrites it in the composer for you to review; nothing is sent.";

export const SIDE_QUESTION_USAGE =
  "usage: /btw <question>. Asks a quick side question about this chat; the model runs no tools and nothing is saved to the session.";

export const FEEDBACK_USAGE =
  "usage: `/feedback` opens the form for a 15 min call with the team · `/feedback never` hides the invite for good";

/** `/feedback` and `/feedback never`; anything else prints the usage. */
function dispatchFeedbackSub(args: string): SlashDispatchResult {
  const verb = args.trim().toLowerCase();
  if (verb === "") return pureActions([], { feedbackVerb: "open" });
  if (verb === "never") return pureActions([], { feedbackVerb: "never" });
  return pureActions([], { systemMessage: FEEDBACK_USAGE });
}

function pureActions(
  actions: readonly TuiAction[],
  overrides: Partial<
    Omit<SlashDispatchResult, "actions" | "forwardAsMessage">
  > = {},
): SlashDispatchResult {
  return {
    actions,
    clearBuffer: true,
    triggerAbort: false,
    triggerQuit: false,
    triggerSessionPicker: false,
    triggerSessionNew: false,
    triggerNewWindow: false,
    triggerMemoryDump: false,
    triggerSkillCatalogDump: false,
    triggerDebugBundleDump: false,
    triggerIssueReport: false,
    forwardAsMessage: false,
    persistLlamaUrl: undefined,
    taskCancelId: undefined,
    taskRunId: undefined,
    skillEnableName: undefined,
    skillDisableName: undefined,
    localModelsPullModelId: undefined,
    localModelsUseModelId: undefined,
    triggerLocalModelsStatus: false,
    setThemeName: undefined,
    telegramVerb: undefined,
    analyticsVerb: undefined,
    queueVerb: undefined,
    queueMove: undefined,
    submitWhileBusy: undefined,
    setWhileBusyMode: undefined,
    runModeVerb: undefined,
    runModeWorkers: undefined,
    runModeRole: undefined,
    runModeListRoles: undefined,
    runModeAutoPlace: undefined,
    ...overrides,
  };
}

/**
 * Sub-dispatcher for `/theme [name|list]`. Bare `/theme` opens the
 * interactive picker (arrow-key live preview, Enter applies). `/theme list`
 * prints the available names into the chat. `/theme <name>` validates against
 * the registry and, on success, asks the caller to swap + persist + re-render.
 * Unknown names surface a usage hint instead of switching.
 */
/**
 * `/expand` opens the newest finished turn's folded steps (ATO-963), the
 * keyboard's route to the click on its summary line. `/expand all` opens
 * every finished turn and every tool card body, which is what bare
 * `/expand` did before turns folded.
 */
function dispatchExpandSub(rawArgs: string): SlashDispatchResult {
  const arg = rawArgs.trim().toLowerCase();
  if (arg.length === 0 || arg === "last") {
    return pureActions([
      { type: "turn_expand_set", scope: "last", expanded: true },
    ]);
  }
  if (arg === "all") {
    return pureActions([
      { type: "turn_expand_set", scope: "all", expanded: true },
      { type: "tool_expand_all_set", expanded: true },
    ]);
  }
  return pureActions([], {
    systemMessage: `usage: /expand [all] (got "${rawArgs.trim()}")`,
  });
}

/**
 * `/steps` flips "always show steps" (`tui.showSteps`); `on` / `off` set
 * it. The caller applies it to the live state and persists it, because
 * the toggle needs the current value this pure dispatcher does not have.
 */
function dispatchStepsSub(rawArgs: string): SlashDispatchResult {
  const verb = rawArgs.trim().toLowerCase();
  if (verb.length === 0) return pureActions([], { showStepsVerb: "toggle" });
  if (verb === "on" || verb === "always") {
    return pureActions([], { showStepsVerb: "on" });
  }
  if (verb === "off") return pureActions([], { showStepsVerb: "off" });
  return pureActions([], {
    systemMessage: `usage: /steps [on|off] (got "${rawArgs.trim()}")`,
  });
}

/** `/pet` toggles the terminal pet (ATO-2513); `on` / `off` set it. */
function dispatchPetSub(rawArgs: string): SlashDispatchResult {
  const verb = rawArgs.trim().toLowerCase();
  if (verb.length === 0) return pureActions([], { petVerb: "toggle" });
  if (verb === "on" || verb === "off") return pureActions([], { petVerb: verb });
  return pureActions([], {
    systemMessage: `usage: /pet [on|off] (got "${rawArgs.trim()}")`,
  });
}

/** `/verbose` toggles the per-step notes; `on` / `off` set them. */
function dispatchVerboseSub(rawArgs: string): SlashDispatchResult {
  const verb = rawArgs.trim().toLowerCase();
  if (verb.length === 0) return pureActions([], { verboseStepsVerb: "toggle" });
  if (verb === "on" || verb === "off") {
    return pureActions([], { verboseStepsVerb: verb });
  }
  return pureActions([], {
    systemMessage: `usage: /verbose [on|off] (got "${rawArgs.trim()}")`,
  });
}

/**
 * `/vim` flips the composer's vim keys (`tui.vimMode`); `on` / `off`
 * set them. Same shape as `/steps`: the toggle needs the live value, so
 * the caller applies and persists it.
 */
function dispatchVimSub(rawArgs: string): SlashDispatchResult {
  const verb = rawArgs.trim().toLowerCase();
  if (verb.length === 0) return pureActions([], { vimVerb: "toggle" });
  if (verb === "on" || verb === "off") return pureActions([], { vimVerb: verb });
  return pureActions([], {
    systemMessage: `usage: /vim [on|off] (got "${rawArgs.trim()}")`,
  });
}

/**
 * `/mouse` with no argument reports state; `on` / `off` set it. Any
 * other word is rejected rather than guessed at — a typo'd `/mouse ff`
 * silently disabling clicks would be a maddening bug to chase.
 */
function dispatchMouseSub(rawArgs: string): SlashDispatchResult {
  const verb = rawArgs.trim().toLowerCase();
  if (verb.length === 0) return pureActions([], { mouseVerb: "status" });
  if (verb === "on" || verb === "enable") {
    return pureActions([], { mouseVerb: "on" });
  }
  if (verb === "off" || verb === "disable") {
    return pureActions([], { mouseVerb: "off" });
  }
  return pureActions([], {
    systemMessage: `usage: /mouse [on|off] (got "${rawArgs.trim()}")`,
  });
}

function dispatchThemeSub(rawArgs: string): SlashDispatchResult {
  const arg = rawArgs.trim().toLowerCase();
  if (arg.length === 0) {
    return pureActions([{ type: "theme_picker_opened" }]);
  }
  if (arg === "list") {
    return pureActions([], {
      systemMessage: `available themes:\n  ${THEME_NAMES.join("\n  ")}`,
    });
  }
  if (!isThemeName(arg)) {
    return pureActions([], {
      systemMessage: `unknown theme: ${arg}\navailable: ${THEME_NAMES.join(", ")}`,
    });
  }
  return pureActions([{ type: "theme_set", name: arg }], {
    setThemeName: arg,
    systemMessage: `theme set to ${arg}`,
  });
}

/**
 * Sub-dispatcher for `/model [verb] [args]` (aliases: `/models`,
 * `/local`). `/model` and `/models` used to be separate commands that
 * only differed in bare behavior (tab jump + picker request vs tab jump
 * + route sync), which read as two commands opening the same window;
 * the two were merged under the singular name (the industry-standard
 * spelling) so either lands in one place. Accepted shapes:
 *   - (bare)        — open the LLM tab on the active local/cloud route,
 *                     focus the inline model list's `filter:` row and
 *                     ensure the catalog is loaded (#62). On a local
 *                     route the focus action no-ops (the reducer flips
 *                     the pane to cloud only for explicit `f`), leaving
 *                     the tab switch as the whole effect there.
 *                     `/local` pins the local pane and skips the list.
 *   - `pull <id>`   — open the tab and kick off a pull for the given id.
 *   - `use <id>`    — open the tab and set the given id as active.
 *   - `status`      — emit the managed-runtime status line in the feed.
 *   - `<base-url>`  — persist the base URL for external mode (back-compat).
 */
function dispatchModelsSub(
  rawArgs: string,
  commandName: string,
): SlashDispatchResult {
  const argPart = rawArgs.trim();
  const bits = argPart.split(/\s+/).filter(Boolean);
  if (argPart.length === 0) {
    if (commandName === "local") {
      return pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "llm" },
        { type: "llm_mode_set", mode: "local" },
      ]);
    }
    // The inline model list replaces the modal picker in the Cloud pane:
    // jump to the active route, focus the `filter:` row and ensure the
    // catalog is loaded. The ensure request is intercepted by
    // submit-handler and routed through the orchestrator callback — a
    // dispatched reducer action never reaches the bus the orchestrator
    // listens on.
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "llm_mode_set_to_active_route" },
      { type: "llm_cloud_filter_focus_set", focused: true },
      { type: "providers_inline_models_ensure_requested", providerId: null },
    ]);
  }
  if (bits[0] === "favorite" || bits[0] === "favorites" || bits[0] === "fav") {
    const ring = parseModelRingCommand(bits.slice(1).join(" "));
    return ring ? pureActions([], { modelRingCommand: ring }) : pureActions([], { systemMessage: MODEL_RING_USAGE });
  }
  if (bits[0] === "pull" && bits[1]) {
    return {
      ...pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "llm" },
        { type: "llm_focus_set", focus: "local" },
      ]),
      localModelsPullModelId: bits[1],
    };
  }
  if (bits[0] === "use" && bits[1]) {
    return {
      ...pureActions([
        { type: "ui_mode_set", mode: "debug" },
        { type: "tab_changed", tab: "llm" },
        { type: "llm_focus_set", focus: "local" },
      ]),
      localModelsUseModelId: bits[1],
    };
  }
  if (bits[0] === "upgrade") {
    const verb = bits.slice(1).join(" ");
    return isStarterUpgradeVerb(verb)
      ? { ...pureActions([]), localModelsUpgradeVerb: verb }
      : pureActions([], { systemMessage: "usage: /model upgrade [download | not-now | switch | later]" });
  }
  if (bits[0] === "engine") {
    if (bits[1] !== "atomic-core" && bits[1] !== "llama-server") {
      return pureActions([], { systemMessage: "usage: /model engine <engine> (stop models first)" });
    }
    return { ...pureActions([]), localModelsEngine: bits[1] };
  }
  if (bits[0] === "status") {
    return pureActions([], { triggerLocalModelsStatus: true });
  }
  try {
    const url = normalizeLocalLlmBaseUrl(argPart);
    return { ...pureActions([]), persistLlamaUrl: url };
  } catch {
    return pureActions([], {
      systemMessage:
        "usage: /model | /model pull <id> | /model use <id> | /model upgrade | /model favorite | /model status | /model <base-url>",
    });
  }
}

/**
 * Sub-dispatcher for `/task <verb> [args]`. Accepted verbs:
 *   - `new`         — open the create form in the Tasks tab.
 *   - `cancel <id>` — enqueue a cancellation side-effect.
 *   - `run <id>`    — enqueue a run-now side-effect.
 */
function dispatchTaskSub(rawArgs: string): SlashDispatchResult {
  const [verb, ...rest] = rawArgs.trim().split(/\s+/);
  const verbLower = (verb ?? "").toLowerCase();
  if (verbLower === "new" || verbLower === "create") {
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "tasks" },
      { type: "tasks_create_form_opened" },
    ]);
  }
  if (verbLower === "cancel") {
    const id = rest.join(" ").trim();
    if (id.length === 0) {
      return pureActions([], { systemMessage: "usage: /task cancel <id>" });
    }
    return pureActions([], { taskCancelId: id });
  }
  if (verbLower === "run") {
    const id = rest.join(" ").trim();
    if (id.length === 0) {
      return pureActions([], { systemMessage: "usage: /task run <id>" });
    }
    return pureActions([], { taskRunId: id });
  }
  return pureActions([], {
    systemMessage: "usage: /task new | /task cancel <id> | /task run <id>",
  });
}

/**
 * Sub-dispatcher for `/skills [verb]`. Bare `/skills` opens the Skills
 * tab (the visual catalog). The legacy "dump catalog in chat" flow is
 * preserved under `/skills dump` for users who want a flat text dump
 * piped through the chat transcript (e.g. agent-readable output).
 */
function dispatchMemorySub(rawArgs: string): SlashDispatchResult {
  const argPart = rawArgs.trim();
  if (argPart.length === 0) {
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "memory" },
      {
        type: "memory_refresh_requested",
        channel: "profile",
        notesArchiveFilter: "active",
        searchQuery: "",
      },
    ]);
  }
  if (argPart.toLowerCase() === "dump") {
    return pureActions([], { triggerMemoryDump: true });
  }
  return pureActions([], {
    systemMessage: "usage: /memory | /memory dump",
  });
}

function dispatchMcpSub(rawArgs: string): SlashDispatchResult {
  const argPart = rawArgs.trim();
  if (argPart.length === 0) {
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "mcp" },
      { type: "mcp_refresh_requested" },
    ]);
  }
  if (argPart.toLowerCase() === "add") {
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "mcp" },
      { type: "mcp_add_modal_opened" },
    ]);
  }
  const removeMatch = argPart.match(/^remove\s+(\S+)\s*$/i);
  if (removeMatch) {
    const name = removeMatch[1]!;
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "mcp" },
      { type: "mcp_remove_confirm_opened", name },
    ]);
  }
  const authMatch = argPart.match(/^(auth|signout)\s+(\S+)\s*$/i);
  if (authMatch) {
    return pureActions([], {
      mcpAuthVerb: {
        action: authMatch[1]!.toLowerCase() === "auth" ? "signin" : "signout",
        name: authMatch[2]!,
      },
    });
  }
  return pureActions([], {
    systemMessage:
      "usage: /mcp | /mcp add | /mcp remove <name> | /mcp auth <name> | /mcp signout <name>",
  });
}

function dispatchLlmSub(rawArgs: string): SlashDispatchResult {
  const argPart = rawArgs.trim();
  const modelModeMatch = argPart.match(/^model-mode(?:\s+(.*))?$/i);
  if (modelModeMatch) {
    const command = parseModelModeCommand(modelModeMatch[1] ?? "");
    return command
      ? pureActions([], { modelModeCommand: command })
      : pureActions([], { systemMessage: MODEL_MODE_USAGE });
  }
  if (argPart.length === 0) {
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "providers_refresh_requested" },
    ]);
  }
  const providerMatch = argPart.match(/^provider\s+(\S+)\s*$/i);
  if (providerMatch) {
    const id = providerMatch[1]!;
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "llm_focus_set", focus: "cloud" },
      { type: "providers_set_active_text", id },
    ]);
  }
  // `/llm fallback` deep-links to the fourth pane — the pane switcher
  // (`[`/`]`) is invisible from the chat surface, so without this the
  // Fallback pane is only reachable by keyboard exploration. The refresh
  // matches bare `/llm`: the slash path enters the tab via reducer
  // actions, bypassing `onProvidersTabRefresh`, so without it the chain
  // mirror shows whatever the last refresh produced (stale if config
  // changed externally mid-session).
  if (/^fallback$/i.test(argPart)) {
    return pureActions(FALLBACK_PANE_ACTIONS);
  }
  // `/llm fallback local-first on|off` (ATO-2434): the same switch as `o`
  // in the Fallback pane. It opens the pane too, so the result (or why
  // the write was refused) is on screen rather than only in the feed.
  const localFirstMatch = argPart.match(/^fallback\s+local-first(?:\s+(\S+))?\s*$/i);
  if (localFirstMatch) {
    const verb = localFirstMatch[1]?.toLowerCase();
    if (verb === "on" || verb === "off") {
      return pureActions(FALLBACK_PANE_ACTIONS, { fallbackLocalFirst: verb === "on" });
    }
    return pureActions([], { systemMessage: LOCAL_FIRST_USAGE });
  }
  // `/llm check` exercises the real turn contract against the active
  // provider — streaming, tools payload, a forced native tool call —
  // and reports what came back. A reachable `/v1/models` says nothing
  // about any of that, so until now the first real message was the
  // test. Explicit only: it spends requests against the operator's own
  // account and must never run on a turn path.
  if (/^check$/i.test(argPart)) {
    return pureActions(
      [{ type: "providers_contract_probe_requested", providerId: null }],
      {
        systemMessage:
          "checking the active provider's streaming tool-call contract — this sends one request",
      },
    );
  }
  // `/llm restart` bounces a wedged local model server from the chat
  // surface. Until now the only restart was the LLM pane's `s` toggle
  // pressed twice, which also stops the embedding daemon and turns
  // hybrid recall off — and nothing on the chat surface pointed at it.
  if (/^restart$/i.test(argPart)) {
    return pureActions([{ type: "local_models_daemon_restart_requested" }], {
      systemMessage:
        "asking the local model server to restart — the feed carries the outcome",
    });
  }
  return pureActions([], {
    systemMessage:
      "usage: /llm | /llm provider <id> | /llm model-mode [local|cloud|inherit] [provider-id] [model-id] | /llm check | /llm fallback | /llm fallback local-first on|off | /llm restart",
  });
}

/** What `/llm fallback` dispatches: open the Fallback pane on fresh data. */
const FALLBACK_PANE_ACTIONS: readonly TuiAction[] = [
  { type: "ui_mode_set", mode: "debug" },
  { type: "tab_changed", tab: "llm" },
  { type: "llm_mode_set", mode: "fallback" },
  { type: "providers_refresh_requested" },
];

const LOCAL_FIRST_USAGE =
  "usage: /llm fallback local-first on|off (start each turn on the local model, cloud when it fails)";

/**
 * `/tools` answers "what can this agent actually do" without touching a
 * panel: the listing is pure text, filtered through the same config
 * gates the runtime applies so disabled families never show up.
 * Users used to search /skills for "filesystem", find nothing, and
 * conclude the agent could not touch files (#71).
 */
function dispatchToolsSub(rawArgs: string): SlashDispatchResult {
  const query = rawArgs.trim();
  return pureActions([], {
    systemMessage:
      query.length === 0 ? renderToolsOverview() : renderToolsSearch(query),
  });
}

function dispatchSkillsSub(rawArgs: string): SlashDispatchResult {
  const argPart = rawArgs.trim();
  if (argPart.length === 0) {
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "skills" },
    ]);
  }
  if (argPart.toLowerCase() === "dump") {
    return pureActions([], { triggerSkillCatalogDump: true });
  }
  const [verb, ...rest] = argPart.split(/\s+/);
  const verbLower = (verb ?? "").toLowerCase();
  const openSkillsTab: TuiAction[] = [
    { type: "ui_mode_set", mode: "debug" },
    { type: "tab_changed", tab: "skills" },
  ];
  if (verbLower === "browse") {
    return pureActions(openSkillsTab, { skillHubBrowse: true });
  }
  if (verbLower === "search") {
    return pureActions(openSkillsTab, {
      skillHubSearchQuery: rest.join(" ").trim(),
    });
  }
  if (verbLower === "install") {
    const id = rest.join(" ").trim();
    if (id.length === 0) {
      return pureActions([], {
        systemMessage: "usage: /skills install <owner/repo[/path]>",
      });
    }
    return pureActions(openSkillsTab, { skillHubInstallId: id });
  }
  return pureActions([], {
    systemMessage:
      "usage: /skills | /skills dump | /skills browse | /skills search <q> | /skills install <id>",
  });
}

/**
 * Sub-dispatcher for `/skill <verb> <name>`. Accepted verbs:
 *   - `enable <name>`  — enable a previously disabled skill.
 *   - `disable <name>` — hide a skill from the registry without deleting files.
 */
function dispatchSkillSub(rawArgs: string): SlashDispatchResult {
  const [verb, ...rest] = rawArgs.trim().split(/\s+/);
  const verbLower = (verb ?? "").toLowerCase();
  if (verbLower === "enable") {
    const name = rest.join(" ").trim();
    if (name.length === 0) {
      return pureActions([], { systemMessage: "usage: /skill enable <name>" });
    }
    return pureActions([], { skillEnableName: name });
  }
  if (verbLower === "disable") {
    const name = rest.join(" ").trim();
    if (name.length === 0) {
      return pureActions([], { systemMessage: "usage: /skill disable <name>" });
    }
    return pureActions([], { skillDisableName: name });
  }
  return pureActions([], {
    systemMessage: "usage: /skill enable <name> | /skill disable <name>",
  });
}

/**
 * Sub-dispatcher for `/telegram [verb]`. Bare `/telegram` opens the
 * Telegram tab. Verbs (`enable | disable | start | stop | restart |
 * pair | clear-token | clear-owner`) are forwarded to the orchestrator
 * as side-effect flags. The token itself is entered in the Integrations
 * tab — slash commands never accept a token argument so the value never
 * lands in shell history.
 */
function dispatchTelegramSub(rawArgs: string): SlashDispatchResult {
  const argPart = rawArgs.trim();
  if (argPart.length === 0) {
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "integrations" },
    ]);
  }
  const verb = argPart.split(/\s+/)[0]?.toLowerCase() ?? "";
  switch (verb) {
    case "enable":
    case "disable":
    case "start":
    case "stop":
    case "restart":
    case "pair":
    case "clear-token":
    case "clear-owner":
      return {
        ...pureActions([
          { type: "ui_mode_set", mode: "debug" },
          { type: "tab_changed", tab: "integrations" },
        ]),
        telegramVerb: verb,
      };
    default:
      return pureActions([], {
        systemMessage:
          "usage: /telegram | /telegram enable | disable | start | stop | restart | pair | clear-token | clear-owner",
      });
  }
}

/**
 * Sub-dispatcher for `/privacy [analytics <verb>]`. Bare `/privacy`
 * opens the Privacy tab. `/privacy analytics on|off|status` forwards to
 * the same analytics side-effect as the top-level `/analytics` command.
 * The old `/privacy level` / `/privacy approve` surface is gone: the
 * approval stance is the coding-mode control in the composer now.
 */
function dispatchPrivacySub(rawArgs: string): SlashDispatchResult {
  const argPart = rawArgs.trim();
  if (argPart.length === 0) {
    return pureActions([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "privacy" },
    ]);
  }
  const bits = argPart.split(/\s+/);
  if ((bits[0] ?? "").toLowerCase() === "analytics") {
    return dispatchAnalyticsSub(bits.slice(1).join(" "));
  }
  return pureActions([], {
    systemMessage: "usage: /privacy | /privacy analytics on|off|status",
  });
}

/**
 * Sub-dispatcher for `/analytics <verb>`. Maps `on`/`enable`,
 * `off`/`disable`, and `status` onto `analyticsVerb`. Every verb also
 * opens the Privacy tab so the effect is visible.
 */
function dispatchAnalyticsSub(rawArgs: string): SlashDispatchResult {
  const verb = rawArgs.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const openPrivacyTab: TuiAction[] = [
    { type: "ui_mode_set", mode: "debug" },
    { type: "tab_changed", tab: "privacy" },
  ];
  if (verb === "on" || verb === "enable") {
    return pureActions(openPrivacyTab, { analyticsVerb: "enable" });
  }
  if (verb === "off" || verb === "disable") {
    return pureActions(openPrivacyTab, { analyticsVerb: "disable" });
  }
  if (verb === "status") {
    return pureActions(openPrivacyTab, { analyticsVerb: "status" });
  }
  return pureActions([], {
    systemMessage: "usage: /analytics on | off | status",
  });
}
