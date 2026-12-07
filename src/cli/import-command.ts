import { createInterface } from "node:readline/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { getConfig } from "../config/index.js";
import { MemoryStore } from "../memory/index.js";
import { SessionStore } from "../session/index.js";
import { TaskStore } from "../tasks/index.js";
import {
  HermesImporter,
  HermesSource,
  ImportOptionError,
  resolveSelectedOptions,
  OpenclawImporter,
  OpenclawSource,
  OpenclawOptionError,
  OPENCLAW_DEFAULT_AGENT,
  resolveOpenclawOptions,
  ClaudeCodeImporter,
  ClaudeCodeSource,
  ClaudeCodeOptionError,
  resolveClaudeCodeOptions,
  CodexImporter,
  CodexSource,
  CodexOptionError,
  resolveCodexOptions,
  importAgentDir,
  groupImportReport,
  type ImportOptionId,
  type ClaudeCodeOptionId,
  type CodexOptionId,
  type OpenclawOptionId,
  type ImportReport,
} from "../import/index.js";
import { importAtomicAgent, importClaudeApp } from "./import-app-sources-command.js";
import { importAtomicDesktopCommand } from "./import-atomic-desktop-command.js";
import { importOhMyPi, importPi } from "./import-pi-family-command.js";
import { importJules } from "./import-jules-command.js";
import { processFinaleIo, writeImportFinale } from "./import-finale.js";

const HELP =
  [
    "atomic-agent import — one-shot import from another agent's state",
    "",
    "Subcommands:",
    "  hermes [options]          Import conversation history + cron jobs from ~/.hermes",
    "  openclaw [options]        Import conversation history + cron jobs from ~/.openclaw",
    "  claude-code [options]     Import skills, memory, MCP servers + sessions from ~/.claude",
    "  codex [options]           Import skills, instructions + sessions from ~/.codex",
    "  pi [options]              Import skills + sessions from ~/.pi/agent",
    "  oh-my-pi [options]        Import skills, MCP servers + sessions from ~/.omp/agent",
    "  jules [path] [options]    Import memory, setup scripts, scheduled tasks + sessions from",
    "                            a Google Jules export folder (default ~/jules-export)",
    "  claude-app --source <zip|dir> [options]",
    "                            Import chats + project instructions from a Claude data export",
    "                            (claude.ai / Claude desktop: Settings > Privacy > Export data)",
    "  atomic-agent [--source <dir>] [options]",
    "                            Import chats (with their projects and folders), memory, skills,",
    "                            MCP servers and cloud providers from another Atomic Agent data",
    "                            folder (default ~/.atomic-agent); --include cron, --migrate-secrets",
    "  atomic-desktop --source <dir> [--json]",
    "                            Merge an old Atomic Agent desktop state dir's sessions, tasks,",
    "                            memory notes + profile facts into this one (see atomic-desktop --help)",
    "",
    "Options (import hermes):",
    "  --source <dir>            Hermes state dir (default ~/.hermes, env HERMES_STATE_DIR)",
    "  --preset default|full     Option preset (default: default = sessions + cron)",
    "  --include a,b             Add options (sessions,cron)",
    "  --exclude a,b             Remove options",
    "  --migrate-secrets         Also copy OPENROUTER_API_KEY / AIMLAPI_API_KEY into <stateDir>/.env",
    "  --trust-plugin <name>     Bridge this Python plugin (plugins/<name>) as a local MCP server;",
    "                            repeat or comma-separate. Plugins run local code: trust each one",
    "  --python <cmd>            Interpreter for bridged plugins (default python3, python on Windows)",
    "  --limit N                 Cap the number of sessions imported (newest first)",
    "  --overwrite               Overwrite destinations that differ (default: flag as conflict)",
    "  --dry-run                 Preview only; never write",
    "  --yes                     Skip the interactive confirmation",
    "",
    "Options (import openclaw):",
    "  --source <dir>            OpenClaw state dir (default ~/.openclaw, env OPENCLAW_STATE_DIR)",
    "  --agent <name>            OpenClaw agent whose sessions to import (default main)",
    "  --include a,b             Add options (sessions,cron)",
    "  --exclude a,b             Remove options",
    "  --limit N                 Cap the number of sessions imported (newest first)",
    "  --overwrite               Overwrite destinations that differ (default: flag as conflict)",
    "  --dry-run                 Preview only; never write",
    "  --yes                     Skip the interactive confirmation",
    "",
    "Options (import claude-code):",
    "  --source <dir>            Claude Code state dir (default ~/.claude, env CLAUDE_CODE_STATE_DIR)",
    "  --include a,b             Add options (skills,memory,mcp,sessions)",
    "  --exclude a,b             Remove options",
    "  --migrate-secrets         Also copy ANTHROPIC_API_KEY (settings.json env) into <stateDir>/.env",
    "  --limit N                 Cap the number of sessions imported (newest first)",
    "  --overwrite               Overwrite destinations that differ (default: flag as conflict)",
    "  --dry-run                 Preview only; never write",
    "  --yes                     Skip the interactive confirmation",
    "",
    "Options (import codex):",
    "  --source <dir>            Codex state dir (default ~/.codex, env CODEX_STATE_DIR)",
    "  --include a,b             Add options (skills,memory,sessions)",
    "  --exclude a,b             Remove options",
    "  --migrate-secrets         Also copy OPENAI_API_KEY (auth.json) into <stateDir>/.env",
    "  --limit N                 Cap the number of sessions imported (newest first)",
    "  --overwrite               Overwrite destinations that differ (default: flag as conflict)",
    "  --dry-run                 Preview only; never write",
    "  --yes                     Skip the interactive confirmation",
    "",
    "Options (import pi):",
    "  --source <dir>            Pi agent dir (default ~/.pi/agent, env PI_STATE_DIR)",
    "  --include a,b             Add options (skills,sessions)",
    "  --exclude a,b             Remove options",
    "  --limit N                 Cap the number of sessions imported (newest first)",
    "  --overwrite               Overwrite destinations that differ (default: flag as conflict)",
    "  --dry-run                 Preview only; never write",
    "  --yes                     Skip the interactive confirmation",
    "",
    "Options (import oh-my-pi):",
    "  --source <dir>            Oh-My-Pi agent dir (default ~/.omp/agent, env OMP_STATE_DIR)",
    "  --include a,b             Add options (skills,mcp,sessions)",
    "  --exclude a,b             Remove options",
    "  --limit N                 Cap the number of sessions imported (newest first)",
    "  --overwrite               Overwrite destinations that differ (default: flag as conflict)",
    "  --dry-run                 Preview only; never write",
    "  --yes                     Skip the interactive confirmation",
    "",
    "Options (import jules):",
    "  [path] / --source <dir>   Jules export folder (default ~/jules-export, env JULES_EXPORT_DIR)",
    "  --include a,b             Add options (memory,skills,cron,sessions)",
    "  --exclude a,b             Remove options",
    "  --migrate-secrets         Also copy the export's environment variables into <stateDir>/.env",
    "                            (the preview lists their names, never their values)",
    "  --limit N                 Cap the number of sessions imported (newest first)",
    "  --overwrite               Overwrite destinations that differ (default: flag as conflict)",
    "  --dry-run                 Preview only; never write",
    "  --yes                     Skip the interactive confirmation",
    "",
    "Projects and folders: an imported chat keeps the group it had at the source.",
    "A chat that ran in a folder that still exists goes into a project for that",
    "folder (projects.json); otherwise into a chat folder of that name",
    "(chat-folders.json). The desktop's \"Keep chats in their projects\" switch",
    "turns this off. Re-running never duplicates a project, folder or chat.",
    "",
    "Examples:",
    "  atomic-agent import hermes --dry-run",
    "  atomic-agent import hermes --yes",
    "  atomic-agent import hermes --migrate-secrets --overwrite",
    "  atomic-agent import hermes --trust-plugin calculator --dry-run",
    "  atomic-agent import openclaw --dry-run",
    "  atomic-agent import openclaw --agent main --yes",
    "  atomic-agent import claude-code --dry-run",
    "  atomic-agent import claude-code --exclude sessions --yes",
    "  atomic-agent import codex --limit 50 --yes",
    "  atomic-agent import pi --dry-run",
    "  atomic-agent import oh-my-pi --exclude mcp --yes",
    "  atomic-agent import jules --dry-run",
    "  atomic-agent import jules ~/Downloads/jules-export --migrate-secrets",
    "  atomic-agent import atomic-desktop --source ~/.atomic-agent-desktop --json",
  ].join("\n") + "\n";

export async function importCommand(args: string[]): Promise<number> {
  const sub = args[0];
  if (!sub || sub === "-h" || sub === "--help") {
    process.stdout.write(HELP);
    return sub ? 0 : 1;
  }
  if (sub === "hermes") {
    return importHermes(args.slice(1));
  }
  if (sub === "openclaw") {
    return importOpenclaw(args.slice(1));
  }
  if (sub === "claude-code") {
    return importClaudeCode(args.slice(1));
  }
  if (sub === "codex") {
    return importCodex(args.slice(1));
  }
  if (sub === "pi") {
    return importPi(args.slice(1));
  }
  if (sub === "oh-my-pi") {
    return importOhMyPi(args.slice(1));
  }
  if (sub === "jules") {
    return importJules(args.slice(1));
  }
  if (sub === "claude-app") {
    return importClaudeApp(args.slice(1));
  }
  if (sub === "atomic-agent") {
    return importAtomicAgent(args.slice(1));
  }
  if (sub === "atomic-desktop") {
    return importAtomicDesktopCommand(args.slice(1));
  }
  process.stderr.write(`unknown import source: ${sub}\n`);
  process.stderr.write(HELP);
  return 1;
}

async function importHermes(args: string[]): Promise<number> {
  const sourceDir =
    readOption(args, "--source") ??
    process.env.HERMES_STATE_DIR ??
    join(homedir(), ".hermes");
  const preset = readOption(args, "--preset");
  const include = parseCsv(readOption(args, "--include"));
  const exclude = parseCsv(readOption(args, "--exclude"));
  const migrateSecrets = args.includes("--migrate-secrets");
  const trustedPlugins = readRepeatedOption(args, "--trust-plugin").flatMap(
    (raw) => parseCsv(raw),
  );
  const pythonCommand = readOption(args, "--python");
  const overwrite = args.includes("--overwrite");
  const dryRun = args.includes("--dry-run");
  const yes = args.includes("--yes");
  const limitRaw = readOption(args, "--limit");

  let limit: number | undefined;
  if (limitRaw !== undefined) {
    limit = Number.parseInt(limitRaw, 10);
    if (!Number.isFinite(limit) || limit < 0) {
      process.stderr.write("--limit must be a non-negative integer\n");
      return 1;
    }
  }

  let options: ImportOptionId[];
  try {
    options = resolveSelectedOptions({
      ...(preset ? { preset: preset as never } : {}),
      include,
      exclude,
      migrateSecrets,
      trustedPlugins,
    });
  } catch (err) {
    if (err instanceof ImportOptionError) {
      process.stderr.write(`${err.message}\n`);
      return 1;
    }
    throw err;
  }

  if (options.length === 0) {
    process.stderr.write("nothing selected to import\n");
    return 1;
  }

  const config = getConfig();
  const sessionStore = new SessionStore({
    dbFile: config.paths.sessionsDbFile,
  });
  const taskStore = new TaskStore({ dbFile: config.paths.tasksDbFile });
  const source = new HermesSource(sourceDir);

  try {
    const importer = new HermesImporter({
      source,
      sessionStore,
      taskStore,
      stateDir: config.paths.stateDir,
      maxAttempts: config.tasks.maxAttempts,
      workingDirFallback: process.cwd(),
      sourceDir,
      userConfigFile: config.paths.userConfigFile,
      trustedPlugins,
      ...(pythonCommand ? { pythonCommand } : {}),
    });

    process.stdout.write(`Source: ${sourceDir}\n`);
    process.stdout.write(`Selected: ${options.join(", ")}\n\n`);

    // Phase 1: preview.
    const preview = groupImportReport(
      importer.run({ options, execute: false, overwrite, limit }),
      { stateDir: config.paths.stateDir, execute: false },
    );
    process.stdout.write("Preview:\n");
    process.stdout.write(`${formatReport(preview)}\n`);

    if (dryRun) {
      process.stdout.write("\nDry-run: nothing was written.\n");
      return 0;
    }

    const actionable = preview.summary.migrated + preview.summary.conflict > 0;
    if (!actionable) {
      process.stdout.write("\nNothing to import.\n");
      return 0;
    }

    if (!yes) {
      if (!process.stdin.isTTY) {
        process.stdout.write(
          "\nNon-interactive: re-run with --yes to apply, or --dry-run to preview only.\n",
        );
        return 0;
      }
      const confirmed = await confirm("\nApply this import? [y/N] ");
      if (!confirmed) {
        process.stdout.write("Aborted.\n");
        return 0;
      }
    }

    // Phase 2: execute.
    const final = groupImportReport(
      importer.run({ options, execute: true, overwrite, limit }),
      { stateDir: config.paths.stateDir, execute: true },
    );
    process.stdout.write("\nResult:\n");
    process.stdout.write(`${formatReport(final)}\n`);
    await writeImportFinale(final, processFinaleIo(args));
    return final.summary.error > 0 ? 1 : 0;
  } finally {
    source.close();
    sessionStore.close();
    taskStore.close();
  }
}

async function importOpenclaw(args: string[]): Promise<number> {
  const sourceDir =
    readOption(args, "--source") ??
    process.env.OPENCLAW_STATE_DIR ??
    join(homedir(), ".openclaw");
  const agent = readOption(args, "--agent") ?? OPENCLAW_DEFAULT_AGENT;
  const include = parseCsv(readOption(args, "--include"));
  const exclude = parseCsv(readOption(args, "--exclude"));
  const overwrite = args.includes("--overwrite");
  const dryRun = args.includes("--dry-run");
  const yes = args.includes("--yes");
  const limitRaw = readOption(args, "--limit");

  let limit: number | undefined;
  if (limitRaw !== undefined) {
    limit = Number.parseInt(limitRaw, 10);
    if (!Number.isFinite(limit) || limit < 0) {
      process.stderr.write("--limit must be a non-negative integer\n");
      return 1;
    }
  }

  let options: OpenclawOptionId[];
  try {
    options = resolveOpenclawOptions({ include, exclude });
  } catch (err) {
    if (err instanceof OpenclawOptionError) {
      process.stderr.write(`${err.message}\n`);
      return 1;
    }
    throw err;
  }

  if (options.length === 0) {
    process.stderr.write("nothing selected to import\n");
    return 1;
  }

  const config = getConfig();
  const sessionStore = new SessionStore({
    dbFile: config.paths.sessionsDbFile,
  });
  const taskStore = new TaskStore({ dbFile: config.paths.tasksDbFile });
  const source = new OpenclawSource(sourceDir, agent);

  try {
    const importer = new OpenclawImporter({
      source,
      sessionStore,
      taskStore,
      maxAttempts: config.tasks.maxAttempts,
      workingDirFallback: process.cwd(),
    });

    process.stdout.write(`Source: ${sourceDir} (agent: ${agent})\n`);
    process.stdout.write(`Selected: ${options.join(", ")}\n\n`);

    // Phase 1: preview.
    const preview = groupImportReport(
      importer.run({ options, execute: false, overwrite, limit }),
      { stateDir: config.paths.stateDir, execute: false },
    );
    process.stdout.write("Preview:\n");
    process.stdout.write(`${formatReport(preview)}\n`);

    if (dryRun) {
      process.stdout.write("\nDry-run: nothing was written.\n");
      return 0;
    }

    const actionable = preview.summary.migrated + preview.summary.conflict > 0;
    if (!actionable) {
      process.stdout.write("\nNothing to import.\n");
      return 0;
    }

    if (!yes) {
      if (!process.stdin.isTTY) {
        process.stdout.write(
          "\nNon-interactive: re-run with --yes to apply, or --dry-run to preview only.\n",
        );
        return 0;
      }
      const confirmed = await confirm("\nApply this import? [y/N] ");
      if (!confirmed) {
        process.stdout.write("Aborted.\n");
        return 0;
      }
    }

    // Phase 2: execute.
    const final = groupImportReport(
      importer.run({ options, execute: true, overwrite, limit }),
      { stateDir: config.paths.stateDir, execute: true },
    );
    process.stdout.write("\nResult:\n");
    process.stdout.write(`${formatReport(final)}\n`);
    await writeImportFinale(final, processFinaleIo(args));
    return final.summary.error > 0 ? 1 : 0;
  } finally {
    source.close();
    sessionStore.close();
    taskStore.close();
  }
}

async function importClaudeCode(args: string[]): Promise<number> {
  const sourceDir =
    readOption(args, "--source") ?? importAgentDir("claude-code");
  const include = parseCsv(readOption(args, "--include"));
  const exclude = parseCsv(readOption(args, "--exclude"));
  const migrateSecrets = args.includes("--migrate-secrets");
  const overwrite = args.includes("--overwrite");
  const dryRun = args.includes("--dry-run");
  const yes = args.includes("--yes");
  const limitRaw = readOption(args, "--limit");

  let limit: number | undefined;
  if (limitRaw !== undefined) {
    limit = Number.parseInt(limitRaw, 10);
    if (!Number.isFinite(limit) || limit < 0) {
      process.stderr.write("--limit must be a non-negative integer\n");
      return 1;
    }
  }

  let options: ClaudeCodeOptionId[];
  try {
    options = resolveClaudeCodeOptions({ include, exclude, migrateSecrets });
  } catch (err) {
    if (err instanceof ClaudeCodeOptionError) {
      process.stderr.write(`${err.message}\n`);
      return 1;
    }
    throw err;
  }

  if (options.length === 0) {
    process.stderr.write("nothing selected to import\n");
    return 1;
  }

  const config = getConfig();
  const sessionStore = new SessionStore({
    dbFile: config.paths.sessionsDbFile,
  });
  // Dedup and eviction stay off on this handle: the importer does its
  // own exact-content skip, and a near-match merge during an import
  // would silently rewrite what the operator asked to copy verbatim.
  const memoryStore = new MemoryStore({
    dbFile: config.paths.memoryDbFile,
    maxEntries: config.memory.notes.maxEntries,
  });
  const source = new ClaudeCodeSource(sourceDir);

  try {
    const importer = new ClaudeCodeImporter({
      source,
      sessionStore,
      memoryStore,
      stateDir: config.paths.stateDir,
      userConfigFile: config.paths.userConfigFile,
      globalSkillsDir: config.paths.globalSkillsDir,
      workingDirFallback: process.cwd(),
    });

    process.stdout.write(`Source: ${sourceDir}\n`);
    process.stdout.write(`Selected: ${options.join(", ")}\n\n`);

    // Phase 1: preview.
    const preview = groupImportReport(
      await importer.run({ options, execute: false, overwrite, limit }),
      { stateDir: config.paths.stateDir, execute: false },
    );
    process.stdout.write("Preview:\n");
    process.stdout.write(`${formatReport(preview)}\n`);

    if (dryRun) {
      process.stdout.write("\nDry-run: nothing was written.\n");
      return 0;
    }

    const actionable = preview.summary.migrated + preview.summary.conflict > 0;
    if (!actionable) {
      process.stdout.write("\nNothing to import.\n");
      return 0;
    }

    if (!yes) {
      if (!process.stdin.isTTY) {
        process.stdout.write(
          "\nNon-interactive: re-run with --yes to apply, or --dry-run to preview only.\n",
        );
        return 0;
      }
      const confirmed = await confirm("\nApply this import? [y/N] ");
      if (!confirmed) {
        process.stdout.write("Aborted.\n");
        return 0;
      }
    }

    // Phase 2: execute.
    const final = groupImportReport(
      await importer.run({ options, execute: true, overwrite, limit }),
      { stateDir: config.paths.stateDir, execute: true },
    );
    process.stdout.write("\nResult:\n");
    process.stdout.write(`${formatReport(final)}\n`);
    await writeImportFinale(final, processFinaleIo(args));
    return final.summary.error > 0 ? 1 : 0;
  } finally {
    sessionStore.close();
    memoryStore.close();
  }
}

async function importCodex(args: string[]): Promise<number> {
  const sourceDir = readOption(args, "--source") ?? importAgentDir("codex");
  const include = parseCsv(readOption(args, "--include"));
  const exclude = parseCsv(readOption(args, "--exclude"));
  const migrateSecrets = args.includes("--migrate-secrets");
  const overwrite = args.includes("--overwrite");
  const dryRun = args.includes("--dry-run");
  const yes = args.includes("--yes");
  const limitRaw = readOption(args, "--limit");

  let limit: number | undefined;
  if (limitRaw !== undefined) {
    limit = Number.parseInt(limitRaw, 10);
    if (!Number.isFinite(limit) || limit < 0) {
      process.stderr.write("--limit must be a non-negative integer\n");
      return 1;
    }
  }

  let options: CodexOptionId[];
  try {
    options = resolveCodexOptions({ include, exclude, migrateSecrets });
  } catch (err) {
    if (err instanceof CodexOptionError) {
      process.stderr.write(`${err.message}\n`);
      return 1;
    }
    throw err;
  }

  if (options.length === 0) {
    process.stderr.write("nothing selected to import\n");
    return 1;
  }

  const config = getConfig();
  const sessionStore = new SessionStore({
    dbFile: config.paths.sessionsDbFile,
  });
  const memoryStore = new MemoryStore({
    dbFile: config.paths.memoryDbFile,
    maxEntries: config.memory.notes.maxEntries,
  });
  const source = new CodexSource(sourceDir);

  try {
    const importer = new CodexImporter({
      source,
      sessionStore,
      memoryStore,
      stateDir: config.paths.stateDir,
      globalSkillsDir: config.paths.globalSkillsDir,
      workingDirFallback: process.cwd(),
    });

    process.stdout.write(`Source: ${sourceDir}\n`);
    process.stdout.write(`Selected: ${options.join(", ")}\n\n`);

    // Phase 1: preview.
    const preview = groupImportReport(
      await importer.run({ options, execute: false, overwrite, limit }),
      { stateDir: config.paths.stateDir, execute: false },
    );
    process.stdout.write("Preview:\n");
    process.stdout.write(`${formatReport(preview)}\n`);

    if (dryRun) {
      process.stdout.write("\nDry-run: nothing was written.\n");
      return 0;
    }

    const actionable = preview.summary.migrated + preview.summary.conflict > 0;
    if (!actionable) {
      process.stdout.write("\nNothing to import.\n");
      return 0;
    }

    if (!yes) {
      if (!process.stdin.isTTY) {
        process.stdout.write(
          "\nNon-interactive: re-run with --yes to apply, or --dry-run to preview only.\n",
        );
        return 0;
      }
      const confirmed = await confirm("\nApply this import? [y/N] ");
      if (!confirmed) {
        process.stdout.write("Aborted.\n");
        return 0;
      }
    }

    // Phase 2: execute.
    const final = groupImportReport(
      await importer.run({ options, execute: true, overwrite, limit }),
      { stateDir: config.paths.stateDir, execute: true },
    );
    process.stdout.write("\nResult:\n");
    process.stdout.write(`${formatReport(final)}\n`);
    await writeImportFinale(final, processFinaleIo(args));
    return final.summary.error > 0 ? 1 : 0;
  } finally {
    sessionStore.close();
    memoryStore.close();
  }
}

function formatReport(report: ImportReport): string {
  const lines: string[] = [];
  for (const item of report.items) {
    const arrow =
      item.source && item.destination
        ? `${item.source} -> ${item.destination}`
        : (item.source ?? item.destination ?? "");
    const reason = item.reason ? ` (${item.reason})` : "";
    lines.push(`  [${item.kind}] ${item.status.padEnd(8)} ${arrow}${reason}`);
  }
  const s = report.summary;
  lines.push(
    `  ----\n  migrated=${s.migrated} skipped=${s.skipped} conflict=${s.conflict} error=${s.error}`,
  );
  return lines.join("\n");
}

async function confirm(prompt: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(prompt)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

function readOption(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx < 0) return undefined;
  const value = args[idx + 1];
  if (!value || value.startsWith("--")) return undefined;
  return value;
}

/** Every value of a flag that may repeat (`--trust-plugin a --trust-plugin b`). */
function readRepeatedOption(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== name) continue;
    const value = args[i + 1];
    if (value && !value.startsWith("--")) out.push(value);
  }
  return out;
}

function parseCsv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
