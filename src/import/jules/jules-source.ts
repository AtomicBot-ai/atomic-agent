import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  asRecord,
  parseEnvVariables,
  parseScheduledTasks,
  str,
  type JulesEnvVar,
  type JulesScheduledTask,
} from "./jules-account-files.js";

/**
 * Read-only view of the folder Google Jules' export script writes
 * (changelog 29.10.2026, "Jules Turndown"):
 *
 *   user-settings.json  env-variables.json  scheduled-tasks.json
 *   sources.json  sessions.json
 *   repos/<repo>/memories.json | memories.md | setup.sh | test-command.txt
 *   sessions/<taskId>/session.json | activities.json | patch-N.diff | summary.md
 *
 * The repo and session files are documented by the script itself; the
 * three account files are raw API envelopes whose inner keys Google never
 * documented, so they go through the tolerant parsers in
 * `jules-account-files.ts`.
 */
export interface JulesRepo {
  /** Folder name under `repos/` (the script's `safe(sourceId)`). */
  key: string;
  /** Non-archived memory facts, in file order. */
  memories: string[];
  setupScript: string | null;
  testCommand: string | null;
}

export interface JulesSessionMeta {
  id: string;
  createdAtMs: number;
}

export interface JulesSession {
  id: string;
  title: string;
  /** The task's prompt (`description`). */
  prompt: string;
  repo: string | null;
  status: string | null;
  createdAtMs: number;
  completedAtMs: number;
  /** The export's own `summary.md`, when written. */
  summaryMd: string | null;
}

/** Whether `dir` looks like a Jules export (any file the importer reads). */
export function julesExportPresent(dir: string): boolean {
  return [
    "sessions.json",
    "sessions",
    "repos",
    "scheduled-tasks.json",
    "env-variables.json",
  ].some((name) => existsSync(join(dir, name)));
}

export class JulesSource {
  constructor(readonly dir: string) {}

  exists(): boolean {
    return julesExportPresent(this.dir);
  }

  reposDir(): string {
    return join(this.dir, "repos");
  }

  sessionsDir(): string {
    return join(this.dir, "sessions");
  }

  listRepos(): JulesRepo[] {
    return listDirs(this.reposDir()).map((key) => {
      const root = join(this.reposDir(), key);
      return {
        key,
        memories: readMemories(root),
        setupScript: readNonEmpty(join(root, "setup.sh")),
        testCommand: readNonEmpty(join(root, "test-command.txt"))?.trim() ?? null,
      };
    });
  }

  scheduledTasksFile(): string {
    return join(this.dir, "scheduled-tasks.json");
  }

  /** `null` when the file is absent; throws on unreadable JSON. */
  readScheduledTasks(): JulesScheduledTask[] | null {
    const raw = readJson(this.scheduledTasksFile());
    return raw === undefined ? null : parseScheduledTasks(raw);
  }

  envFile(): string {
    return join(this.dir, "env-variables.json");
  }

  /** `null` when the file is absent; throws on unreadable JSON. Values stay in memory only. */
  readEnvVariables(): JulesEnvVar[] | null {
    const raw = readJson(this.envFile());
    return raw === undefined ? null : parseEnvVariables(raw);
  }

  /** Sessions newest first: `sessions/<id>/session.json`, dated from `sessions.json` when present. */
  listSessions(): JulesSessionMeta[] {
    const created = new Map<string, number>();
    const index = safeJson(join(this.dir, "sessions.json"));
    if (Array.isArray(index)) {
      for (const item of index) {
        const rec = asRecord(item);
        const id = str(rec?.id);
        if (id) created.set(id, toMs(rec?.createdAt));
      }
    }
    return listDirs(this.sessionsDir())
      .filter((id) => existsSync(join(this.sessionsDir(), id, "session.json")))
      .map((id) => ({ id, createdAtMs: created.get(id) ?? 0 }))
      .sort((a, b) => b.createdAtMs - a.createdAtMs || a.id.localeCompare(b.id));
  }

  readSession(meta: JulesSessionMeta): JulesSession {
    const root = join(this.sessionsDir(), meta.id);
    const task = asRecord(readJson(join(root, "session.json"))) ?? {};
    const createdAtMs = toMs(task.createdAt) || meta.createdAtMs;
    return {
      id: meta.id,
      title: str(task.title) ?? "",
      prompt: str(task.description) ?? "",
      repo: str(task.sourceId)?.replace(/^sources\//, "") ?? null,
      status: str(task.taskStatus) ?? null,
      createdAtMs,
      completedAtMs: toMs(task.completedAt) || createdAtMs,
      summaryMd: readNonEmpty(join(root, "summary.md")),
    };
  }
}

/** `memories.json` (text in `Fact` / `fact` / `content`, `archived` dropped), else `memories.md` bullets. */
function readMemories(root: string): string[] {
  const json = safeJson(join(root, "memories.json"));
  // Falls through to memories.md when the JSON names its text by an unguessed key.
  if (Array.isArray(json) && json.length > 0) {
    const out: string[] = [];
    for (const item of json) {
      const rec = asRecord(item);
      if (!rec || rec.archived === true) continue;
      const fact = str(rec.Fact) ?? str(rec.fact) ?? str(rec.content);
      if (fact?.trim()) out.push(fact.trim());
    }
    if (out.length > 0 || json.every((m) => asRecord(m)?.archived === true)) return out;
  }
  const md = readNonEmpty(join(root, "memories.md"));
  if (!md) return [];
  return md
    .split("\n")
    .filter((line) => /^\s*[-*]\s+/.test(line))
    .map((line) => line.replace(/^\s*[-*]\s+/, "").trim())
    .filter((line) => line.length > 0);
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function readNonEmpty(file: string): string | null {
  try {
    if (!statSync(file).isFile()) return null;
    const text = readFileSync(file, "utf8");
    return text.trim().length > 0 ? text : null;
  } catch {
    return null;
  }
}

/** `undefined` when the file is absent; throws when it is not JSON. */
function readJson(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    // Not the parser's message: it quotes the text around the error, and
    // env-variables.json holds secret values.
    throw new Error(`${file} is not valid JSON`);
  }
}

function safeJson(file: string): unknown {
  try {
    return readJson(file);
  } catch {
    return undefined;
  }
}

/** RFC 3339 string, epoch ms/seconds, or a protobuf `{seconds}` timestamp. */
export function toMs(value: unknown): number {
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  const rec = asRecord(value);
  if (rec && (typeof rec.seconds === "number" || typeof rec.seconds === "string")) {
    return Number(rec.seconds) * 1000;
  }
  return 0;
}
