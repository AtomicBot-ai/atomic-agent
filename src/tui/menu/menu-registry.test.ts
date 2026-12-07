import { describe, expect, it } from "vitest";

import { SLASH_COMMANDS } from "../commands/slash-commands.js";
import {
  MENU,
  MENU_GROUP_ORDER,
  menuChildren,
  menuNodeByChord,
  menuNodeById,
  menuRoots,
} from "./menu-registry.js";

/**
 * The slash palette exactly as it shipped in v0.2.2, before the registry
 * refactor. `SLASH_COMMANDS` is now derived from `MENU`; this snapshot is
 * what makes "no visible change" a claim the suite can check rather than
 * a promise in a PR description.
 *
 * Deliberate additions since v0.2.2 are appended here as they land, so the
 * guard keeps catching *accidental* drift: `/mouse` (the mouse layer) is
 * the only entry that was not in the v0.2.2 palette.
 */
const V0_2_2_SLASH_COMMANDS = [
  {
    name: "dump",
    description:
      "write debug zip (TUI snapshot + recent trace NDJSON) to ~/Documents/atomic-agent-debug",
  },
  {
    name: "help",
    description: "list available slash commands",
  },
  {
    name: "tools",
    description:
      "list built-in tools (fs, shell, browser, memory, vision): `/tools` | `/tools <query>`",
  },
  // ATO-41: find any config.json setting from the TUI.
  {
    name: "settings",
    description:
      "find a config setting with its default and description: `/settings` | `/settings <words>`",
  },
  {
    name: "theme",
    description:
      "switch the UI theme: `/theme <name>` | `/theme list` (classic-dark, classic-light, toxic-green, khorne-red, …)",
  },
  {
    name: "clear",
    description: "clear chat transcript (keeps session)",
  },
  {
    name: "abort",
    description: "abort the running turn",
  },
  {
    name: "mode",
    description:
      "open the coding-mode menu: default · plan · auto · bypass permissions · `/mode <name>` sets one directly",
  },
  {
    name: "quit",
    description: "exit atomic-agent",
    aliases: ["exit"],
  },
  {
    name: "debug",
    description: "toggle debug pane (feed / logs / world …)",
  },
  {
    name: "chat",
    description: "return to single-view chat mode",
    aliases: ["run"],
  },
  {
    name: "observe",
    description:
      "switch to the Observe section (feed / world / reasoning / logs / llm-logs)",
  },
  {
    name: "manage",
    description:
      "switch to the Manage section (tasks / skills / LLM / telegram)",
  },
  {
    name: "feed",
    description: "jump to the Observe → Feed tab",
  },
  {
    name: "logs",
    description: "jump to the Observe → Logs tab",
  },
  {
    name: "reasoning",
    description: "jump to the Observe → Reasoning tab",
  },
  {
    name: "world",
    description: "jump to the Observe → World tab",
  },
  // ATO-963: finished turns fold into one line; /expand opens the last one,
  // /steps keeps them all open.
  {
    name: "expand",
    description:
      "open the last finished turn's steps | `/expand all` opens every turn and tool card",
  },
  {
    name: "collapse",
    description: "fold every finished turn and tool card in the chat log",
  },
  {
    name: "steps",
    description:
      "always show steps: `/steps` toggles | `/steps on` keeps finished turns open | `/steps off` folds them",
  },
  // ATO-34: a plain note per step, and /why for the last one.
  {
    name: "verbose",
    description:
      "one plain note per step under its tool card: `/verbose` toggles | `/verbose on` | `/verbose off`",
  },
  // ATO-2513: the terminal pet in the top bar.
  {
    name: "pet",
    description:
      "a small face in the top bar that shows what the agent is doing: `/pet` toggles | `/pet on` | `/pet off`",
  },
  {
    name: "session",
    description: "show current session id",
  },
  {
    name: "sessions",
    description: "open session picker to switch threads · `/sessions --deleted` lists chats in Trash · `/sessions --restore <n>` brings one back",
  },
  {
    name: "new",
    description: "start a fresh session (keeps warm runtime)",
  },
  // ATO-586.
  {
    name: "incognito",
    description: "start an incognito chat: nothing saved to memory, deleted when you leave it",
  },
  {
    name: "skills",
    description:
      "jump to the Skills tab · subcommand: `/skills dump` to print catalog in chat",
  },
  {
    name: "skill",
    description:
      "skill subcommand: `/skill enable <name>` | `/skill disable <name>`",
  },
  // Added with self-learning (ATO-67).
  {
    name: "learn",
    description:
      "skills the agent learned by itself after long tasks: `/learn` lists them · `/learn undo <id>` takes one back · `/learn show <id>` reads a draft pending review · `/learn approve|discard <id>` for it",
  },
  {
    name: "memory",
    description:
      "open Memory tab (profile, notes, lessons, …) · subcommand: `/memory dump` for profile in chat",
  },
  {
    name: "llm",
    // Updated when the Fallback pane got its deep link, again for
    // `/llm check`, and again for `/llm restart`: every subcommand the
    // handler answers has to be reachable from here, or it exists only
    // for whoever types an invalid one and reads the usage line.
    description:
      "open LLM Local/Cloud/External/Fallback panel · `/llm provider <id>` switch text provider · `/llm model-mode [local|cloud|inherit] [provider-id] [model-id]` select context policy · `/llm check` test the active route's streaming tool contract · `/llm fallback` edit the fallover chain · `/llm fallback local-first on|off` start each turn on the local model · `/llm restart` bounce the local model server",
  },
  {
    name: "mcp",
    description:
      "open MCP tab (configured servers + discovered tools / resources / prompts) · subcommands: `/mcp add` opens JSON-paste modal, `/mcp remove <name>` opens delete-confirm",
  },
  {
    name: "integrations",
    description:
      "open Integrations tab \u2014 one place for third-party credentials (Composio API key, \u2026). Nothing is loaded until a key is set",
  },
  {
    name: "model",
    description:
      "open chat model picker · subcommands: pull <id> | use <id> | favorite [add|remove] | status | <base-url> · ctrl+p switches to the next favorite",
    aliases: ["models", "local"],
  },
  // ATO-2490: the model servers running here, and their actions.
  {
    name: "servers",
    description:
      "Ollama, LM Studio and the Llama app running here · start | load | unload | pull | rm | adopt <ollama|lmstudio> [model]",
  },
  // Added with the reasoning level (ATO-490).
  {
    name: "think",
    description:
      "how hard the model thinks on the next turns: `/think` shows the level · `/think auto|low|medium|high` sets it for this window",
  },
  {
    name: "tasks",
    description: "jump to the Tasks tab (Option 4 cron + ingress UI)",
  },
  {
    name: "task",
    description:
      "task subcommand: `/task new` | `/task cancel <id>` | `/task run <id>`",
  },
  {
    name: "telegram",
    description:
      "Telegram controls in the Integrations tab · subcommands: enable | disable | start | stop | restart | pair",
  },
  {
    name: "import",
    description:
      "open the Import tab (Hermes, OpenClaw, Claude Code, Codex, Pi, Oh-My-Pi or Jules)",
  },
  {
    name: "privacy",
    description:
      "open the Privacy tab (analytics opt-out + session grants) · subcommands: `/privacy analytics on|off`",
  },
  {
    name: "analytics",
    description: "toggle anonymous analytics: `/analytics on|off|status`",
  },
  // Added after v0.2.2: the mid-run message queue (#156) and steering (#159).
  {
    name: "queue",
    description:
      "parked messages: `/queue` list | `/queue <msg>` park one | `/queue next <n>` send it next | `/queue move <n> <place>` | `/queue clear` | `/queue mode` make Enter queue",
  },
  // ATO-2437: the agent's background jobs, and stopping them.
  {
    name: "ps",
    description:
      "background jobs the agent started in this chat: command, state, monitor | `/stop <id>` stops one",
  },
  {
    name: "stop",
    description: "stop the agent's background jobs in this chat: `/stop` all running | `/stop <id>` one",
  },
  {
    name: "steer",
    description:
      "steer the running turn: `/steer <msg>` one-shot | bare `/steer` makes Enter steer",
  },
  // ATO-965: a status snapshot of the running turn.
  {
    name: "status",
    description:
      "what the running turn is doing: plan, now, last result, blocked on an approval, time, steps",
  },
  {
    name: "why",
    description:
      "the agent's last step in plain words: what it called and with what, what came back, tokens, and its reasoning when the model gave one",
  },
  // ATO-1152: a side question that is not saved to the session.
  {
    name: "btw",
    description:
      "ask a quick side question: `/btw <question>` — the model sees this chat, runs no tools, and nothing is saved to the session",
  },
  // ATO-2432: several models answer, rank each other, a chairman writes the answer.
  {
    name: "council",
    description:
      "ask several models at once: `/council <question>`. They answer, rank each other with the names hidden, and a chairman writes the final answer; nothing is saved to the chat",
  },
  // ATO-2133: web research with checked quotes.
  {
    name: "research",
    description:
      "research a question: `/research <question>` runs research.deep on the web (`--docs` for your My files documents only, `--both` for both) and saves a report with checked quotes in the working folder",
  },
  {
    name: "window",
    description: "open a new terminal window running atomic-agent (ctrl+n)",
    aliases: ["newwindow"],
  },
  {
    name: "mouse",
    description:
      "mouse support on/off/status (off restores the terminal's drag-to-select)",
  },
  // ATO-662: vim keys in the composer.
  {
    name: "vim",
    description:
      "vim keys in the prompt (NORMAL / INSERT): `/vim` toggles | `/vim on` | `/vim off`",
  },
  {
    name: "context",
    description: "show where this session's context window went · `/context detail` also lists each MCP server's tools",
  },
  // ATO-569: the cost and limit breakdown behind the composer readout.
  {
    name: "usage",
    description: "show this session's cost and limits, and tokens per day over every chat",
    aliases: ["cost"],
  },
  // The rail's fold toggle: the mouse has the « control, this is the
  // keyboard's route to the same flip.
  {
    name: "sidebar",
    description: "hide or show the session rail (the rail's « does the same)",
  },
  {
    name: "swarm",
    description:
      "open the Swarm tab \u2014 every Telegram / Discord bot on this runtime; add more bots, each with its own token, owner and role",
  },
  {
    name: "report",
    description:
      "file a GitHub issue with your logs attached — you choose how much leaves this machine",
    aliases: ["bug"],
  },
  // ATO-1465: the community server, right after /report.
  {
    name: "discord",
    description:
      "open our Discord server in the browser (the link is printed too, for SSH sessions)",
  },
  {
    name: "runmode",
    description:
      "where the chat runs: `/runmode` opens the switch · `/runmode local|cloud|fusion` sets one · `/runmode status`",
    keywords: ["fusion", "local", "cloud"],
  },
  // The way back into first-run setup once it was skipped or finished.
  {
    name: "onboarding",
    description:
      "run first-time setup again from the start — keeps your providers, keys, sessions and memory",
    aliases: ["setup"],
  },
  {
    name: "compact",
    description: "summarize older context; add text to say what to keep; show displays the saved summary",
  },
  {
    name: "enhance",
    description: "rewrite a prompt into a clearer one in the composer; nothing is sent",
  },
  // ATO-1057; ATO-2467 restores files too.
  {
    name: "rewind",
    description:
      "take the chat back to an earlier message of yours; choose chat and files, chat only or files only",
  },
  // ATO-1054.
  {
    name: "export",
    description:
      "save this chat as a file: `/export` writes Markdown to the current folder · `/export md|docx|pdf|html [path]`",
  },
  // Added with the plugin loader (ATO-954).
  {
    name: "plugins",
    description:
      "open the Plugins tab: installed plugins, what each brings, on/off switches for a plugin and its parts, code permission and missing keys",
  },
  {
    name: "goal",
    description:
      "keep working until an acceptance list is green: `/goal <criteria; …>` | `/goal check add <cmd>` | `/goal tokens <n>|off` | `/goal status` | `/goal pause|resume|clear`",
  },
  // Added with personas (ATO-54).
  {
    name: "persona",
    description:
      "named instructions for the agent: `/persona` lists them · `/persona use <name|default>` · `/persona bind <name|default>` ties one to this folder; applies from the next session",
  },
  {
    name: "worker",
    description:
      "act on one running fusion worker: `/worker stop <id>` · `/worker steer <id> <note>` (it reads the note at its next step) · `/worker escalate <id>` (ask the escalation model for a hint; shows its cost)",
  },
  {
    name: "fusion",
    description:
      "a fusion run cut off by a restart: `/fusion` lists them · `/fusion resume [id]` continues from the unfinished wave · `/fusion discard [id]` drops it · to turn Fusion on, use `/runmode fusion`",
  },
  // ATO-448: a chat reply a restart cut off, continued only by the person.
  {
    name: "resume",
    description:
      "continue the last reply a restart cut off: starts a new turn from it, once (the model checks before repeating commands or writes)",
  },
  // Added with the external editor (ATO-655).
  {
    name: "edit",
    description:
      "open the prompt in your $VISUAL / $EDITOR; save and close to put it back in the composer, nothing is sent",
  },
  // The interview invite's permanent entry (ATO-1467).
  {
    name: "feedback",
    description:
      "15 min call with the team, $50 in OpenRouter credits after it: `/feedback` opens the form · `/feedback never` hides the invite",
  },
  {
    name: "uninstall",
    description:
      "remove atomic-agent and all of its data from this machine — permanent, no undo",
  },
];

describe("menu registry", () => {
  it("derives the slash palette from the registry — same commands, same order", () => {
    expect(SLASH_COMMANDS).toEqual(V0_2_2_SLASH_COMMANDS);
  });

  it("gives every node a unique id", () => {
    const ids = MENU.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("never lets two nodes claim the same ctrl+g chord", () => {
    const chords = MENU.flatMap((node) => (node.chord ? [node.chord] : []));
    expect(chords.length).toBeGreaterThan(0);
    expect(new Set(chords).size).toBe(chords.length);
  });

  it("never lets two nodes claim the same slash name or alias", () => {
    const names = MENU.flatMap((node) =>
      node.slash ? [node.slash.name, ...(node.slash.aliases ?? [])] : [],
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it("routes every `command` through a registered slash verb", () => {
    for (const node of MENU) {
      if (!node.command) continue;
      expect(node.command.startsWith("/")).toBe(true);
      const verb = node.command.slice(1).split(/\s+/)[0] ?? "";
      expect(
        SLASH_COMMANDS.some(
          (cmd) => cmd.name === verb || cmd.aliases?.includes(verb),
        ),
      ).toBe(true);
      // An activation channel, not a listing: a `command` node never
      // duplicates its verb in the palette.
      expect(node.slash).toBeUndefined();
    }
  });

  it("fans Local, Cloud and Fusion out under Where it runs with the digit chords", () => {
    const children = MENU.filter((node) => node.parent === "run.type");
    expect(
      children.map((node) => [node.label, node.chord, node.command]),
    ).toEqual([
      ["Local", "1", "/runmode local"],
      ["Cloud", "2", "/runmode cloud"],
      ["Fusion", "3", "/runmode fusion"],
    ]);
  });

  it("gives every slash command a distinct palette rank", () => {
    const ranks = MENU.flatMap((node) => (node.slash ? [node.slash.rank] : []));
    expect(new Set(ranks).size).toBe(ranks.length);
  });

  it("points every parent at a real submenu", () => {
    for (const node of MENU) {
      if (node.parent === undefined) continue;
      const parent = menuNodeById(node.parent);
      expect(parent, `${node.id} -> ${node.parent}`).not.toBeNull();
      expect(parent?.kind).toBe("submenu");
    }
  });

  it("keeps the tree exactly one level deep", () => {
    for (const node of MENU) {
      if (node.parent === undefined) continue;
      const parent = menuNodeById(node.parent);
      expect(parent?.parent).toBeUndefined();
    }
  });

  it("leaves no submenu empty", () => {
    for (const node of MENU) {
      if (node.kind !== "submenu") continue;
      expect(menuChildren(node.id).length, node.id).toBeGreaterThan(0);
    }
  });

  it("puts every node in a group the menu knows how to render", () => {
    for (const node of MENU) {
      expect(MENU_GROUP_ORDER).toContain(node.group);
    }
  });

  it("resolves places by chord", () => {
    expect(menuNodeByChord("t")?.id).toBe("go.manage.tasks");
    expect(menuNodeByChord("p")?.id).toBe("go.manage.privacy");
    expect(menuNodeByChord("§")).toBeNull();
  });

  it("lists Observe and Manage as the browsable destinations under Go", () => {
    const roots = menuRoots("go").map((node) => node.id);
    expect(roots).toContain("go.observe");
    expect(roots).toContain("go.manage");
    expect(roots).not.toContain("go.manage.tasks");
    expect(menuChildren("go.manage").map((n) => n.label)).toEqual([
      "Tasks",
      "Skills",
      "Plugins",
      "Memory",
      "MCP",
      "Integrations",
      "Swarm",
      "LLM",
      "Telegram",
      "Import",
      "Privacy",
    ]);
  });
});

describe("the debug toggle", () => {
  /**
   * Last under Go, below the three destinations. Run / Observe / Manage
   * each name a place; this one toggles between two states whose
   * identity depends on where you already are, so it belongs after them
   * rather than interleaved with them.
   */
  it("comes last in the Go group", () => {
    expect(menuRoots("go").map((n) => n.label)).toEqual([
      "Run",
      "Observe",
      "Manage",
      "Toggle debug pane",
    ]);
  });

  it("is a command as well as a row", () => {
    expect(menuNodeById("go.debug")?.kind).toBe("action");
    expect(SLASH_COMMANDS.map((c) => c.name)).toContain("debug");
  });
});
