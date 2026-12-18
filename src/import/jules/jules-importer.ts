import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { MEMORY_CONTENT_MAX_LENGTH } from "../../memory/index.js";
import type { SessionStore } from "../../session/index.js";
import type { TaskStore } from "../../tasks/index.js";
import { installSkill } from "../../skills/skill-installer.js";
import type { ImportMemoryTarget } from "../claude-code/claude-code-importer.js";
import { namedGroupHint, withGroupHint } from "../grouping.js";
import { buildReport, type ImportItemResult, type ImportReport } from "../import-report.js";
import { reconcileImportedSession } from "../reconcile-session.js";
import { splitMemoryNote } from "../split-note.js";
import type { JulesOptionId } from "./import-options.js";
import { importEnvVariables, importScheduledTasks } from "./import-tasks-env.js";
import type { JulesSource } from "./jules-source.js";
import { mapJulesSession } from "./map-session.js";
import { buildSetupSkill, stageSetupSkill } from "./setup-skill.js";

/** Tag stamped on imported memory notes, for later retrieval/cleanup. */
export const JULES_MEMORY_TAG = "imported:jules";

type Item = ImportItemResult<JulesOptionId>;

export interface JulesImporterDeps {
  source: JulesSource;
  sessionStore: SessionStore;
  memoryStore: ImportMemoryTarget;
  taskStore: Pick<TaskStore, "list" | "create">;
  /** State dir whose `.env` receives copied environment variables. */
  stateDir: string;
  globalSkillsDir: string;
  maxAttempts: number;
  workingDirFallback: string;
  now?: () => number;
}

export interface JulesRunOptions {
  options: readonly JulesOptionId[];
  execute: boolean;
  overwrite: boolean;
  limit?: number;
}

/**
 * One-shot import of a Google Jules export folder. Same contract as the
 * other importers: each option contributes independently, unchanged
 * destinations skip on re-run, differing ones need `overwrite`, and
 * `execute: false` writes nothing.
 */
export class JulesImporter {
  constructor(private readonly deps: JulesImporterDeps) {}

  async run(options: JulesRunOptions): Promise<ImportReport<JulesOptionId>> {
    const items: Item[] = [];
    const selected = new Set(options.options);
    if (!this.deps.source.exists()) {
      items.push({
        kind: options.options[0] ?? "memory",
        status: "error",
        reason: `no Jules export at ${this.deps.source.dir} (run Google's export prompt first)`,
      });
      return buildReport(items, options.execute);
    }
    if (selected.has("memory")) this.importMemory(items, options);
    if (selected.has("skills")) await this.importSkills(items, options);
    if (selected.has("cron")) this.importCron(items, options);
    if (selected.has("sessions")) this.importSessions(items, options);
    // Listed even when not selected: the names come first, the copy only on --migrate-secrets.
    this.importSecrets(items, options, selected.has("secrets"));
    return buildReport(items, options.execute);
  }

  private importMemory(items: Item[], options: JulesRunOptions): void {
    const repos = this.deps.source.listRepos().filter((r) => r.memories.length > 0);
    if (repos.length === 0) {
      items.push({ kind: "memory", status: "skipped", reason: "no memories in the export" });
      return;
    }
    const existing = new Set(
      this.deps.memoryStore.list({ scope: "all", limit: 100_000 }).map((e) => e.content),
    );
    for (const repo of repos) {
      const chunks = repo.memories.flatMap((fact) =>
        splitMemoryNote(`Jules memory for ${repo.key}: ${fact}`, MEMORY_CONTENT_MAX_LENGTH),
      );
      const missing = chunks.filter((c) => !existing.has(c));
      const base: Item = { kind: "memory", source: `repos/${repo.key}`, status: "migrated" };
      if (missing.length === 0) {
        items.push({ ...base, status: "skipped", reason: "already imported" });
        continue;
      }
      try {
        if (options.execute) {
          for (const content of missing) {
            this.deps.memoryStore.store({ content, tags: [JULES_MEMORY_TAG], source: "user" });
            existing.add(content);
          }
        }
        items.push({ ...base, reason: `${missing.length} note(s)` });
      } catch (err) {
        items.push({ ...base, status: "error", reason: errorMessage(err) });
      }
    }
  }

  private async importSkills(items: Item[], options: JulesRunOptions): Promise<void> {
    const skills = this.deps.source.listRepos().flatMap((repo) => {
      const files = buildSetupSkill(repo);
      return files ? [{ repo, files }] : [];
    });
    if (skills.length === 0) {
      items.push({ kind: "skills", status: "skipped", reason: "no setup scripts in the export" });
      return;
    }
    for (const { repo, files } of skills) {
      const base: Item = {
        kind: "skills",
        source: `repos/${repo.key}/setup.sh`,
        destination: files.name,
        status: "migrated",
      };
      const target = join(this.deps.globalSkillsDir, files.name);
      const exists = existsSync(target);
      if (exists) {
        if (readOr(join(target, "SKILL.md")) === files.skillMd &&
            readOr(join(target, "scripts", "setup.sh")) === files.script) {
          items.push({ ...base, status: "skipped", reason: "already installed" });
          continue;
        }
        if (!options.overwrite) {
          items.push({ ...base, status: "conflict", reason: "skill exists with different content; use --overwrite" });
          continue;
        }
      }
      if (options.execute) {
        const staged = stageSetupSkill(files);
        try {
          await installSkill({
            sourceDir: staged,
            targetRoot: this.deps.globalSkillsDir,
            force: exists,
            verbatimSymlinks: true,
          });
        } catch (err) {
          items.push({ ...base, status: "error", reason: errorMessage(err) });
          continue;
        } finally {
          rmSync(dirname(staged), { recursive: true, force: true });
        }
      }
      items.push({ ...base, ...(exists ? { reason: "overwritten" } : {}) });
    }
  }

  private importCron(items: Item[], options: JulesRunOptions): void {
    let tasks;
    try {
      tasks = this.deps.source.readScheduledTasks();
    } catch (err) {
      items.push({ kind: "cron", status: "error", reason: errorMessage(err) });
      return;
    }
    if (!tasks || tasks.length === 0) {
      items.push({ kind: "cron", status: "skipped", reason: "no scheduled tasks in the export" });
      return;
    }
    items.push(
      ...importScheduledTasks({
        tasks,
        taskStore: this.deps.taskStore,
        maxAttempts: this.deps.maxAttempts,
        execute: options.execute,
        overwrite: options.overwrite,
        now: this.deps.now?.() ?? Date.now(),
      }),
    );
  }

  private importSessions(items: Item[], options: JulesRunOptions): void {
    let metas = this.deps.source.listSessions();
    if (metas.length === 0) {
      items.push({ kind: "sessions", status: "skipped", reason: "no sessions in the export" });
      return;
    }
    if (options.limit !== undefined && options.limit >= 0) metas = metas.slice(0, options.limit);
    for (const meta of metas) {
      try {
        const session = this.deps.source.readSession(meta);
        const mapped = mapJulesSession(session, this.deps.workingDirFallback);
        const outcome = reconcileImportedSession({
          existing: this.deps.sessionStore.load(mapped.id),
          mapped,
          execute: options.execute,
          overwrite: options.overwrite,
          save: (state) => this.deps.sessionStore.save(state),
        });
        const item: Item = {
          kind: "sessions",
          source: meta.id,
          destination: mapped.id,
          status: outcome.status,
          ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
        };
        const hint = session.repo
          ? namedGroupHint(`jules-repo:${session.repo.toLowerCase()}`, session.repo)
          : undefined;
        items.push(withGroupHint(item, hint));
      } catch (err) {
        items.push({ kind: "sessions", source: meta.id, status: "error", reason: errorMessage(err) });
      }
    }
  }

  private importSecrets(items: Item[], options: JulesRunOptions, copy: boolean): void {
    let vars;
    try {
      vars = this.deps.source.readEnvVariables();
    } catch (err) {
      // The source's parse error names the file, never its contents.
      if (copy) items.push({ kind: "secrets", status: "error", reason: errorMessage(err) });
      return;
    }
    if (!vars || vars.length === 0) {
      if (copy) items.push({ kind: "secrets", status: "skipped", reason: "no environment variables in the export" });
      return;
    }
    items.push(
      ...importEnvVariables({
        vars,
        stateDir: this.deps.stateDir,
        copy,
        execute: options.execute,
        overwrite: options.overwrite,
      }),
    );
  }
}

function readOr(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
