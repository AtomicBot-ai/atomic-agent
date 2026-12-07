/**
 * Tolerant readers for the two Jules account files whose inner shape
 * Google never documented: `scheduled-tasks.json` and
 * `env-variables.json` are the raw `ListScheduledTasks` /
 * `ListEnvironmentVariables` responses. Every key name tried below is a
 * guess (protobuf JSON camelCase first); a task whose schedule matches
 * none of them is reported with a reason instead of being invented.
 */
export type JulesScheduleShape =
  | { kind: "cron"; expression: string; tz?: string; note?: string }
  | { kind: "interval"; minutes: number }
  | { kind: "unknown"; raw: string };

export interface JulesScheduledTask {
  id: string;
  prompt: string;
  repo: string | null;
  enabled: boolean;
  schedule: JulesScheduleShape;
}

export interface JulesEnvVar {
  name: string;
  value: string;
  repo: string | null;
}

const LIST_KEYS = ["scheduledTasks", "tasks", "scheduled_tasks", "items", "results"];
const ENV_LIST_KEYS = ["environmentVariables", "envVariables", "envVars", "variables", "items"];
const DAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];

export function parseScheduledTasks(raw: unknown): JulesScheduledTask[] {
  return findList(raw, LIST_KEYS).flatMap((item, index) => {
    const t = asRecord(item);
    if (!t) return [];
    const nested = asRecord(t.schedule) ?? {};
    const state = `${str(t.state) ?? ""} ${str(t.status) ?? ""}`.toUpperCase();
    return [
      {
        id: lastSegment(pick(t, ["id", "name", "taskId", "scheduledTaskId"])) ?? `task-${index + 1}`,
        prompt: (pick(t, ["prompt", "description", "instruction", "instructions", "query", "title"]) ?? "").trim(),
        repo: repoOf(t),
        enabled: t.enabled !== false && t.paused !== true && !/PAUSED|DISABLED|DELETED/.test(state),
        schedule: readSchedule({ ...nested, ...t }, item),
      },
    ];
  });
}

export function parseEnvVariables(raw: unknown, repo: string | null = null): JulesEnvVar[] {
  const rec = asRecord(raw);
  // A flat `{ NAME: "value" }` map: upper-case keys only, so an envelope
  // such as `{ "nextPageToken": "" }` is not read as variables.
  if (
    rec &&
    Object.keys(rec).length > 0 &&
    Object.entries(rec).every(([k, v]) => /^[A-Z_][A-Z0-9_]*$/.test(k) && typeof v === "string")
  ) {
    return Object.entries(rec).map(([name, value]) => ({ name, value: value as string, repo }));
  }
  const out: JulesEnvVar[] = [];
  for (const item of findList(raw, ENV_LIST_KEYS)) {
    const v = asRecord(item);
    if (!v) continue;
    const own = repoOf(v) ?? repo;
    // A per-repo group: `{ sourceId, variables: [...] }`.
    if (ENV_LIST_KEYS.some((k) => Array.isArray(v[k]))) {
      out.push(...parseEnvVariables(v, own));
      continue;
    }
    const resource = pick(v, ["name", "key", "variableName", "envName"]);
    const name = lastSegment(resource);
    // `sources/<repo>/environmentVariables/<NAME>` carries its repo.
    const fromName = /^sources\/(.+)\/environmentVariables\/[^/]+$/.exec(resource ?? "")?.[1];
    const value = pick(v, ["value", "secretValue", "plainValue", "stringValue"]);
    if (name && value !== undefined) out.push({ name, value, repo: own ?? fromName ?? null });
  }
  return out;
}

function readSchedule(t: Record<string, unknown>, original: unknown): JulesScheduleShape {
  const tz = pick(t, ["timeZone", "timezone", "tz"]);
  const cron =
    pick(t, ["cron", "cronExpression", "cronSchedule", "crontab"]) ??
    (typeof t.schedule === "string" && looksLikeCron(t.schedule) ? t.schedule : undefined);
  if (cron && looksLikeCron(cron)) {
    return { kind: "cron", expression: cron.trim(), ...(tz ? { tz } : {}) };
  }
  const minutes = num(t.intervalMinutes) ?? num(t.everyMinutes);
  if (minutes !== undefined && minutes > 0) return { kind: "interval", minutes };

  const freq = (pick(t, ["frequency", "cadence", "recurrence", "repeat"]) ??
    (typeof t.schedule === "string" ? t.schedule : ""))
    .toUpperCase()
    .replace(/^(FREQUENCY|CADENCE|RECURRENCE)_/, "");
  if (!/^(HOURLY|DAILY|WEEKDAYS|WEEKLY|MONTHLY)$/.test(freq)) {
    return { kind: "unknown", raw: JSON.stringify(original).slice(0, 200) };
  }
  if (freq === "HOURLY") return { kind: "interval", minutes: 60 };
  const time = readTime(t);
  const at = time ?? { h: 9, m: 0 };
  const note = time ? undefined : "time of day not in the export; set to 09:00";
  const dow = readDays(t.dayOfWeek ?? t.daysOfWeek ?? t.weekday) ?? "1";
  const dom = num(t.dayOfMonth) ?? 1;
  const expression =
    freq === "DAILY" ? `${at.m} ${at.h} * * *`
    : freq === "WEEKDAYS" ? `${at.m} ${at.h} * * 1-5`
    : freq === "WEEKLY" ? `${at.m} ${at.h} * * ${dow}`
    : `${at.m} ${at.h} ${dom} * *`;
  return { kind: "cron", expression, ...(tz ? { tz } : {}), ...(note ? { note } : {}) };
}

function readTime(t: Record<string, unknown>): { h: number; m: number } | null {
  const tod = t.timeOfDay ?? t.time ?? t.runTime;
  if (typeof tod === "string") {
    const m = /^(\d{1,2}):(\d{2})/.exec(tod.trim());
    if (m) return clampTime(Number(m[1]), Number(m[2]));
  }
  const rec = asRecord(tod);
  if (rec && (rec.hours !== undefined || rec.minutes !== undefined)) {
    return clampTime(num(rec.hours) ?? 0, num(rec.minutes) ?? 0);
  }
  if (num(t.hour) !== undefined) return clampTime(num(t.hour)!, num(t.minute) ?? 0);
  return null;
}

function clampTime(h: number, m: number): { h: number; m: number } | null {
  return h >= 0 && h < 24 && m >= 0 && m < 60 ? { h: Math.floor(h), m: Math.floor(m) } : null;
}

/** Every listed weekday as a cron day field (`5`, `1,3,5`), or undefined. */
function readDays(value: unknown): string | undefined {
  const days = (Array.isArray(value) ? value : [value]).flatMap((v) => {
    if (typeof v === "number" && v >= 0 && v <= 7) return [v % 7];
    if (typeof v !== "string") return [];
    const idx = DAYS.findIndex((d) => v.toUpperCase().replace(/^DAY_OF_WEEK_/, "").startsWith(d.slice(0, 3)));
    return idx >= 0 ? [idx] : [];
  });
  return days.length > 0 ? [...new Set(days)].sort((a, b) => a - b).join(",") : undefined;
}

function looksLikeCron(value: string): boolean {
  return /^\S+(\s+\S+){4}$/.test(value.trim()) && /^[\d*,\-/A-Za-z\s?]+$/.test(value);
}

function repoOf(t: Record<string, unknown>): string | null {
  const source = asRecord(t.source);
  const raw = pick(t, ["sourceId", "repo", "repository", "source"]) ?? str(source?.name) ?? str(source?.id);
  return raw ? raw.replace(/^sources\//, "") : null;
}

/** The array a response envelope carries: the value itself, a known key, or its only array of objects. */
function findList(raw: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  const rec = asRecord(raw);
  if (!rec) return [];
  for (const key of keys) if (Array.isArray(rec[key])) return rec[key] as unknown[];
  const arrays = Object.values(rec).filter(
    (v): v is unknown[] => Array.isArray(v) && v.some((x) => asRecord(x) !== null),
  );
  return arrays.length === 1 ? arrays[0]! : [];
}

function pick(rec: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return undefined;
}

function lastSegment(value: string | undefined): string | undefined {
  return value?.split("/").pop() || undefined;
}

function num(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
