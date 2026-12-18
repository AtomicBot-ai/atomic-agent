import { resolve } from "node:path";

import { parseModelRingList, type ModelRingEntry } from "./model-ring/model-ring.js";

/**
 * Parsed flags for the `atomic-agent tui` subcommand. Kept separate from
 * the orchestrator so argument handling can be unit-tested without
 * booting the Ink runtime.
 */
export interface TuiArgs {
  workingDir: string;
  maxSteps: number | null;
  noApproval: boolean;
  /** Skip the first-run llama-server setup wizard when /health fails. */
  skipLlamaSetup: boolean;
  /**
   * `--onboarding`: open first-run setup on this launch even when it was
   * already completed, skipped, or a backend is configured — the shell
   * twin of `/onboarding`. Clears the same once-only stamps.
   */
  onboarding: boolean;
  /**
   * Terminal mouse reporting override. `null` defers to `tui.mouse` in
   * the user config; `false` (`--no-mouse`) keeps the terminal's own
   * text selection for this run.
   */
  mouse: boolean | null;
  /**
   * Dev testing ground for the update surfaces: pretend this version is
   * available on GitHub Releases. Skips the real check (and the real
   * installer on accept), so the modal, the status-bar banner and their
   * degradations can be eyeballed without publishing a release or
   * running a stale binary. `null` in normal operation.
   */
  fakeUpdateVersion: string | null;
  /**
   * `--session <id>`: open this saved chat instead of a fresh one
   * (`atag handoff` uses it to land on the chat it just saved).
   */
  sessionId: string | null;
  /**
   * `--send <text>`: send this message once the TUI is up, as if typed.
   * Used by `atag handoff` for the continuation message.
   */
  send: string | null;
  /**
   * `--models a/b,c/d` (ATO-2500, pi's `--models`): the favorite models
   * ctrl+p walks for this session only, in this order, instead of the
   * saved list. `null` uses the saved list (`/model favorite`).
   */
  models: ModelRingEntry[] | null;
}

export type TuiArgsResult = TuiArgs | { error: string } | { help: true };

export const TUI_HELP =
  [
    "atomic-agent tui — the interactive terminal dashboard",
    "",
    "Usage:",
    "  atomic-agent tui [options]     (also the default when no command is given)",
    "",
    "Options:",
    "  --cwd <dir>          Working directory for OS tools (default: current directory;",
    "                       launched from home, the folder of the last session)",
    "  --working-dir <dir>  Alias for --cwd",
    "  --max-steps <n>      Hard step ceiling for one task (default: agent.task.maxSteps)",
    "  --no-approval        Force approval level 5: auto-approve every dangerous tool call",
    "  --skip-llama-setup   Skip the first-run local-model setup gate",
    "  --onboarding         Run first-time setup again (keeps providers, keys, sessions)",
    "  --mouse              Force terminal mouse support on for this run",
    "  --no-mouse           Disable mouse support; restores drag-to-select",
    "  --fake-update <ver>  Dev: pretend version <ver> is released (no real install)",
    "  --session <id>       Open this saved chat instead of a new one",
    "  --send <text>        Send this message once the interface is up",
    "  --models <list>      Favorite models for this session, comma-separated",
    "                       provider/model entries (ctrl+p walks them; not saved)",
    "",
    "Needs an interactive terminal; in scripts use `atomic-agent run`.",
  ].join("\n") + "\n";

/**
 * Parses the CLI arguments accepted by `tuiCommand`. Returns either the
 * parsed config or an `{ error }` discriminator the caller can print to
 * stderr.
 *
 * Supported flags:
 *   --cwd / --working-dir <path>   switch the session working directory
 *   --max-steps <n>                override the loop safety cap
 *   --no-approval                  force approval level 5 (approve everything) for this run
 *   --skip-llama-setup             skip the startup llama URL wizard
 *   --onboarding                   run first-time setup again
 *   --mouse / --no-mouse           force mouse reporting on / off
 *   --models <list>                this session's favorite models (ATO-2500)
 */
export function parseTuiArgs(args: string[]): TuiArgsResult {
  let workingDir: string | null = null;
  let maxSteps: number | null = null;
  let noApproval = false;
  let skipLlamaSetup = false;
  let onboarding = false;
  let mouse: boolean | null = null;
  let fakeUpdateVersion: string | null = null;
  let sessionId: string | null = null;
  let send: string | null = null;
  let models: ModelRingEntry[] | null = null;
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    switch (flag) {
      case "--help":
      case "-h":
        return { help: true };
      case "--cwd":
      case "--working-dir": {
        const value = args[++i];
        if (!value) return { error: `${flag} requires a value` };
        workingDir = resolve(value);
        break;
      }
      case "--max-steps": {
        const value = args[++i];
        const parsed = value ? Number.parseInt(value, 10) : NaN;
        if (!Number.isFinite(parsed))
          return { error: "--max-steps expects an integer" };
        maxSteps = parsed;
        break;
      }
      case "--no-approval":
        noApproval = true;
        break;
      case "--skip-llama-setup":
        skipLlamaSetup = true;
        break;
      case "--onboarding":
        onboarding = true;
        break;
      case "--mouse":
        mouse = true;
        break;
      case "--no-mouse":
        mouse = false;
        break;
      case "--fake-update": {
        const value = args[++i];
        // A bare version, not a flag that happened to follow. Catching
        // `--fake-update --no-mouse` here beats a banner advertising
        // "v--no-mouse" ten minutes into a test session.
        if (!value || value.startsWith("-"))
          return {
            error:
              "--fake-update requires a version (e.g. --fake-update 9.9.9)",
          };
        fakeUpdateVersion = value.replace(/^v/, "");
        break;
      }
      case "--session": {
        const value = args[++i];
        if (!value || value.startsWith("-"))
          return { error: "--session requires a session id" };
        sessionId = value;
        break;
      }
      case "--send": {
        const value = args[++i];
        // Free text may start with a dash, so only a missing or blank
        // value is refused here.
        if (value === undefined || value.trim().length === 0)
          return { error: "--send requires a message" };
        send = value;
        break;
      }
      case "--models": {
        const value = args[++i];
        if (!value || value.startsWith("-"))
          return { error: "--models requires a list (e.g. --models openai/gpt-6.2-sol,local-llama/qwen-3.5-4b)" };
        const list = parseModelRingList(value);
        if ("error" in list) return { error: list.error };
        models = list.ring;
        break;
      }
      default:
        return { error: `unknown flag: ${flag}` };
    }
  }
  // Contradictory, not a precedence question: one asks for setup, the
  // other to skip it. Either winning silently would surprise someone.
  if (onboarding && skipLlamaSetup)
    return { error: "--onboarding and --skip-llama-setup cannot be combined" };
  return {
    workingDir: workingDir ?? process.cwd(),
    maxSteps,
    noApproval,
    skipLlamaSetup,
    onboarding,
    mouse,
    fakeUpdateVersion,
    sessionId,
    send,
    models,
  };
}

/**
 * The one-sentence refusal for a stdin that is not a terminal, or `null`
 * when the TUI can mount. A pipe (CI, cron, `echo hi | atomic-agent`, a
 * Dockerfile RUN) used to reach Ink's raw-mode requirement and die with a
 * React stack trace of minified bundle offsets — and bare `atomic-agent` /
 * `atomic-agent tui` are exactly the commands new users and scripts run
 * first. Lives here rather than in tui-command.ts so it is unit-testable:
 * that module imports the SEA bridge, which vitest cannot load.
 */
export function nonInteractiveStdinError(
  stdin: { isTTY?: boolean } = process.stdin,
): string | null {
  if (stdin.isTTY) return null;
  return "atomic-agent needs an interactive terminal — use 'atomic-agent run' for scripts.";
}

/**
 * TUI flags that may lead a bare `atomic-agent` launch (ATO-2500):
 * `atomic-agent --models a/b,c/d` opens the TUI as `atomic-agent tui
 * --models ...` does, the way pi takes `pi --models`. Any other leading
 * flag is still an unknown command.
 */
export function isBareTuiLaunchFlag(word: string | undefined): boolean {
  return word === "--models";
}

/** Flags whose next token is their value (see `parseTuiArgs`). */
const VALUE_FLAGS = new Set([
  "--cwd",
  "--working-dir",
  "--max-steps",
  "--fake-update",
  "--session",
  "--send",
  "--models",
]);

/**
 * Argv for re-exec'ing the TUI after a self-update. Built from the
 * parsed `tui` args, not the process argv: `atag handoff` opens the TUI
 * in the same process, so its argv is still `handoff --from ...` and
 * replaying it would import the transcript again as a second chat
 * (ATO-1413). `--send` is dropped because that message already went out;
 * `--session` stays so the restart lands back on the same chat. `sea`
 * mirrors `userArgsFromArgv` in cli/index.ts: SEA user args start at
 * index 2 with no script slot, plain node keeps the script at index 1.
 */
export function selfUpdateRelaunchArgs(
  argv: readonly string[],
  tuiArgs: readonly string[],
  sea: boolean,
): string[] {
  const kept: string[] = [];
  for (let i = 0; i < tuiArgs.length; i += 1) {
    const flag = tuiArgs[i]!;
    if (flag === "--send") {
      i += 1;
      continue;
    }
    kept.push(flag);
    if (VALUE_FLAGS.has(flag) && i + 1 < tuiArgs.length) {
      i += 1;
      kept.push(tuiArgs[i]!);
    }
  }
  const prefix = sea ? [] : argv.slice(1, 2);
  return [...prefix, "tui", ...kept];
}
