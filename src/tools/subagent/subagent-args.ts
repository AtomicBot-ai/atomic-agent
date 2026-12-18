import { parseDelegateArgs, type DelegateTask } from "../fusion/delegate-args.js";
import { SUBAGENT_MAX_CHILDREN_PER_CALL } from "./subagent-limits.js";
import type { SubagentModelPick } from "./subagent-model.js";

/**
 * `subagent.run` args (ATO-1670): `{ tasks: [{ id, instructions, title?,
 * profile?, deliverable?, files?, model?, provider? }] }`. `model` and
 * `provider` pick another connected model for that task (ATO-4179); they
 * are checked against the configured providers by the tool. The tasks
 * go through `parseDelegateArgs`, the parser `fusion.delegate` uses, so a task is held to the same
 * checks (unique ids, brief length); on top of that only the keys this
 * tool teaches are accepted, and at most
 * `SUBAGENT_MAX_CHILDREN_PER_CALL` tasks per call.
 */
const TOP_KEYS: ReadonlySet<string> = new Set(["tasks"]);
const TASK_KEYS: ReadonlySet<string> = new Set([
  "id",
  "title",
  "instructions",
  "profile",
  "deliverable",
  "files",
  "model",
  "provider",
]);

/**
 * `tasks` as the parser will read it: a JSON string becomes what it
 * parses to, exactly as `parseDelegateArgs` reads one, so the key check
 * below sees the same array the parser does.
 */
function readTasks(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export type ParsedSubagentArgs =
  | {
      ok: true;
      tasks: DelegateTask[];
      /** Tasks that named a `model` or `provider`, by id (ATO-4179). */
      modelPicks: Map<string, SubagentModelPick>;
    }
  | { ok: false; error: string };

export function parseSubagentArgs(
  raw: Record<string, unknown>,
): ParsedSubagentArgs {
  const problems: string[] = [];
  const extraTop = Object.keys(raw).filter((k) => !TOP_KEYS.has(k));
  if (extraTop.length > 0) {
    problems.push(
      `unknown argument${extraTop.length === 1 ? "" : "s"} ${extraTop.join(", ")}; the only argument is tasks`,
    );
  }
  const tasks = readTasks(raw.tasks);
  const providers = new Map<number, string>();
  if (Array.isArray(tasks)) {
    if (tasks.length > SUBAGENT_MAX_CHILDREN_PER_CALL) {
      return overCallCap(tasks.length);
    }
    tasks.forEach((entry: unknown, i) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return;
      const extra = Object.keys(entry as Record<string, unknown>).filter((k) => !TASK_KEYS.has(k));
      if (extra.length > 0) {
        problems.push(
          `tasks[${i}] has unknown key${extra.length === 1 ? "" : "s"} ${extra.join(", ")}; a task takes id, instructions, title, profile, deliverable, files, model, provider`,
        );
      }
      const provider = (entry as Record<string, unknown>).provider;
      if (provider === undefined || provider === null) return;
      if (typeof provider !== "string" || provider.trim() === "") {
        problems.push(`tasks[${i}].provider must be a non-empty string (a configured provider id)`);
      } else {
        providers.set(i, provider.trim());
      }
    });
  }
  const parsed = parseDelegateArgs({ tasks });
  if (!parsed.ok) {
    return {
      ok: false,
      error:
        problems.length === 0
          ? parsed.error
          : `${parsed.error}; ${problems.join("; ")}`,
    };
  }
  if (problems.length > 0) {
    return { ok: false, error: `validation: ${problems.join("; ")}` };
  }
  const modelPicks = new Map<string, SubagentModelPick>();
  parsed.tasks.forEach((task, i) => {
    const provider = providers.get(i);
    if (task.model === undefined && provider === undefined) return;
    modelPicks.set(task.id, {
      ...(task.model === undefined ? {} : { model: task.model }),
      ...(provider === undefined ? {} : { provider }),
    });
  });
  return { ok: true, tasks: parsed.tasks, modelPicks };
}

function overCallCap(count: number): ParsedSubagentArgs {
  return {
    ok: false,
    error: `validation: tasks has ${count} entries; at most ${SUBAGENT_MAX_CHILDREN_PER_CALL} subagents per call. Send fewer, larger tasks, or call again after these report back.`,
  };
}
