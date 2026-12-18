import type { TuiSection } from "../section.js";
import type { TuiTab } from "../tui-state.js";

/**
 * Top-level grouping of the operator menu. `go` holds destinations and
 * deliberately mirrors the product's own Run / Observe / Manage split
 * rather than inventing a second taxonomy for the same rooms; the rest
 * are verbs grouped by *what they act on* — the thread, the model, the
 * turn in flight, the configuration — which is the only grouping that
 * stays true as entries are added.
 */
export type MenuGroup =
  "go" | "session" | "model" | "run" | "setup" | "help" | "danger";

/** Display order of the groups in the menu. */
export const MENU_GROUP_ORDER: readonly MenuGroup[] = [
  "go",
  "session",
  "model",
  "run",
  "setup",
  "help",
  // Always last, and alone. The group exists so the one entry that
  // destroys data cannot end up adjacent to a harmless one after some
  // later edit reorders Help — a separator the operator has to scroll
  // past is the cheapest warning in the whole ladder, and it is the
  // only one that costs nothing to read.
  "danger",
];

export const MENU_GROUP_LABELS: Record<MenuGroup, string> = {
  go: "Go",
  session: "Session",
  model: "Model",
  run: "Run",
  setup: "Setup",
  help: "Help",
  danger: "Danger zone",
};

/**
 * The slash command a node is also reachable as. A node that carries one
 * is *activated* by running that command, so the menu never grows a
 * second dispatch path alongside `slash-command-handler.ts`.
 */
export interface MenuSlash {
  readonly name: string;
  readonly description: string;
  readonly aliases?: readonly string[];
  /**
   * Extra words the palette search matches, ranked below every name and
   * alias match. Unlike aliases they never dispatch: `/fusion` is its own
   * command, yet typing it should still surface `/runmode` (ATO-2772).
   */
  readonly keywords?: readonly string[];
  /**
   * Position in the slash palette listing. Kept explicit because the
   * palette order is user-visible (empty query lists the registry in
   * order, and ties in a fuzzy search break by index) and is not the
   * same as the menu's own order.
   */
  readonly rank: number;
}

interface MenuNodeBase {
  /** Stable identifier, e.g. `go.manage.tasks`. Never shown to the operator. */
  readonly id: string;
  readonly label: string;
  readonly group: MenuGroup;
  /**
   * Single key pressed after the `ctrl+g` leader. Unique across the whole
   * registry — `menu-registry.test.ts` fails the build if two nodes claim
   * the same one.
   */
  readonly chord?: string;
  readonly slash?: MenuSlash;
  /** Parent submenu id, for nodes one level down. */
  readonly parent?: string;
  /**
   * Slash line run when this node is activated, for entries that take
   * an argument (`/runmode fusion`). Defaults to `/${slash.name}`. An
   * activation channel, not a listing: a node with `command` and no
   * `slash` never appears in the palette, so the palette stays one
   * entry per verb while a submenu can still fan a verb's arguments out
   * as rows with chords.
   */
  readonly command?: string;
}

/** A destination: a section, or a tab inside one. */
export interface MenuPlaceNode extends MenuNodeBase {
  readonly kind: "place";
  readonly section: TuiSection;
  readonly tab?: TuiTab;
}

/** A one-level-deep grouping of places. The tree never goes deeper. */
export interface MenuSubmenuNode extends MenuNodeBase {
  readonly kind: "submenu";
}

/** A verb. Activating it runs `slash.name` through the existing handler. */
export interface MenuActionNode extends MenuNodeBase {
  readonly kind: "action";
}

export type MenuNode = MenuPlaceNode | MenuSubmenuNode | MenuActionNode;

/**
 * The single source of truth for the operator menu, the slash palette and
 * the `ctrl+g` chord table. Everything that used to be a hand-kept
 * parallel list is now a projection of this array — see
 * `toSlashCommands()` below and `slash-commands.ts`.
 */
export const MENU: readonly MenuNode[] = [
  {
    kind: "place",
    id: "go.run",
    label: "Run",
    group: "go",
    chord: "r",
    slash: {
      name: "chat",
      description: "return to single-view chat mode",
      aliases: ["run"],
      rank: 9,
    },
    section: "run",
  },
  {
    kind: "submenu",
    id: "go.observe",
    label: "Observe",
    group: "go",
    slash: {
      name: "observe",
      description:
        "switch to the Observe section (feed / world / reasoning / logs / llm-logs)",
      rank: 10,
    },
  },
  {
    kind: "place",
    id: "go.observe.feed",
    label: "Feed",
    group: "go",
    chord: "f",
    slash: {
      name: "feed",
      description: "jump to the Observe → Feed tab",
      rank: 12,
    },
    section: "observe",
    tab: "feed",
    parent: "go.observe",
  },
  {
    kind: "place",
    id: "go.observe.world",
    label: "World",
    group: "go",
    chord: "w",
    slash: {
      name: "world",
      description: "jump to the Observe → World tab",
      rank: 15,
    },
    section: "observe",
    tab: "world",
    parent: "go.observe",
  },
  {
    kind: "place",
    id: "go.observe.reasoning",
    label: "Reasoning",
    group: "go",
    chord: "e",
    slash: {
      name: "reasoning",
      description: "jump to the Observe → Reasoning tab",
      rank: 14,
    },
    section: "observe",
    tab: "reasoning",
    parent: "go.observe",
  },
  {
    kind: "place",
    id: "go.observe.logs",
    label: "Logs",
    group: "go",
    chord: "o",
    slash: {
      name: "logs",
      description: "jump to the Observe → Logs tab",
      rank: 13,
    },
    section: "observe",
    tab: "logs",
    parent: "go.observe",
  },
  {
    kind: "place",
    id: "go.observe.llm-logs",
    label: "LLM logs",
    group: "go",
    chord: "L",
    section: "observe",
    tab: "llm-logs",
    parent: "go.observe",
  },
  {
    kind: "submenu",
    id: "go.manage",
    label: "Manage",
    group: "go",
    slash: {
      name: "manage",
      description:
        "switch to the Manage section (tasks / skills / LLM / telegram)",
      rank: 11,
    },
  },
  {
    kind: "place",
    id: "go.manage.tasks",
    label: "Tasks",
    group: "go",
    chord: "t",
    slash: {
      name: "tasks",
      description: "jump to the Tasks tab (Option 4 cron + ingress UI)",
      rank: 28,
    },
    section: "manage",
    tab: "tasks",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.skills",
    label: "Skills",
    group: "go",
    chord: "s",
    slash: {
      name: "skills",
      description:
        "jump to the Skills tab · subcommand: `/skills dump` to print catalog in chat",
      rank: 21,
    },
    section: "manage",
    tab: "skills",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.plugins",
    label: "Plugins",
    group: "go",
    // `p` is Privacy; `x` (extensions) is free.
    chord: "x",
    slash: {
      name: "plugins",
      description:
        "open the Plugins tab: installed plugins, what each brings, on/off switches for a plugin and its parts, code permission and missing keys",
      rank: 46,
    },
    section: "manage",
    tab: "plugins",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.memory",
    label: "Memory",
    group: "go",
    chord: "m",
    slash: {
      name: "memory",
      description:
        "open Memory tab (profile, notes, lessons, …) · subcommand: `/memory dump` for profile in chat",
      rank: 23,
    },
    section: "manage",
    tab: "memory",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.mcp",
    label: "MCP",
    group: "go",
    chord: "c",
    slash: {
      name: "mcp",
      description:
        "open MCP tab (configured servers + discovered tools / resources / prompts) · subcommands: `/mcp add` opens JSON-paste modal, `/mcp remove <name>` opens delete-confirm",
      rank: 25,
    },
    section: "manage",
    tab: "mcp",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.integrations",
    label: "Integrations",
    group: "go",
    // `i` belongs to Import; `y` is the free letter closest to a
    // mnemonic for "integrations" that no other node claims.
    chord: "y",
    slash: {
      name: "integrations",
      description:
        "open Integrations tab — one place for third-party credentials (Composio API key, …). Nothing is loaded until a key is set",
      rank: 26,
    },
    section: "manage",
    tab: "integrations",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.swarm",
    label: "Swarm",
    group: "go",
    // `s` is Skills; `b` — bots — is free.
    chord: "b",
    slash: {
      name: "swarm",
      description:
        "open the Swarm tab — every Telegram / Discord bot on this runtime; add more bots, each with its own token, owner and role",
      rank: 40,
    },
    section: "manage",
    tab: "swarm",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.llm",
    label: "LLM",
    group: "go",
    chord: "l",
    slash: {
      name: "llm",
      description:
        "open LLM Local/Cloud/External/Fallback panel · `/llm provider <id>` switch text provider · `/llm model-mode [local|cloud|inherit] [provider-id] [model-id]` select context policy · `/llm check` test the active route's streaming tool contract · `/llm fallback` edit the fallover chain · `/llm fallback local-first on|off` start each turn on the local model · `/llm restart` bounce the local model server",
      rank: 24,
    },
    section: "manage",
    tab: "llm",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.telegram",
    label: "Telegram",
    group: "go",
    chord: "g",
    slash: {
      name: "telegram",
      description:
        "Telegram controls in the Integrations tab · subcommands: enable | disable | start | stop | restart | pair",
      rank: 30,
    },
    section: "manage",
    tab: "integrations",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.import",
    label: "Import",
    group: "go",
    chord: "i",
    slash: {
      name: "import",
      description:
        "open the Import tab (Hermes, OpenClaw, Claude Code, Codex, Pi, Oh-My-Pi or Jules)",
      rank: 31,
    },
    section: "manage",
    tab: "import",
    parent: "go.manage",
  },
  {
    kind: "place",
    id: "go.manage.privacy",
    label: "Privacy",
    group: "go",
    chord: "p",
    slash: {
      name: "privacy",
      description:
        "open the Privacy tab (analytics opt-out + session grants) · subcommands: `/privacy analytics on|off`",
      rank: 32,
    },
    section: "manage",
    tab: "privacy",
    parent: "go.manage",
  },
  {
    kind: "action",
    id: "go.debug",
    label: "Toggle debug pane",
    group: "go",
    // Last under Go, and deliberately below the three destinations.
    // Run / Observe / Manage each name a place; this one toggles
    // between two states whose identity depends on where you already
    // are, so it reads as a verb appended to the list rather than as a
    // fourth place to go.
    slash: {
      name: "debug",
      description: "toggle debug pane (feed / logs / world …)",
      rank: 8,
    },
  },
  {
    kind: "action",
    id: "session.new",
    label: "New session",
    group: "session",
    chord: "n",
    slash: {
      name: "new",
      description: "start a fresh session (keeps warm runtime)",
      rank: 20,
    },
  },
  {
    // ATO-586: nothing from it is saved to memory; deleted on leave.
    kind: "action",
    id: "session.incognito",
    label: "New incognito chat",
    group: "session",
    slash: {
      name: "incognito",
      description: "start an incognito chat: nothing saved to memory, deleted when you leave it",
      rank: 20.5,
    },
  },
  {
    kind: "action",
    id: "session.switch",
    label: "Switch session…",
    group: "session",
    chord: "u",
    slash: {
      name: "sessions",
      description: "open session picker to switch threads · `/sessions --deleted` lists chats in Trash · `/sessions --restore <n>` brings one back",
      rank: 19,
    },
  },
  {
    kind: "action",
    id: "session.clear",
    label: "Clear transcript",
    group: "session",
    slash: {
      name: "clear",
      description: "clear chat transcript (keeps session)",
      rank: 4,
    },
  },
  {
    kind: "action", id: "session.compact", label: "Compact context", group: "session",
    slash: { name: "compact", description: "summarize older context; add text to say what to keep; show displays the saved summary", rank: 44 },
  },
  {
    kind: "action", id: "session.rewind", label: "Rewind to a message…", group: "session",
    slash: { name: "rewind", description: "take the chat back to an earlier message of yours; choose chat and files, chat only or files only", rank: 45.5 },
  },
  {
    // ATO-1054: like Claude Code's `/export <file>`; after /rewind, before /plugins.
    kind: "action", id: "session.export", label: "Export chat", group: "session",
    slash: {
      name: "export",
      description: "save this chat as a file: `/export` writes Markdown to the current folder · `/export md|docx|pdf|html [path]`",
      rank: 45.75,
    },
  },
  {
    kind: "action", id: "session.enhance", label: "Enhance prompt", group: "session",
    slash: { name: "enhance", description: "rewrite a prompt into a clearer one in the composer; nothing is sent", rank: 45 },
  },
  {
    kind: "action", id: "session.edit", label: "Edit prompt in $EDITOR", group: "session",
    // Upper case like `L` / `M` / `R`: every free lower-case key is worth
    // more to a daily verb, and `e` already opens Reasoning.
    chord: "E",
    slash: {
      name: "edit",
      description: "open the prompt in your $VISUAL / $EDITOR; save and close to put it back in the composer, nothing is sent",
      // After /fusion and before /uninstall, which stays last.
      rank: 47.5,
    },
  },
  {
    kind: "action", id: "session.goal", label: "Goal mode…", group: "session",
    slash: {
      name: "goal",
      description:
        "keep working until an acceptance list is green: `/goal <criteria; …>` | `/goal check add <cmd>` | `/goal tokens <n>|off` | `/goal status` | `/goal pause|resume|clear`",
      // After /plugins and before /worker, the order the registry gives them.
      rank: 46.25,
    },
  },
  {
    kind: "action", id: "session.persona", label: "Personas…", group: "session",
    slash: {
      name: "persona",
      description:
        "named instructions for the agent: `/persona` lists them · `/persona use <name|default>` · `/persona bind <name|default>` ties one to this folder; applies from the next session",
      // ATO-54: right after /goal, before /worker.
      rank: 46.3,
    },
  },
  {
    kind: "action",
    id: "session.context",
    label: "Context window",
    group: "session",
    slash: {
      name: "context",
      description:
        "show where this session's context window went · `/context detail` also lists each MCP server's tools",
      rank: 38,
    },
  },
  {
    kind: "action",
    id: "session.usage",
    label: "Cost and limits",
    group: "session",
    slash: {
      name: "usage",
      description: "show this session's cost and limits, and tokens per day over every chat",
      aliases: ["cost"],
      rank: 38.5,
    },
  },
  {
    kind: "action",
    id: "session.id",
    label: "Show session id",
    group: "session",
    slash: {
      name: "session",
      description: "show current session id",
      rank: 18,
    },
  },
  {
    kind: "action",
    id: "model.chat",
    label: "Switch chat model…",
    group: "model",
    chord: "k",
    slash: {
      name: "model",
      description:
        "open chat model picker · subcommands: pull <id> | use <id> | favorite [add|remove] | status | <base-url> · ctrl+p switches to the next favorite",
      aliases: ["models", "local"],
      rank: 27,
    },
  },
  // ATO-2490: Ollama / LM Studio / the Llama app running here, and their actions.
  {
    kind: "action",
    id: "model.servers",
    label: "Model servers running here",
    group: "model",
    slash: {
      name: "servers",
      description:
        "Ollama, LM Studio and the Llama app running here · start | load | unload | pull | rm | adopt <ollama|lmstudio> [model]",
      rank: 27.2,
    },
  },
  {
    kind: "action", id: "model.think", label: "Reasoning depth…", group: "model",
    slash: {
      name: "think",
      description:
        "how hard the model thinks on the next turns: `/think` shows the level · `/think auto|low|medium|high` sets it for this window",
      // ATO-490: right after /model.
      rank: 27.5,
    },
  },
  {
    kind: "submenu",
    id: "run.type",
    label: "Where it runs…",
    group: "run",
    slash: {
      name: "runmode",
      description:
        "where the chat runs: `/runmode` opens the switch · `/runmode local|cloud|fusion` sets one · `/runmode status`",
      // `fusion` and `mode` are other commands' names, so these only
      // help the search find the switch (ATO-1640, ATO-2772).
      keywords: ["fusion", "local", "cloud"],
      // 40 is /swarm and 41 is /report on this branch.
      rank: 42,
    },
  },
  {
    kind: "action",
    id: "run.type.local",
    label: "Local",
    group: "run",
    parent: "run.type",
    chord: "1",
    command: "/runmode local",
  },
  {
    kind: "action",
    id: "run.type.cloud",
    label: "Cloud",
    group: "run",
    parent: "run.type",
    chord: "2",
    command: "/runmode cloud",
  },
  {
    kind: "action",
    id: "run.type.fusion",
    label: "Fusion",
    group: "run",
    parent: "run.type",
    chord: "3",
    command: "/runmode fusion",
  },
  {
    kind: "action",
    id: "run.mode",
    label: "Coding mode…",
    group: "run",
    // `M`, not `m`: lowercase already belongs to Memory. Uppercase
    // chords are an established shape here (`L` for local models), and
    // shift+tab — the key this control would want on muscle memory
    // alone — is the global nav-back key and is not available.
    chord: "M",
    slash: {
      name: "mode",
      description:
        "open the coding-mode menu: default · plan · auto · bypass permissions · `/mode <name>` sets one directly",
      rank: 6,
    },
  },
  {
    kind: "action",
    id: "run.abort",
    label: "Abort turn",
    group: "run",
    chord: "a",
    slash: {
      name: "abort",
      description: "abort the running turn",
      rank: 5,
    },
  },
  {
    kind: "action",
    id: "run.status",
    label: "Status of the running turn",
    group: "run",
    slash: {
      name: "status",
      description:
        "what the running turn is doing: plan, now, last result, blocked on an approval, time, steps",
      // Next to /steer and /queue, its run-time siblings; a fraction so
      // it never collides with the integer ranks other commands append.
      rank: 35.5,
    },
  },
  {
    kind: "action",
    id: "run.btw",
    label: "Side question (not saved)",
    group: "run",
    slash: {
      name: "btw",
      description:
        "ask a quick side question: `/btw <question>` — the model sees this chat, runs no tools, and nothing is saved to the session",
      // Beside /steer, /queue and /status, the other run-time asides.
      rank: 35.75,
    },
  },
  {
    kind: "action",
    id: "run.council",
    label: "Model council",
    group: "run",
    slash: {
      name: "council",
      description:
        "ask several models at once: `/council <question>`. They answer, rank each other with the names hidden, and a chairman writes the final answer; nothing is saved to the chat",
      // Between /btw (35.75) and /research (35.8), the other asides.
      rank: 35.77,
    },
  },
  {
    kind: "action",
    id: "run.research",
    label: "Deep research",
    group: "run",
    slash: {
      name: "research",
      description:
        "research a question: `/research <question>` runs research.deep on the web (`--docs` for your My files documents only, `--both` for both) and saves a report with checked quotes in the working folder",
      // Right after /btw (35.75), before /window (36).
      rank: 35.8,
    },
  },
  {
    kind: "action",
    id: "run.why",
    label: "Why: explain the last step",
    group: "run",
    slash: {
      name: "why",
      description:
        "the agent's last step in plain words: what it called and with what, what came back, tokens, and its reasoning when the model gave one",
      // Right after /status (35.5), its sibling.
      rank: 35.6,
    },
  },
  {
    kind: "action",
    id: "run.queue",
    label: "Queued messages",
    group: "run",
    slash: {
      name: "queue",
      description:
        "parked messages: `/queue` list | `/queue <msg>` park one | `/queue next <n>` send it next | `/queue move <n> <place>` | `/queue clear` | `/queue mode` make Enter queue",
      rank: 34,
    },
  },
  // ATO-2437: the agent's background jobs in this chat, and stopping them.
  {
    kind: "action",
    id: "run.ps",
    label: "Background jobs",
    group: "run",
    slash: {
      name: "ps",
      description:
        "background jobs the agent started in this chat: command, state, monitor | `/stop <id>` stops one",
      // Right after /queue (34), before /steer (35).
      rank: 34.2,
    },
  },
  {
    kind: "action",
    id: "run.stop",
    label: "Stop background jobs",
    group: "run",
    slash: {
      name: "stop",
      description: "stop the agent's background jobs in this chat: `/stop` all running | `/stop <id>` one",
      rank: 34.4,
    },
  },
  {
    kind: "action",
    id: "session.window",
    label: "New terminal window",
    group: "session",
    slash: {
      name: "window",
      description: "open a new terminal window running atomic-agent (ctrl+n)",
      aliases: ["newwindow"],
      rank: 36,
    },
  },
  {
    kind: "action",
    id: "run.steer",
    label: "Steer the running turn",
    group: "run",
    slash: {
      name: "steer",
      description:
        "steer the running turn: `/steer <msg>` one-shot | bare `/steer` makes Enter steer",
      rank: 35,
    },
  },
  {
    kind: "action",
    id: "run.worker",
    label: "Stop, steer or escalate a fusion worker",
    group: "run",
    slash: {
      name: "worker",
      description:
        "act on one running fusion worker: `/worker stop <id>` · `/worker steer <id> <note>` (it reads the note at its next step) · `/worker escalate <id>` (ask the escalation model for a hint; shows its cost)",
      rank: 46.5,
    },
  },
  {
    kind: "action",
    id: "run.fusion-resume",
    label: "Resume or discard an unfinished fusion run",
    group: "run",
    slash: {
      name: "fusion",
      description:
        "a fusion run cut off by a restart: `/fusion` lists them · `/fusion resume [id]` continues from the unfinished wave · `/fusion discard [id]` drops it · to turn Fusion on, use `/runmode fusion`",
      rank: 47,
    },
  },
  {
    kind: "action",
    id: "run.resume",
    label: "Continue a reply a restart cut off",
    group: "run",
    slash: {
      name: "resume",
      description:
        "continue the last reply a restart cut off: starts a new turn from it, once (the model checks before repeating commands or writes)",
      // Beside /fusion, the other restart verb (ATO-448).
      rank: 47.25,
    },
  },
  {
    kind: "action",
    id: "run.expand",
    label: "Show the last turn's steps",
    group: "run",
    slash: {
      name: "expand",
      description:
        "open the last finished turn's steps | `/expand all` opens every turn and tool card",
      rank: 16,
    },
  },
  {
    kind: "action",
    id: "run.collapse",
    label: "Fold all turns and tool cards",
    group: "run",
    slash: {
      name: "collapse",
      description: "fold every finished turn and tool card in the chat log",
      rank: 17,
    },
  },
  {
    kind: "action",
    id: "run.steps",
    label: "Always show steps on/off",
    group: "run",
    slash: {
      name: "steps",
      description:
        "always show steps: `/steps` toggles | `/steps on` keeps finished turns open | `/steps off` folds them",
      // Between /collapse (17) and the next integer rank: the palette keeps
      // the three fold commands together.
      rank: 17.5,
    },
  },
  {
    kind: "action",
    id: "run.verbose",
    label: "Verbose steps on/off",
    group: "run",
    slash: {
      name: "verbose",
      description:
        "one plain note per step under its tool card: `/verbose` toggles | `/verbose on` | `/verbose off`",
      // Beside /steps (17.5): both change how much of a turn the chat shows.
      rank: 17.75,
    },
  },
  {
    kind: "action",
    id: "run.pet",
    label: "Terminal pet on/off",
    group: "run",
    slash: {
      name: "pet",
      description:
        "a small face in the top bar that shows what the agent is doing: `/pet` toggles | `/pet on` | `/pet off`",
      // After /verbose (17.75): another display switch.
      rank: 17.8,
    },
  },
  {
    kind: "action",
    id: "setup.theme",
    label: "Theme…",
    group: "setup",
    chord: "h",
    slash: {
      name: "theme",
      description:
        "switch the UI theme: `/theme <name>` | `/theme list` (classic-dark, classic-light, toxic-green, khorne-red, …)",
      rank: 3,
    },
  },
  {
    kind: "action",
    id: "setup.onboarding",
    label: "Run first-time setup again…",
    group: "setup",
    // No chord: every free key is worth more to a verb used daily, and
    // this one is used once in a while — the palette finds it by name.
    slash: {
      name: "onboarding",
      description:
        "run first-time setup again from the start — keeps your providers, keys, sessions and memory",
      aliases: ["setup"],
      rank: 43,
    },
  },
  {
    kind: "action",
    id: "setup.mouse",
    label: "Mouse…",
    group: "setup",
    slash: {
      name: "mouse",
      description:
        "mouse support on/off/status (off restores the terminal's drag-to-select)",
      rank: 37,
    },
  },
  {
    kind: "action",
    id: "setup.vim",
    label: "Vim keys in the prompt on/off",
    group: "setup",
    slash: {
      name: "vim",
      description:
        "vim keys in the prompt (NORMAL / INSERT): `/vim` toggles | `/vim on` | `/vim off`",
      // Right after /mouse: both are how-the-input-behaves switches.
      rank: 37.5,
    },
  },
  {
    kind: "action",
    id: "setup.sidebar",
    label: "Hide or show the sidebar",
    group: "setup",
    slash: {
      name: "sidebar",
      description: "hide or show the session rail (the rail's « does the same)",
      rank: 39,
    },
  },
  {
    kind: "action",
    id: "setup.analytics",
    label: "Analytics",
    group: "setup",
    slash: {
      name: "analytics",
      description: "toggle anonymous analytics: `/analytics on|off|status`",
      rank: 33,
    },
  },
  {
    kind: "action",
    id: "setup.skill",
    label: "Enable or disable a skill…",
    group: "setup",
    slash: {
      name: "skill",
      description:
        "skill subcommand: `/skill enable <name>` | `/skill disable <name>`",
      rank: 22,
    },
  },
  {
    kind: "action",
    id: "setup.learn",
    label: "Learned skills…",
    group: "setup",
    slash: {
      name: "learn",
      description:
        "skills the agent learned by itself after long tasks: `/learn` lists them · `/learn undo <id>` takes one back · `/learn show <id>` reads a draft pending review · `/learn approve|discard <id>` for it",
      // ATO-67: right after /skill.
      rank: 22.5,
    },
  },
  {
    kind: "action",
    id: "setup.task",
    label: "Create, cancel or run a task…",
    group: "setup",
    slash: {
      name: "task",
      description:
        "task subcommand: `/task new` | `/task cancel <id>` | `/task run <id>`",
      rank: 29,
    },
  },
  {
    kind: "action",
    id: "help.commands",
    label: "Commands",
    group: "help",
    slash: {
      name: "help",
      description: "list available slash commands",
      rank: 1,
    },
  },
  {
    kind: "action",
    id: "help.tools",
    label: "List built-in tools",
    group: "help",
    slash: {
      name: "tools",
      description:
        "list built-in tools (fs, shell, browser, memory, vision): `/tools` | `/tools <query>`",
      rank: 2,
    },
  },
  {
    kind: "action",
    id: "help.settings",
    label: "Find a setting",
    group: "help",
    slash: {
      name: "settings",
      description:
        "find a config setting with its default and description: `/settings` | `/settings <words>`",
      rank: 2.5,
    },
  },
  {
    kind: "action",
    id: "help.dump",
    label: "Write debug bundle",
    group: "help",
    chord: "d",
    slash: {
      name: "dump",
      description:
        "write debug zip (TUI snapshot + recent trace NDJSON) to ~/Documents/atomic-agent-debug",
      rank: 0,
    },
  },
  {
    kind: "action",
    id: "help.report",
    label: "Report an issue on GitHub…",
    group: "help",
    // `r` is Run and `b` is Swarm (bots); `R` — Report — follows the
    // uppercase precedent of `L` (LLM logs) and `M`.
    chord: "R",
    slash: {
      name: "report",
      description:
        "file a GitHub issue with your logs attached — you choose how much leaves this machine",
      // `/bug` is what Claude Code and Zed users type (ATO-1466).
      aliases: ["bug"],
      rank: 41,
    },
  },
  {
    kind: "action",
    id: "help.discord",
    label: "Join Discord",
    group: "help",
    // ATO-1465: our server was nearly impossible to find from the app.
    slash: {
      name: "discord",
      description:
        "open our Discord server in the browser (the link is printed too, for SSH sessions)",
      rank: 41.5,
    },
  },
  {
    kind: "action",
    id: "help.feedback",
    label: "Talk to the team ($50 credits)…",
    group: "help",
    // No chord: a rare verb, and the chord table is crowded.
    slash: {
      name: "feedback",
      description:
        "15 min call with the team, $50 in OpenRouter credits after it: `/feedback` opens the form · `/feedback never` hides the invite",
      rank: 48,
    },
  },
  {
    kind: "action",
    id: "help.quit",
    label: "Quit",
    group: "help",
    chord: "q",
    slash: {
      name: "quit",
      description: "exit atomic-agent",
      aliases: ["exit"],
      rank: 7,
    },
  },
  {
    kind: "action",
    id: "danger.uninstall",
    label: "Uninstall atomic-agent…",
    group: "danger",
    // No chord. Every other verb here is one leader-plus-key away, and
    // that is exactly the property this one must not have: a chord is
    // reachable by a slip of two fingers, and the ellipsis says the
    // rest of the decision is still ahead of you.
    slash: {
      name: "uninstall",
      description:
        "remove atomic-agent and all of its data from this machine — permanent, no undo",
      // Last in the palette too: an empty `/` lists the registry in
      // rank order, and this is the entry that belongs at the bottom
      // of that list rather than fuzzy-matching next to `/update`.
      rank: 100,
    },
  },
];

/** Every node that is also a slash command, in palette order. */
export function toSlashCommands(): readonly MenuSlash[] {
  return MENU.flatMap((node) => (node.slash ? [node.slash] : [])).sort(
    (a, b) => a.rank - b.rank,
  );
}

/** Children of a submenu, in registry order. */
export function menuChildren(parentId: string): readonly MenuNode[] {
  return MENU.filter((node) => node.parent === parentId);
}

/** Top-level nodes of a group — submenu children are excluded. */
export function menuRoots(group: MenuGroup): readonly MenuNode[] {
  return MENU.filter(
    (node) => node.group === group && node.parent === undefined,
  );
}

/** Resolve a node by id. */
export function menuNodeById(id: string): MenuNode | null {
  return MENU.find((node) => node.id === id) ?? null;
}

/** Resolve the node bound to a `ctrl+g` chord key. */
export function menuNodeByChord(key: string): MenuNode | null {
  return MENU.find((node) => node.chord === key) ?? null;
}

/** The destination that owns a debug tab, for breadcrumbs and status text. */
export function menuPlaceByTab(tab: TuiTab): MenuPlaceNode | null {
  for (const node of MENU) {
    if (node.kind === "place" && node.tab === tab) return node;
  }
  return null;
}
