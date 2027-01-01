#!/usr/bin/env node
// Must stay first: it defaults NODE_ENV to production before `ink`
// pulls in react-reconciler, which picks its build at require time.
// See src/cli/node-env-bootstrap.ts.
import "./node-env-bootstrap.js";
import { isSea } from "node:sea";
import { argv } from "node:process";
import { exitAfterFlush } from "./exit-after-flush.js";
import { ensureUtf8Console } from "./windows-console-utf8.js";
import { runAgentCommand } from "./run-agent.js";
import { debugReplCommand } from "./debug-repl.js";
import { skillCommand } from "./skill.js";
import { pluginCommand } from "./plugin-command.js";
import { configCommand } from "./config-command.js";
import { serveCommand } from "./serve-command.js";
import { httpCommand } from "./http-command.js";
import { pairCommand } from "./pair-command.js";
import { mcpServerCommand } from "./mcp-server-command.js";
import { acpCommand } from "./acp-command.js";
import { traceCommand } from "./trace-command.js";
import { exportCommand } from "./export-command.js";
import { taskCommand } from "./task-command.js";
import { ideasCommand } from "./ideas-command.js";
import { overnightCommand } from "./overnight-command.js";
import { memoryCommand } from "./memory-command.js";
import { modelsCommand } from "./models-command.js";
import { localServersCommand } from "./local-servers-command.js";
import { importCommand } from "./import-command.js";
import { handoffCommand } from "./handoff-command.js";
import { launchCommand } from "./launch-command.js";
import { shareCommand } from "./share-command.js";
import { recipeCommand } from "./recipe-command.js";
import { logbookCommand } from "./logbook-command.js";
import { uninstallCommand } from "./uninstall-command.js";
import { updateCommand } from "./update-command.js";
import { doctorCommand } from "./doctor-command.js";
import { dataCommand } from "./data-command.js";
import { setupCommand } from "./setup-command.js";
import { idCommand } from "./id-command.js";
import { usageCommand } from "./usage-command.js";
import { policyCommand } from "./policy-command.js";
import { pushCommand } from "./push-command.js";
import { providersCommand } from "./providers-command.js";
import { loginCommand, logoutCommand } from "./login-command.js";
import { composioCommand } from "./composio-command.js";
import { connectCommand } from "./connect-command.js";
import { whisperCommand } from "./whisper-command.js";
import { diarizeCommand } from "./diarize-command.js";
import { isBareTuiLaunchFlag, openUrlInBrowser, tuiCommand } from "../tui/index.js";
import { installTransportDeadlines } from "../llm/transport-deadlines.js";
import { applyOfflineModeFromConfigFile } from "./offline-from-config.js";
import { getAppVersion } from "../version.js";
import { USER_CONFIG_DEFAULTS } from "../config/index.js";

interface CommandDescriptor {
  name: string;
  summary: string;
  /**
   * Resolves to the process exit code:
   *
   *   0  success
   *   1  operational failure — the command was invoked correctly and the
   *      work did not succeed. A lookup miss ("no such skill") is a
   *      failure, not a usage error.
   *   2  usage error — unknown command or subcommand, missing required
   *      argument, argument of the wrong kind. Nothing was attempted.
   *
   * `run`, `skill`, `memory` and the dispatcher below implement this
   * split. The rest of the table does not, and a caller must not read
   * their codes through it:
   *
   *   - `config`, `serve`, `trace`, `task`, `models`, `import` predate
   *     the split and return `1` for usage errors too, so their `1` does
   *     not mean "the work failed".
   *   - `trace replay` returns `2` for "stable-prefix drift detected", a
   *     diff-style result code rather than a usage error.
   *   - `tui` reports `0` or `1` from its own session, and when it
   *     relaunches itself it passes the child process's status straight
   *     through, so any code is possible (130 on SIGINT, say).
   *   - `repl` is a scaffold and always returns `0`.
   *
   * Widening the split to those commands is a separate change.
   */
  run: (args: string[]) => Promise<number>;
  /**
   * Omit the command from `--help` while keeping it dispatchable when
   * typed. Used for scaffolds that are not ready to be advertised.
   */
  hidden?: boolean;
}

const COMMANDS: CommandDescriptor[] = [
  {
    name: "run",
    summary: "Run a full agent loop against a goal in a working directory",
    run: runAgentCommand,
  },
  {
    name: "skill",
    summary: "Manage installed skills (install|uninstall|list|show)",
    run: skillCommand,
  },
  {
    name: "plugin",
    summary: "Manage plugins: Claude-format packages of skills, commands, MCP servers (list|show|install|update|enable|disable|remove|marketplace)",
    run: pluginCommand,
  },
  {
    name: "config",
    summary: "View or replace the user config file (get|set '<json>')",
    run: configCommand,
  },
  {
    name: "repl",
    summary: "Interactive debug REPL: step the agent manually",
    run: debugReplCommand,
    // Still a stub (help/quit only) — dispatchable if typed, but not
    // advertised until the real implementation lands.
    hidden: true,
  },
  {
    name: "tui",
    summary: "Run a full agent loop under an interactive terminal UI (ink)",
    run: tuiCommand,
  },
  {
    name: "serve",
    summary: "Serve the HTTP API and run the enabled Telegram/Discord channels",
    run: serveCommand,
  },
  {
    name: "http",
    summary: "Named API tokens for serve, each with a role: admin, member, viewer (tokens list|add|remove)",
    run: httpCommand,
  },
  {
    name: "pair",
    summary: "Connect a phone to the panel by a QR code, no API key typed (--remote, --list, --revoke)",
    run: (args) => pairCommand(args),
  },
  {
    name: "mcp-server",
    summary: "Serve memory search and skills to Claude Code, Codex, Cursor and other MCP clients (stdio, read-only by default)",
    run: mcpServerCommand,
  },
  {
    name: "acp",
    summary: "Be the agent in Zed, JetBrains and other Agent Client Protocol editors (stdio)",
    run: (args) => acpCommand(args, { openTui: tuiCommand }),
  },
  {
    name: "trace",
    summary: "Inspect append-only session traces (list|show|export)",
    run: traceCommand,
  },
  {
    name: "usage",
    summary: "Tokens and cloud cost per day over every session, local vs cloud (--days N|--all, --models, --tools, --projects, --sessions, --compare <model>, --json)",
    run: usageCommand,
  },
  {
    name: "export",
    summary: "Save one chat as Markdown, HTML, Word or PDF (export <sessionId>|--last [--format md|html|docx|pdf])",
    run: exportCommand,
  },
  {
    name: "task",
    summary: "Manage durable tasks (list|show|create|cancel|run)",
    run: taskCommand,
  },
  {
    name: "ideas",
    summary: "Suggestions from your failed tasks and stopped goals (list|refresh|accept|dismiss)",
    run: ideasCommand,
  },
  {
    name: "overnight",
    summary: "Run one long task unattended with a money and a time cap (--budget, --hours, --detach)",
    run: overnightCommand,
  },
  {
    name: "memory",
    summary: "Inspect, export, reindex + clear the cross-session memory store (export|reindex|forget)",
    run: memoryCommand,
  },
  {
    name: "models",
    summary:
      "Manage the local-LLM runtime + GGUF models (list|pull|use|status|...) and search cloud models (search)",
    run: modelsCommand,
  },
  {
    name: "local-servers",
    summary: "Model servers already running here: Ollama, LM Studio, the Llama app (--json)",
    run: (args) => localServersCommand(args),
  },
  {
    name: "import",
    summary:
      "Import skills, sessions + more from another agent (import --help lists sources)",
    run: importCommand,
  },
  {
    name: "handoff",
    summary:
      "Continue a Claude Code or Codex session here (e.g. after its usage limit)",
    run: (args) => handoffCommand(args, { openTui: tuiCommand }),
  },
  {
    name: "launch",
    summary: "Start Claude Code, Codex, OpenCode, Qwen Code or Cline on the local model through atag serve (--agent for Atomic Agent, --config to keep it)",
    run: (args) => launchCommand(args),
  },
  {
    name: "share",
    summary:
      "Save a chat as one redacted HTML/Markdown file for a colleague (--gist asks, then uploads a secret gist)",
    run: (args) => shareCommand(args),
  },
  {
    name: "recipe",
    summary:
      "Check a shared recipe before you use it, or turn a recipe file into its link (check|link)",
    run: (args) => recipeCommand(args),
  },
  {
    name: "logbook",
    summary: "Day journal from screenshots, described by a local model only; macOS, Windows and Linux on X11 (start|stop|pause|status|today|clear|standup)",
    run: (args) => logbookCommand(args),
  },
  {
    name: "doctor",
    summary: "Check config, its file mode and MCP commands; --fix repairs (with backup), --undo",
    run: doctorCommand,
  },
  {
    name: "id",
    summary: "Print this install's support ID for bug reports (works with analytics off)",
    run: idCommand,
  },
  {
    name: "policy",
    summary: "Show the organization policy in force and where it came from (show [--json])",
    run: policyCommand,
  },
  {
    name: "data",
    summary: "Back up, restore, move or reset the data folder (shared with the desktop app); export chats as a dataset",
    run: dataCommand,
  },
  {
    name: "setup",
    summary: "Share your agent setup (skills, subagents, MCP servers, personas) with the keys taken out (export|import)",
    run: (args) => setupCommand(args),
  },
  {
    name: "push",
    summary: "Phone notifications through ntfy, no bot needed (on|off|status|test)",
    run: pushCommand,
  },
  {
    name: "providers",
    summary: "Check the Claude Code / Codex subscription CLIs: installed, signed in, version (status)",
    run: providersCommand,
  },
  {
    name: "login",
    summary: "Experimental: sign in with a ChatGPT or GitHub Copilot plan (login chatgpt [--device] | login copilot | status)",
    run: (args) => loginCommand(args, { openUrl: openUrlInBrowser }),
  },
  {
    name: "logout",
    summary: "Experimental: delete the stored ChatGPT or Copilot sign-in (logout chatgpt | logout copilot)",
    run: logoutCommand,
  },
  {
    name: "composio",
    summary: "Several Composio accounts per app, one default each (accounts list|add|remove|default)",
    run: composioCommand,
  },
  {
    name: "connect",
    summary: "Connect a chat channel step by step (linear)",
    run: (args) => connectCommand(args, { openUrl: openUrlInBrowser }),
  },
  {
    name: "whisper",
    summary: "Speech to text: status, download whisper.cpp and the speech model, set the default model",
    run: whisperCommand,
  },
  {
    name: "diarize",
    summary: "Who spoke when: status, download the sherpa-onnx speaker diarizer, run it on a WAV (ATO-2514)",
    run: diarizeCommand,
  },
  {
    name: "update",
    summary:
      "Self-update the installed binary from GitHub Releases (--check to probe only)",
    run: updateCommand,
  },
  {
    // Last, and last on purpose: the help listing is read top to bottom,
    // and the one entry that destroys data belongs at the bottom of it
    // rather than next to `update`, which it otherwise rhymes with.
    name: "uninstall",
    summary:
      "Remove atomic-agent and all of its data from this machine (--dry-run to preview)",
    run: uninstallCommand,
  },
];

function printHelp(): void {
  const lines = [
    "atomic-agent — lightweight local operator agent (browser + OS)",
    "",
    "Usage:",
    "  atomic-agent <command> [options]",
    "  atag <command> [options]       (short alias, same binary)",
    "",
    "Commands:",
    ...COMMANDS.filter((c) => !c.hidden).map(
      (c) => `  ${c.name.padEnd(9)} ${c.summary}`,
    ),
    "",
    "User config (edit via `atomic-agent config`):",
    "  <stateDir>/config.json         localModels.url, localModels.mode, log.level, agent.{tokenBudget,maxSteps,task.*,toolTimeoutMs,approvalLevel}",
    "",
    "Bootstrap env:",
    "  ATOMIC_AGENT_STATE_DIR         Directory for persistent state + config.json (default ~/.atomic-agent)",
    "  ATOMIC_POLICY_URL              Organization policy to fetch at start (cached for offline use; see `atag policy show`)",
    "  ATOMIC_AGENT_LLAMA_API_KEY     Bearer token for a llama-server you run yourself (external mode) or the legacy managed llama-server engine (unset = a generated key in <models dir>/llama-server.key).",
    "                                 Not needed with Atomic Core: Core issues and rotates its own key.",
    "  ATOMIC_AGENT_SERVE_NO_PARENT_EXIT  1 to keep `serve` running after its parent exits (same as --no-parent-exit)",
    "  ATOMIC_AGENT_SERVE_A2A         1 to serve the A2A agent card and POST /api/a2a (same as `serve --a2a`; needs an API key)",
    "  ATOMIC_AGENT_A2A_PUBLIC_URL    Address the A2A agent card names, when serve sits behind a proxy or tunnel",
    "  ATOMIC_AGENT_API_KEY           Bearer key `serve` requires (same as --api-key; unset = a generated key in <stateDir>/serve-api.key)",
    `  ATOMIC_AGENT_LLAMA_MAX_TOKENS  Max new tokens per completion (n_predict / max_tokens), default ${USER_CONFIG_DEFAULTS.localModels.completionMaxTokens}, clamped 64..131072`,
    "  ATOMIC_AGENT_BROWSER_CHANNEL           Preferred browser family: chrome | msedge | chromium (default chrome)",
    "  ATOMIC_AGENT_BROWSER_EXECUTABLE_PATH   Explicit path to a Chromium-family binary (overrides auto-detect)",
    "  ATOMIC_AGENT_BROWSER_HEADLESS          1 / 0 to always / never run headless (default: config browser.headless, \"auto\")",
    "  ATOMIC_AGENT_BROWSER_NO_SANDBOX        1 to pass --no-sandbox (containers / CI only)",
    "  ATOMIC_AGENT_BROWSER_CDP_URL           Attach to an already-running browser via CDP instead of launching",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

function userArgsFromArgv(): string[] {
  if (process.env.ATOMIC_AGENT_DEBUG_ARGV === "1") {
    process.stderr.write(
      `argv=${JSON.stringify(argv)}\nexecPath=${process.execPath}\nisSea=${isSea()}\n`,
    );
  }
  // Node SEA (both CJS and ESM entrypoints) sets argv to
  // `[execPath, execPath-or-invoke-path, ...userArgs]`. The second slot is
  // whatever path the shell used to invoke the binary (e.g. `./atomic-agent`);
  // in CJS SEA this often duplicates `execPath`, in ESM SEA it mirrors
  // the invocation, but either way the real user args start at index 2.
  if (isSea()) {
    return argv.slice(2);
  }
  return argv.slice(2);
}

// Before any command can issue a request: undici applies a 300 s deadline
// of its own beneath every AbortSignal this process arms, and a request
// that hits it fails as a bare `fetch failed` naming nothing. Installed
// here without a config — `getConfig()` writes a config file on first
// use, which an install or `--help` must not do — so this is the floor
// off the shipped defaults; `createAgentRuntime` widens it from the real
// config when a command actually builds a runtime. See
// `installTransportDeadlines`.
installTransportDeadlines();
// Offline mode (ATO-1084) for every command, not only those that build a
// runtime: `update` and the hub commands never do. Read-only, and a
// missing or broken config.json leaves it off.
applyOfflineModeFromConfigFile();

async function main(): Promise<number> {
  // Windows only: UTF-8 console code page for this run, restored on exit.
  ensureUtf8Console();
  const [command, ...rest] = userArgsFromArgv();
  if(command==="advisor") return (await import("./advisor-command.js")).advisorCommand(rest);
  if (command === "-h" || command === "--help") {
    printHelp();
    return 0;
  }
  if (command === "-v" || command === "--version" || command === "version") {
    process.stdout.write(`atomic-agent ${getAppVersion()}\n`);
    return 0;
  }
  // `help <cmd>` reads as naturally as `<cmd> --help`; alias one to the other.
  if (command === "help") {
    const target = rest[0];
    if (!target) {
      printHelp();
      return 0;
    }
    const aliased = COMMANDS.find((c) => c.name === target);
    if (!aliased) {
      process.stderr.write(`unknown command: ${target}\n`);
      printHelp();
      return 2;
    }
    return aliased.run(["--help"]);
  }
  if (!command) {
    return tuiCommand([]);
  }
  // ATO-2500: `atomic-agent --models a/b` is the TUI with that flag.
  if (isBareTuiLaunchFlag(command)) return tuiCommand([command, ...rest]);
  const descriptor = COMMANDS.find((c) => c.name === command);
  if (!descriptor) {
    process.stderr.write(`unknown command: ${command}\n`);
    printHelp();
    return 2;
  }
  return descriptor.run(rest);
}

main()
  .then((code) => exitAfterFlush(code))
  .catch((err) => {
    const message =
      err instanceof Error ? (err.stack ?? err.message) : String(err);
    process.stderr.write(`${message}\n`);
    exitAfterFlush(1);
  });
