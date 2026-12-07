import { getConfig } from "../config/index.js";
import { MemoryStore } from "../memory/index.js";
import { SessionStore } from "../session/index.js";
import { TaskStore } from "../tasks/index.js";
import {
  groupImportReport,
  importAgentDir,
  JulesImporter,
  JulesOptionError,
  JulesSource,
  resolveJulesOptions,
  type JulesOptionId,
} from "../import/index.js";
import { parseCsv, readOption, runTwoPhase } from "./import-pi-family-command.js";

/**
 * `atomic-agent import jules [path]`: the folder Google Jules' export
 * wrote (default `~/jules-export`). The path may come as the first
 * positional argument or as `--source`, so both
 * `import jules ~/Downloads/jules-export` and the desktop's
 * `import jules --source <dir>` work. Environment variables are listed
 * by name in the preview and copied only with `--migrate-secrets` after
 * the confirmation; their values are never printed.
 */
export async function importJules(args: string[]): Promise<number> {
  const positional = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
  const sourceDir =
    readOption(args, "--source") ?? positional ?? importAgentDir("jules");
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

  let options: JulesOptionId[];
  try {
    options = resolveJulesOptions({ include, exclude, migrateSecrets });
  } catch (err) {
    if (err instanceof JulesOptionError) {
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
  const sessionStore = new SessionStore({ dbFile: config.paths.sessionsDbFile });
  const taskStore = new TaskStore({ dbFile: config.paths.tasksDbFile });
  // Dedup and eviction stay off on this handle, as for Claude Code and
  // Codex: the importer does its own exact-content skip.
  const memoryStore = new MemoryStore({
    dbFile: config.paths.memoryDbFile,
    maxEntries: config.memory.notes.maxEntries,
  });

  try {
    const importer = new JulesImporter({
      source: new JulesSource(sourceDir),
      sessionStore,
      memoryStore,
      taskStore,
      stateDir: config.paths.stateDir,
      globalSkillsDir: config.paths.globalSkillsDir,
      maxAttempts: config.tasks.maxAttempts,
      workingDirFallback: process.cwd(),
    });
    return await runTwoPhase({
      sourceLine: `Source: ${sourceDir}\n`,
      selectedLine: `Selected: ${options.join(", ")}\n\n`,
      dryRun,
      yes,
      run: async (execute) =>
        groupImportReport(
          await importer.run({ options, execute, overwrite, limit }),
          { stateDir: config.paths.stateDir, execute },
        ),
    });
  } finally {
    sessionStore.close();
    taskStore.close();
    memoryStore.close();
  }
}
