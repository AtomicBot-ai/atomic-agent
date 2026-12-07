import { describe, expect, it } from "vitest";
import { dispatchSlashCommand } from "./slash-command-handler.js";
import { SLASH_COMMANDS } from "./slash-commands.js";
import { MAX_COMPACTION_INSTRUCTIONS_CHARS } from "../../runtime/compaction-instructions.js";
import { DISCORD_INVITE_URL } from "../community-links.js";

describe("dispatchSlashCommand", () => {
  it("lists slash commands with descriptions for /help", () => {
    const result = dispatchSlashCommand("/help");
    expect(result.systemMessage).toBeDefined();
    expect(result.systemMessage).toContain("slash commands:");
    expect(result.systemMessage).toContain("/dump");
    expect(result.systemMessage).toContain("/clear");
    expect(result.systemMessage).toContain("clear chat transcript");
    expect(result.systemMessage).toContain("/quit");
    expect(result.systemMessage).toContain("aliases: /exit");
  });

  it("/discord opens the live invite and prints it for SSH sessions (ATO-1465)", () => {
    expect(DISCORD_INVITE_URL).toBe("https://discord.gg/DCqtG8WZX8");
    const result = dispatchSlashCommand("/discord");
    expect(result.openUrl).toBe(DISCORD_INVITE_URL);
    expect(result.systemMessage).toContain(DISCORD_INVITE_URL);
    expect(result.actions).toEqual([]);
    expect(result.clearBuffer).toBe(true);
    expect(result.forwardAsMessage).toBe(false);
  });

  it("registers /discord and lists it in /help (ATO-1465)", () => {
    expect(SLASH_COMMANDS.some((c) => c.name === "discord")).toBe(true);
    expect(dispatchSlashCommand("/help").systemMessage).toContain(
      "/discord — open our Discord server",
    );
  });

  it("opens the Integrations tab for /integrations", () => {
    // Registering a MenuPlaceNode with a `slash` only lists the command
    // in the palette and binds its chord -- execution still needs a case
    // here, and without one the command answers "not yet implemented".
    const result = dispatchSlashCommand("/integrations");
    expect(result.systemMessage).toBeUndefined();
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "integrations" },
      { type: "integrations_message_cleared" },
    ]);
  });

  it("/telegram has no token verb: the token is entered in Integrations", () => {
    const result = dispatchSlashCommand("/telegram token");
    expect(result.telegramVerb).toBeUndefined();
    expect(result.systemMessage).toContain("usage: /telegram");
    expect(result.systemMessage).not.toMatch(/\| token \|/);
  });

  it("/mcp auth and /mcp signout start and end a browser sign-in", () => {
    expect(dispatchSlashCommand("/mcp auth monid").mcpAuthVerb).toEqual({
      action: "signin",
      name: "monid",
    });
    expect(dispatchSlashCommand("/mcp signout monid").mcpAuthVerb).toEqual({
      action: "signout",
      name: "monid",
    });
    const bare = dispatchSlashCommand("/mcp auth");
    expect(bare.mcpAuthVerb).toBeUndefined();
    expect(bare.systemMessage).toContain("/mcp auth <name>");
  });

  it("leaves no palette command without a dispatch case", () => {
    // The generic guard for the bug above: every command the palette
    // advertises must actually do something when typed.
    for (const command of SLASH_COMMANDS) {
      const result = dispatchSlashCommand(`/${command.name}`);
      expect(
        result.systemMessage ?? "",
        `/${command.name} is listed but not dispatched`,
      ).not.toContain("not yet implemented");
    }
  });

  it("/settings answers with the settings overview as text (ATO-41)", () => {
    const result = dispatchSlashCommand("/settings");
    expect(result.actions).toEqual([]);
    expect(result.systemMessage).toContain("settings in config.json");
    expect(result.systemMessage).toContain("/settings <words>");
  });

  it("forwards non-slash input as a regular message", () => {
    const result = dispatchSlashCommand("hello world");
    expect(result.forwardAsMessage).toBe(true);
    expect(result.actions).toEqual([]);
  });

  it("dispatches chat_cleared for /clear", () => {
    const result = dispatchSlashCommand("/clear");
    expect(result.actions).toEqual([{ type: "chat_cleared" }]);
    expect(result.clearBuffer).toBe(true);
    expect(result.forwardAsMessage).toBe(false);
  });

  it("signals triggerQuit for /quit and its alias /exit", () => {
    const quit = dispatchSlashCommand("/quit");
    expect(quit.triggerQuit).toBe(true);
    const exit = dispatchSlashCommand("/exit");
    expect(exit.triggerQuit).toBe(true);
  });

  /**
   * Off the menu, still a command: the row read badly among entries that
   * name a destination, but typing it is an explicit act and the muscle
   * memory is real.
   */
  it("toggles ui mode for /debug", () => {
    const result = dispatchSlashCommand("/debug");
    expect(result.actions).toEqual([{ type: "ui_mode_toggled" }]);
  });

  it("opens the Observe section default tab for /observe", () => {
    const result = dispatchSlashCommand("/observe");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "feed" },
    ]);
  });

  it("opens the Manage section default tab for /manage", () => {
    const result = dispatchSlashCommand("/manage");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "tasks" },
    ]);
  });

  it("returns to the Run section for /run (alias of /chat)", () => {
    const result = dispatchSlashCommand("/run");
    expect(result.actions).toEqual([{ type: "ui_mode_set", mode: "chat" }]);
  });

  it("bare /runmode opens the composer's backend switch", () => {
    const result = dispatchSlashCommand("/runmode");
    expect(result.actions).toEqual([
      { type: "composer_switch_opened", kind: "backend" },
    ]);
    expect(result.runModeVerb).toBeUndefined();
  });

  it("/runmode <mode> and /runmode status hand a verb to the caller", () => {
    expect(dispatchSlashCommand("/runmode fusion").runModeVerb).toBe("fusion");
    expect(dispatchSlashCommand("/runmode fusion").actions).toEqual([]);
    expect(dispatchSlashCommand("/runmode status").runModeVerb).toBe("status");
  });

  it("/runmode with an unknown mode prints usage and does nothing", () => {
    const result = dispatchSlashCommand("/runmode hybrid");
    expect(result.actions).toEqual([]);
    expect(result.runModeVerb).toBeUndefined();
    expect(result.systemMessage).toMatch(/unknown run mode "hybrid"/);
  });

  it("switches to debug mode and tab for /logs", () => {
    const result = dispatchSlashCommand("/logs");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "logs" },
    ]);
  });

  it("returns an unknown-command notice when the name is not registered", () => {
    const result = dispatchSlashCommand("/no-such-thing");
    expect(result.actions).toEqual([]);
    expect(result.systemMessage).toContain("unknown command");
    expect(result.clearBuffer).toBe(true);
  });

  it("signals triggerSessionPicker for /sessions", () => {
    const result = dispatchSlashCommand("/sessions");
    expect(result.triggerSessionPicker).toBe(true);
    expect(result.triggerSessionNew).toBe(false);
  });

  it("asks for the Trash list or a restore for /sessions --deleted | --restore (ATO-2474)", () => {
    const list = dispatchSlashCommand("/sessions --deleted");
    expect(list.sessionsTrash).toEqual({ verb: "list" });
    expect(list.triggerSessionPicker).toBe(false);
    const restore = dispatchSlashCommand("/sessions --restore 3");
    expect(restore.sessionsTrash).toEqual({ verb: "restore", target: "3" });
    const odd = dispatchSlashCommand("/sessions --nope");
    expect(odd.sessionsTrash).toBeUndefined();
    expect(odd.triggerSessionPicker).toBe(false);
    expect(odd.systemMessage).toContain("--deleted");
  });

  it("signals triggerRewindPicker for /rewind (ATO-1057)", () => {
    const result = dispatchSlashCommand("/rewind");
    expect(result.triggerRewindPicker).toBe(true);
    expect(result.triggerSessionPicker).toBe(false);
    expect(result.clearBuffer).toBe(true);
    expect(result.systemMessage).toBeUndefined();
  });

  it("asks to export the open chat for /export, with the format and path (ATO-1054)", () => {
    expect(dispatchSlashCommand("/export").chatExport).toEqual({ format: "markdown", path: null });
    expect(dispatchSlashCommand("/export pdf ~/Documents/trip notes.pdf").chatExport).toEqual({
      format: "pdf",
      path: "~/Documents/trip notes.pdf",
    });
    const result = dispatchSlashCommand("/export docx");
    expect(result.chatExport).toEqual({ format: "docx", path: null });
    expect(result.clearBuffer).toBe(true);
    expect(result.systemMessage).toBeUndefined();
  });

  it("signals triggerSessionNew for /new", () => {
    const result = dispatchSlashCommand("/new");
    expect(result.triggerSessionNew).toBe(true);
    expect(result.triggerSessionPicker).toBe(false);
  });

  it("asks for a worktree session for /new worktree only", () => {
    for (const buffer of ["/new worktree", "/new --worktree", "/new WORKTREE"]) {
      const result = dispatchSlashCommand(buffer);
      expect(result.triggerSessionNew).toBe(true);
      expect(result.sessionNewWorktree).toBe(true);
    }
    expect(dispatchSlashCommand("/new").sessionNewWorktree).toBeUndefined();
    expect(dispatchSlashCommand("/new something").sessionNewWorktree).toBeUndefined();
  });

  it("signals triggerIncognitoSession for /incognito, and /new does not (ATO-586)", () => {
    const result = dispatchSlashCommand("/incognito");
    expect(result.triggerIncognitoSession).toBe(true);
    expect(result.triggerSessionNew).toBe(false);
    expect(result.forwardAsMessage).toBe(false);
    expect(dispatchSlashCommand("/new").triggerIncognitoSession).not.toBe(true);
  });

  it("signals triggerNewWindow for /window and its alias", () => {
    // `/new` restarts the session in place; `/window` is the OS-level
    // sibling of Ctrl+N — the two must never be confused.
    for (const buffer of ["/window", "/newwindow"]) {
      const result = dispatchSlashCommand(buffer);
      expect(result.triggerNewWindow).toBe(true);
      expect(result.triggerSessionNew).toBe(false);
      expect(result.forwardAsMessage).toBe(false);
    }
    expect(dispatchSlashCommand("/new").triggerNewWindow).toBe(false);
  });

  it("dispatches the rail fold toggle for /sidebar", () => {
    // Pure state, so the toggle rides `actions` like /expand does —
    // no trigger flag, no callback.
    const result = dispatchSlashCommand("/sidebar");
    expect(result.actions).toEqual([{ type: "sidebar_collapse_toggled" }]);
    expect(result.forwardAsMessage).toBe(false);
    expect(result.clearBuffer).toBe(true);
  });

  it("opens the Memory tab for bare /memory", () => {
    const result = dispatchSlashCommand("/memory");
    expect(result.triggerMemoryDump).toBe(false);
    expect(result.actions[0]).toEqual({ type: "ui_mode_set", mode: "debug" });
    expect(result.actions[1]).toEqual({ type: "tab_changed", tab: "memory" });
    expect(result.clearBuffer).toBe(true);
  });

  it("signals triggerMemoryDump for /memory dump", () => {
    const result = dispatchSlashCommand("/memory dump");
    expect(result.triggerMemoryDump).toBe(true);
    expect(result.actions).toEqual([]);
    expect(result.clearBuffer).toBe(true);
  });

  it("opens the Skills tab for bare /skills", () => {
    const result = dispatchSlashCommand("/skills");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "skills" },
    ]);
    expect(result.triggerSkillCatalogDump).toBe(false);
    expect(result.clearBuffer).toBe(true);
  });

  it("signals triggerSkillCatalogDump for legacy /skills dump", () => {
    const result = dispatchSlashCommand("/skills dump");
    expect(result.triggerSkillCatalogDump).toBe(true);
    expect(result.actions).toEqual([]);
    expect(result.clearBuffer).toBe(true);
  });

  it("emits skillEnableName for /skill enable <name>", () => {
    const result = dispatchSlashCommand("/skill enable apple-notes");
    expect(result.skillEnableName).toBe("apple-notes");
    expect(result.skillDisableName).toBeUndefined();
    expect(result.clearBuffer).toBe(true);
  });

  it("emits skillDisableName for /skill disable <name>", () => {
    const result = dispatchSlashCommand("/skill disable apple-notes");
    expect(result.skillDisableName).toBe("apple-notes");
    expect(result.skillEnableName).toBeUndefined();
  });

  it("rejects /skill enable with no name", () => {
    const result = dispatchSlashCommand("/skill enable");
    expect(result.skillEnableName).toBeUndefined();
    expect(result.systemMessage).toMatch(/usage: \/skill enable/);
  });

  it("/feedback opens the interview form; /feedback never hides the invite (ATO-1467)", () => {
    expect(dispatchSlashCommand("/feedback").feedbackVerb).toBe("open");
    expect(dispatchSlashCommand("/feedback never").feedbackVerb).toBe("never");
    expect(dispatchSlashCommand("/feedback  NEVER ").feedbackVerb).toBe("never");
    const odd = dispatchSlashCommand("/feedback maybe");
    expect(odd.feedbackVerb).toBeUndefined();
    expect(odd.systemMessage).toMatch(/usage: `\/feedback`/);
    expect(dispatchSlashCommand("/help").systemMessage).toContain("/feedback");
  });

  it("signals triggerIssueReport for /report without a chat line", () => {
    const result = dispatchSlashCommand("/report");
    expect(result.triggerIssueReport).toBe(true);
    expect(result.clearBuffer).toBe(true);
    expect(result.systemMessage).toBeUndefined();
  });

  it("treats /bug as an alias of /report (ATO-1466)", () => {
    const result = dispatchSlashCommand("/bug");
    expect(result.triggerIssueReport).toBe(true);
    expect(result.systemMessage).toBeUndefined();
  });

  it("signals triggerDebugBundleDump for /dump", () => {
    const result = dispatchSlashCommand("/dump");
    expect(result.triggerDebugBundleDump).toBe(true);
    expect(result.actions).toEqual([]);
    expect(result.clearBuffer).toBe(true);
    expect(result.systemMessage).toContain("debug bundle");
  });

  it("opens the LLM panel on the active route and focuses the inline model filter for /model", () => {
    const result = dispatchSlashCommand("/model");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "llm_mode_set_to_active_route" },
      { type: "llm_cloud_filter_focus_set", focused: true },
      // Intercepted by submit-handler and routed through the
      // orchestrator callback; it must never reach the reducer.
      { type: "providers_inline_models_ensure_requested", providerId: null },
    ]);
  });

  it("supports /local as an alias for the local LLM panel", () => {
    const result = dispatchSlashCommand("/local");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "llm_mode_set", mode: "local" },
    ]);
  });

  it("treats /models as an alias of /model (same actions)", () => {
    expect(dispatchSlashCommand("/models").actions).toEqual(
      dispatchSlashCommand("/model").actions,
    );
  });

  it("routes /models subcommands through the /model dispatcher", () => {
    const result = dispatchSlashCommand("/models use qwen-3.5-4b");
    expect(result.localModelsUseModelId).toBe("qwen-3.5-4b");
  });

  it("requests persistLlamaUrl for /models with a valid URL", () => {
    const result = dispatchSlashCommand("/models http://127.0.0.1:19999");
    expect(result.persistLlamaUrl).toBe("http://127.0.0.1:19999");
    expect(result.clearBuffer).toBe(true);
  });

  it("returns a usage system message for /models with an invalid URL", () => {
    const result = dispatchSlashCommand("/models http://[unclosed");
    expect(result.persistLlamaUrl).toBeUndefined();
    expect(result.systemMessage).toContain("usage");
  });

  it("captures /models pull <id> for orchestrator dispatch", () => {
    const result = dispatchSlashCommand("/models pull qwen-3.5-4b");
    expect(result.localModelsPullModelId).toBe("qwen-3.5-4b");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "llm_focus_set", focus: "local" },
    ]);
  });

  it("captures /model upgrade [verb] for the starter upgrade offer (ATO-4567)", () => {
    expect(dispatchSlashCommand("/model upgrade").localModelsUpgradeVerb).toBe("");
    expect(dispatchSlashCommand("/model upgrade switch").localModelsUpgradeVerb).toBe("switch");
    expect(dispatchSlashCommand("/models upgrade not-now").localModelsUpgradeVerb).toBe("not-now");
    const wrong = dispatchSlashCommand("/model upgrade now");
    expect(wrong.localModelsUpgradeVerb).toBeUndefined();
    expect(wrong.systemMessage).toContain("usage: /model upgrade");
  });

  it("captures /models use <id> for orchestrator dispatch", () => {
    const result = dispatchSlashCommand("/models use qwen-3.5-4b");
    expect(result.localModelsUseModelId).toBe("qwen-3.5-4b");
  });

  it("opens the LLM panel for /llm without forcing the current mode", () => {
    const result = dispatchSlashCommand("/llm");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "providers_refresh_requested" },
    ]);
  });

  it("switches text provider through the unified LLM tab", () => {
    const result = dispatchSlashCommand("/llm provider openrouter");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "llm_focus_set", focus: "cloud" },
      { type: "providers_set_active_text", id: "openrouter" },
    ]);
  });

  it("deep-links /llm fallback straight to the Fallback pane", () => {
    const result = dispatchSlashCommand("/llm fallback");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "llm_mode_set", mode: "fallback" },
      // Same refresh as bare /llm: the deep link reaches the tab via
      // reducer actions (not onProvidersTabRefresh), so it must request
      // its own re-read or the chain mirror can arrive stale.
      { type: "providers_refresh_requested" },
    ]);
  });

  it("/llm fallback local-first on|off opens the pane and carries the value (ATO-2434)", () => {
    const pane = [
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "llm" },
      { type: "llm_mode_set", mode: "fallback" },
      { type: "providers_refresh_requested" },
    ];
    const on = dispatchSlashCommand("/llm fallback local-first on");
    expect(on.actions).toEqual(pane);
    expect(on.fallbackLocalFirst).toBe(true);
    const off = dispatchSlashCommand("/llm fallback LOCAL-FIRST Off");
    expect(off.actions).toEqual(pane);
    expect(off.fallbackLocalFirst).toBe(false);
    // Bare `/llm fallback` still only opens the pane.
    expect(dispatchSlashCommand("/llm fallback").fallbackLocalFirst).toBeUndefined();
  });

  it("/llm fallback local-first without on/off answers with its usage", () => {
    for (const input of ["/llm fallback local-first", "/llm fallback local-first maybe"]) {
      const result = dispatchSlashCommand(input);
      expect(result.actions).toEqual([]);
      expect(result.fallbackLocalFirst).toBeUndefined();
      expect(result.systemMessage).toMatch(/^usage: \/llm fallback local-first on\|off/);
    }
  });

  it("lists local-first in the /llm usage line", () => {
    expect(dispatchSlashCommand("/llm nonsense").systemMessage).toContain(
      "/llm fallback local-first on|off",
    );
  });

  it("asks for a contract probe of the active provider on /llm check", () => {
    const result = dispatchSlashCommand("/llm check");
    expect(result.actions).toEqual([
      { type: "providers_contract_probe_requested", providerId: null },
    ]);
    // The operator is told a request is about to be spent on their key.
    expect(result.systemMessage).toContain("one request");
  });

  it("asks the orchestrator to bounce the local model server on /llm restart", () => {
    const result = dispatchSlashCommand("/llm restart");
    // A reducer no-op on purpose: `submit-handler` intercepts it and
    // calls `onLocalModelsDaemonRestartRequested`, the only path that
    // reaches `LocalModelsOrchestrator.restartDaemon`.
    expect(result.actions).toEqual([
      { type: "local_models_daemon_restart_requested" },
    ]);
    // Deliberately not "restarting…": the same command answers "nothing
    // local to restart" on a cloud route, and the chat line must not
    // contradict the feed.
    expect(result.systemMessage).toContain(
      "asking the local model server to restart",
    );
  });

  it("names /llm check and /llm restart in the usage line so they are discoverable", () => {
    const result = dispatchSlashCommand("/llm nonsense");
    expect(result.actions).toEqual([]);
    expect(result.systemMessage).toContain("/llm check");
    expect(result.systemMessage).toContain("/llm restart");
  });

  it("signals triggerLocalModelsStatus for /models status", () => {
    const result = dispatchSlashCommand("/models status");
    expect(result.triggerLocalModelsStatus).toBe(true);
  });

  it("jumps to the Tasks tab for /tasks", () => {
    const result = dispatchSlashCommand("/tasks");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "tasks" },
    ]);
  });

  it("jumps to the Import tab for /import", () => {
    const result = dispatchSlashCommand("/import");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "import" },
    ]);
  });

  it("opens the create form for /task new", () => {
    const result = dispatchSlashCommand("/task new");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "tasks" },
      { type: "tasks_create_form_opened" },
    ]);
  });

  it("returns taskCancelId for /task cancel <id>", () => {
    const result = dispatchSlashCommand("/task cancel abc123");
    expect(result.taskCancelId).toBe("abc123");
    expect(result.actions).toEqual([]);
  });

  it("returns taskRunId for /task run <id>", () => {
    const result = dispatchSlashCommand("/task run abc123");
    expect(result.taskRunId).toBe("abc123");
    expect(result.actions).toEqual([]);
  });

  it("prints usage when /task is called without a verb", () => {
    const result = dispatchSlashCommand("/task");
    expect(result.systemMessage).toContain("usage");
  });

  it("prints usage when /task cancel is called without an id", () => {
    const result = dispatchSlashCommand("/task cancel");
    expect(result.systemMessage).toContain("usage: /task cancel");
  });

  it("opens the interactive picker for bare /theme", () => {
    const result = dispatchSlashCommand("/theme");
    expect(result.actions).toEqual([{ type: "theme_picker_opened" }]);
    expect(result.setThemeName).toBeUndefined();
    expect(result.systemMessage).toBeUndefined();
  });

  it("lists available themes for /theme list", () => {
    const result = dispatchSlashCommand("/theme list");
    expect(result.systemMessage).toContain("available themes:");
    expect(result.systemMessage).toContain("khorne-red");
    expect(result.setThemeName).toBeUndefined();
    expect(result.actions).toEqual([]);
  });

  it("switches the theme for a known /theme <name>", () => {
    const result = dispatchSlashCommand("/theme khorne-red");
    expect(result.setThemeName).toBe("khorne-red");
    expect(result.actions).toEqual([{ type: "theme_set", name: "khorne-red" }]);
    expect(result.systemMessage).toContain("theme set to khorne-red");
  });

  it("rejects an unknown /theme <name> without switching", () => {
    const result = dispatchSlashCommand("/theme not-a-theme");
    expect(result.setThemeName).toBeUndefined();
    expect(result.actions).toEqual([]);
    expect(result.systemMessage).toContain("unknown theme");
  });

  it("opens the Privacy tab for bare /privacy", () => {
    const result = dispatchSlashCommand("/privacy");
    expect(result.actions).toEqual([
      { type: "ui_mode_set", mode: "debug" },
      { type: "tab_changed", tab: "privacy" },
    ]);
  });

  it("rejects the removed /privacy level and /privacy approve forms", () => {
    // The approval stance moved to the coding-mode control in the
    // composer; the old subcommands print usage instead of acting.
    for (const raw of [
      "/privacy level 3",
      "/privacy approve on",
      "/privacy approve off",
    ]) {
      const result = dispatchSlashCommand(raw);
      expect(result.actions).toEqual([]);
      expect(result.systemMessage).toContain(
        "usage: /privacy | /privacy analytics on|off|status",
      );
    }
  });

  it("still routes /privacy analytics <verb> to the analytics side-effect", () => {
    const result = dispatchSlashCommand("/privacy analytics off");
    expect(result.analyticsVerb).toBe("disable");
  });

  it("asks for the new default to be persisted on bare /steer and /queue", () => {
    const steer = dispatchSlashCommand("/steer");
    expect(steer.setWhileBusyMode).toBe("steer");
    expect(steer.actions).toEqual([
      { type: "while_busy_mode_changed", mode: "steer" },
    ]);

    // Bare /queue stays a side-effect-free listing — the menu node and
    // the parked chip both invite running it just to look.
    const queue = dispatchSlashCommand("/queue");
    expect(queue.setWhileBusyMode).toBeUndefined();
    expect(queue.queueVerb).toBe("list");
    expect(queue.actions).toEqual([]);

    const queueMode = dispatchSlashCommand("/queue mode");
    expect(queueMode.setWhileBusyMode).toBe("queue");
    expect(queueMode.actions).toEqual([
      { type: "while_busy_mode_changed", mode: "queue" },
    ]);
  });

  it("leaves the persisted default alone for the message-carrying forms", () => {
    const steer = dispatchSlashCommand("/steer use the staging db");
    expect(steer.submitWhileBusy).toEqual({
      mode: "steer",
      text: "use the staging db",
    });
    expect(steer.setWhileBusyMode).toBeUndefined();

    const queue = dispatchSlashCommand("/queue then deploy");
    expect(queue.submitWhileBusy).toEqual({
      mode: "queue",
      text: "then deploy",
    });
    expect(queue.setWhileBusyMode).toBeUndefined();

    expect(
      dispatchSlashCommand("/queue clear").setWhileBusyMode,
    ).toBeUndefined();
  });

  it("/queue next and /queue move reorder the parked messages; other words are still parked (ATO-2476)", () => {
    const next = dispatchSlashCommand("/queue next 3");
    expect(next.queueMove).toEqual({ from: 2, to: 0 });
    expect(next.submitWhileBusy).toBeUndefined();
    expect(dispatchSlashCommand("/queue move 1 2").queueMove).toEqual({ from: 0, to: 1 });
    const text = dispatchSlashCommand("/queue next steps for the doc");
    expect(text.queueMove).toBeUndefined();
    expect(text.submitWhileBusy).toEqual({ mode: "queue", text: "next steps for the doc" });
  });

  it("/uninstall opens the ladder and asks for a plan — it removes nothing", () => {
    const result = dispatchSlashCommand("/uninstall");
    expect(result.actions).toEqual([{ type: "uninstall_opened" }]);
    expect(result.triggerUninstallPlan).toBe(true);
    // Nothing here quits, aborts or otherwise acts: every decision is
    // the dialog's, and this command only opens it.
    expect(result.triggerQuit).toBe(false);
    expect(result.triggerAbort).toBe(false);
  });

  it("/onboarding asks to re-run first-time setup, and /setup is the same verb", () => {
    for (const line of ["/onboarding", "/setup"]) {
      const result = dispatchSlashCommand(line);
      expect(result.triggerOnboardingRerun, line).toBe(true);
      // The flow is the feedback; it opens over the chat, so a system
      // line would land behind it.
      expect(result.systemMessage, line).toBeUndefined();
      expect(result.actions, line).toEqual([]);
      expect(result.triggerQuit, line).toBe(false);
      expect(result.triggerSessionNew, line).toBe(false);
    }
  });

  it("lists /onboarding in /help", () => {
    expect(dispatchSlashCommand("/help").systemMessage).toContain(
      "/onboarding (aliases: /setup) — run first-time setup again",
    );
  });
});

describe("context compaction commands", () => {
  it("routes compact and show without forwarding a user message", () => {
    expect(dispatchSlashCommand("/compact")).toMatchObject({ compactionVerb: "run", forwardAsMessage: false });
    expect(dispatchSlashCommand("/compact show")).toMatchObject({ compactionVerb: "show", forwardAsMessage: false });
    expect(dispatchSlashCommand("/compact").compactionInstructions).toBeUndefined();
    expect(dispatchSlashCommand("/compound").compactionVerb).toBeUndefined();
    expect(dispatchSlashCommand("/help").systemMessage).toContain("/compact —");
    expect(dispatchSlashCommand("/help").systemMessage).not.toContain("/compound");
  });

  it("passes any other text as what the summary must keep (ATO-661)", () => {
    expect(dispatchSlashCommand("/compact keep the names of failing tests")).toMatchObject({
      compactionVerb: "run", compactionInstructions: "keep the names of failing tests", forwardAsMessage: false,
    });
    expect(dispatchSlashCommand("/compact show me the paths").compactionInstructions).toBe("show me the paths");
    const tooLong = dispatchSlashCommand(`/compact ${"x".repeat(MAX_COMPACTION_INSTRUCTIONS_CHARS + 1)}`);
    expect(tooLong.compactionVerb).toBeUndefined();
    expect(tooLong.systemMessage).toContain("Usage: /compact [show | what to keep]");
    expect(tooLong.systemMessage).toContain(`at most ${MAX_COMPACTION_INSTRUCTIONS_CHARS} characters`);
  });
});

describe("/btw (ATO-1152)", () => {
  it("hands the side question to the caller and sends nothing as a message", () => {
    const result = dispatchSlashCommand("/btw what file were we editing?");
    expect(result).toMatchObject({
      sideQuestionText: "what file were we editing?",
      forwardAsMessage: false,
    });
    expect(result.actions).toEqual([]);
  });

  it("keeps a multi-line question whole", () => {
    expect(dispatchSlashCommand("/btw first\nsecond").sideQuestionText).toBe("first\nsecond");
  });

  it("prints usage for a bare /btw instead of asking an empty question", () => {
    const result = dispatchSlashCommand("/btw   ");
    expect(result.sideQuestionText).toBeUndefined();
    expect(result.systemMessage).toContain("/btw <question>");
  });
});

describe("/edit (ATO-655)", () => {
  it("leaves bare /edit to the caller and keeps the buffer", () => {
    const result = dispatchSlashCommand("/edit");
    expect(result).toMatchObject({ externalEdit: {}, clearBuffer: false, forwardAsMessage: false });
    expect(result.actions).toEqual([]);
  });

  it("passes /edit <text> through as the starting text", () => {
    expect(dispatchSlashCommand("/edit draft a release note").externalEdit).toEqual({
      text: "draft a release note",
    });
  });
});

describe("/enhance", () => {
  it("keeps the draft in the composer and asks for one rewrite, never sending it", () => {
    const result = dispatchSlashCommand("/enhance fix the login bug");
    expect(result).toMatchObject({
      enhancePromptText: "fix the login bug",
      clearBuffer: false,
      forwardAsMessage: false,
    });
    expect(result.actions).toEqual([{ type: "input_changed", value: "fix the login bug" }]);
  });

  it("keeps a multi-line draft whole", () => {
    expect(dispatchSlashCommand("/enhance first line\nsecond line").enhancePromptText).toBe(
      "first line\nsecond line",
    );
  });

  it("leaves bare /enhance to the caller, which can see the composer, and never clears it", () => {
    const result = dispatchSlashCommand("/enhance");
    expect(result.enhancePromptText).toBeUndefined();
    expect(result.enhanceCurrentDraft).toBe(true);
    expect(result.clearBuffer).toBe(false);
  });

  it("/expand opens the last finished turn, /expand all opens everything (ATO-963)", () => {
    expect(dispatchSlashCommand("/expand").actions).toEqual([
      { type: "turn_expand_set", scope: "last", expanded: true },
    ]);
    expect(dispatchSlashCommand("/expand all").actions).toEqual([
      { type: "turn_expand_set", scope: "all", expanded: true },
      { type: "tool_expand_all_set", expanded: true },
    ]);
    const bad = dispatchSlashCommand("/expand everything");
    expect(bad.actions).toEqual([]);
    expect(bad.systemMessage).toMatch(/usage: \/expand \[all\]/);
  });

  it("/collapse folds every turn and closes every tool card", () => {
    expect(dispatchSlashCommand("/collapse").actions).toEqual([
      { type: "turn_expand_set", scope: "all", expanded: false },
      { type: "tool_expand_all_set", expanded: false },
    ]);
  });

  it("/steps toggles always-show-steps, on and off set it", () => {
    expect(dispatchSlashCommand("/steps").showStepsVerb).toBe("toggle");
    expect(dispatchSlashCommand("/steps on").showStepsVerb).toBe("on");
    expect(dispatchSlashCommand("/steps off").showStepsVerb).toBe("off");
    const bad = dispatchSlashCommand("/steps maybe");
    expect(bad.showStepsVerb).toBeUndefined();
    expect(bad.systemMessage).toMatch(/usage: \/steps/);
    expect(dispatchSlashCommand("/steps").forwardAsMessage).toBe(false);
  });

  it("/pet toggles the terminal pet, on and off set it (ATO-2513)", () => {
    expect(dispatchSlashCommand("/pet").petVerb).toBe("toggle");
    expect(dispatchSlashCommand("/pet on").petVerb).toBe("on");
    expect(dispatchSlashCommand("/pet OFF").petVerb).toBe("off");
    const bad = dispatchSlashCommand("/pet cat");
    expect(bad.petVerb).toBeUndefined();
    expect(bad.systemMessage).toContain("usage: /pet [on|off]");
  });

  it("/verbose toggles the step notes, on and off set them (ATO-34)", () => {
    expect(dispatchSlashCommand("/verbose").verboseStepsVerb).toBe("toggle");
    expect(dispatchSlashCommand("/verbose on").verboseStepsVerb).toBe("on");
    expect(dispatchSlashCommand("/verbose OFF").verboseStepsVerb).toBe("off");
    const bad = dispatchSlashCommand("/verbose loud");
    expect(bad.verboseStepsVerb).toBeUndefined();
    expect(bad.systemMessage).toMatch(/usage: \/verbose/);
    expect(dispatchSlashCommand("/verbose").forwardAsMessage).toBe(false);
  });

  it("/why asks the caller for an explanation of the last step (ATO-34)", () => {
    const result = dispatchSlashCommand("/why");
    expect(result.triggerWhySnapshot).toBe(true);
    expect(result.forwardAsMessage).toBe(false);
    expect(result.systemMessage).toBeUndefined();
  });

  it("/vim toggles the composer's vim keys, on and off set them (ATO-662)", () => {
    expect(dispatchSlashCommand("/vim").vimVerb).toBe("toggle");
    expect(dispatchSlashCommand("/vim on").vimVerb).toBe("on");
    expect(dispatchSlashCommand("/vim OFF").vimVerb).toBe("off");
    const bad = dispatchSlashCommand("/vim emacs");
    expect(bad.vimVerb).toBeUndefined();
    expect(bad.systemMessage).toMatch(/usage: \/vim/);
    expect(dispatchSlashCommand("/vim").forwardAsMessage).toBe(false);
  });
});

describe("/learn (ATO-67)", () => {
  it("hands the parsed command to the caller", () => {
    expect(dispatchSlashCommand("/learn").learnCommand).toEqual({ kind: "list" });
    expect(dispatchSlashCommand("/learn undo a1b2c3").learnCommand).toEqual({ kind: "undo", id: "a1b2c3" });
    expect(dispatchSlashCommand("/learn approve a1b2c3").learnCommand).toEqual({ kind: "approve", id: "a1b2c3" });
    expect(dispatchSlashCommand("/learn discard a1b2c3").learnCommand).toEqual({ kind: "discard", id: "a1b2c3" });
    expect(dispatchSlashCommand("/learn show a1b2c3").learnCommand).toEqual({ kind: "show", id: "a1b2c3", json: false });
    expect(dispatchSlashCommand("/learn nonsense").learnCommand?.kind).toBe("error");
  });
});
