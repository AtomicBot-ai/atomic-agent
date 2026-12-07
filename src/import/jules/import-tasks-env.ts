import { join } from "node:path";

import { setDotenvKey } from "../../config/dotenv-writer.js";
import {
  resolveScheduledFor,
  TASK_USER_MESSAGE_MAX_LENGTH,
  type TaskCreateInput,
  type TaskStore,
} from "../../tasks/index.js";
import { readDotenvValue } from "../dotenv-read.js";
import type { ImportItemResult } from "../import-report.js";
import type { JulesEnvVar, JulesScheduledTask } from "./jules-account-files.js";
import { envNameRefusal } from "./env-names.js";
import type { JulesOptionId } from "./import-options.js";

type Item = ImportItemResult<JulesOptionId>;

export interface TaskImportInput {
  tasks: readonly JulesScheduledTask[];
  taskStore: Pick<TaskStore, "list" | "create">;
  maxAttempts: number;
  execute: boolean;
  overwrite: boolean;
  now: number;
}

/**
 * Jules scheduled tasks as durable tasks. They arrive paused: Jules ran
 * them in a cloud VM against a repo, here they would run on this
 * computer, so the person reads each one and starts it. A schedule the
 * tolerant parser did not recognise still brings the prompt over, as a
 * paused task with no schedule, and says so.
 */
export function importScheduledTasks(input: TaskImportInput): Item[] {
  const items: Item[] = [];
  const existing = input.taskStore.list({ limit: 10_000 });
  for (const task of input.tasks) {
    const base: Item = { kind: "cron", source: task.id, status: "migrated" };
    if (!task.enabled) {
      items.push({ ...base, status: "skipped", reason: "disabled in Jules" });
      continue;
    }
    if (!task.prompt) {
      items.push({ ...base, status: "skipped", reason: "empty prompt" });
      continue;
    }
    const repoLine = task.repo ? `\n\n(Jules scheduled task for repo ${task.repo}.)` : "";
    const userMessage = `${task.prompt}${repoLine}`.slice(0, TASK_USER_MESSAGE_MAX_LENGTH);
    const s = task.schedule;
    let unreadable = s.kind === "unknown";
    const created: TaskCreateInput = {
      sessionId: null,
      userMessage,
      origin: "cli",
      triggerSource: "user",
      maxAttempts: input.maxAttempts,
      startPaused: true,
      schedule:
        s.kind === "cron"
          ? { kind: "cron", expression: s.expression, ...(s.tz ? { tz: s.tz } : {}) }
          : s.kind === "interval"
            ? { kind: "interval", everyMs: Math.round(s.minutes * 60_000) }
            : null,
    };
    if (created.schedule) {
      try {
        resolveScheduledFor(created.schedule, input.now);
      } catch {
        unreadable = true;
        created.schedule = null;
      }
    }
    const duplicate = existing.some(
      (t) =>
        t.userMessage === userMessage &&
        (t.schedule?.kind ?? null) === (created.schedule?.kind ?? null),
    );
    // Even with --overwrite (which a skill conflict may call for): a
    // second copy of a scheduled task would run twice.
    if (duplicate) {
      items.push({ ...base, status: "skipped", reason: "task already exists" });
      continue;
    }
    const notes = [
      "paused: start it after checking",
      ...(s.kind === "cron" && s.note && !unreadable ? [s.note] : []),
      ...(unreadable ? ["schedule not recognised, set it by hand"] : []),
    ];
    let destination: string | undefined;
    if (input.execute) destination = input.taskStore.create(created, input.now).id;
    items.push({
      ...base,
      ...(destination !== undefined ? { destination } : {}),
      reason: notes.join("; "),
    });
  }
  return items;
}

/**
 * Environment variables, by name only. Without `copy` (no
 * `--migrate-secrets`) every name is listed as skipped so the person
 * sees what the export holds before choosing to copy it. A value never
 * enters a report line.
 */
export function importEnvVariables(input: {
  vars: readonly JulesEnvVar[];
  stateDir: string;
  copy: boolean;
  execute: boolean;
  overwrite: boolean;
}): Item[] {
  const byName = new Map<string, JulesEnvVar[]>();
  for (const v of input.vars) byName.set(v.name, [...(byName.get(v.name) ?? []), v]);
  const envPath = join(input.stateDir, ".env");
  const items: Item[] = [];
  for (const [name, defs] of byName) {
    const base: Item = { kind: "secrets", source: name, destination: name, status: "migrated" };
    const refusal = envNameRefusal(name);
    if (refusal) {
      items.push({ ...base, status: "skipped", reason: refusal });
      continue;
    }
    if (!input.copy) {
      items.push({ ...base, status: "skipped", reason: "not copied; turn on environment variables (--migrate-secrets)" });
      continue;
    }
    const values = new Set(defs.map((d) => d.value));
    if (values.size > 1) {
      const repos = defs.map((d) => d.repo ?? "?").join(", ");
      items.push({ ...base, status: "conflict", reason: `set differently per repo (${repos}); copy the one you need by hand` });
      continue;
    }
    const value = defs[0]!.value;
    // .env is line-based: a multi-line value (a PEM key, JSON) would spill
    // into extra lines, and one of them could read as a variable of its own.
    if (/[\r\n]/.test(value)) {
      items.push({ ...base, status: "skipped", reason: "multi-line value; copy it by hand" });
      continue;
    }
    const current = readDotenvValue(envPath, name);
    if (current === value) {
      items.push({ ...base, status: "skipped", reason: "already set" });
      continue;
    }
    if (current !== undefined && !input.overwrite) {
      items.push({ ...base, status: "conflict", reason: "already set to another value; use --overwrite" });
      continue;
    }
    if (input.execute) {
      try {
        setDotenvKey(input.stateDir, name, value);
      } catch (err) {
        // The writer's message names the key, never the value.
        items.push({ ...base, status: "error", reason: err instanceof Error ? err.message : String(err) });
        continue;
      }
    }
    items.push({ ...base, ...(current !== undefined ? { reason: "overwritten" } : {}) });
  }
  return items;
}
