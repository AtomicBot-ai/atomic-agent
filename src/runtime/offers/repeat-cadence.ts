/**
 * The three schedules the "Repeat this?" offer can create (ATO-4569):
 * every day, every weekday, every Monday, at an hour the person picks
 * (09:00 unless they change it), in local time. Kept to three on purpose;
 * anything else the person asks the agent for in plain words
 * (`tasks.cron`).
 */
export const REPEAT_CADENCES = ["daily", "weekdays", "weekly"] as const;
export type RepeatCadence = (typeof REPEAT_CADENCES)[number];

/** The hour a repeat runs at unless the person picks another. */
export const DEFAULT_REPEAT_HOUR = 9;

const DAYS: Record<RepeatCadence, string> = {
  daily: "*",
  weekdays: "1-5",
  weekly: "1",
};

const LABEL: Record<RepeatCadence, string> = {
  daily: "every day",
  weekdays: "every weekday",
  weekly: "every Monday",
};

export function isRepeatCadence(value: unknown): value is RepeatCadence {
  return typeof value === "string" && (REPEAT_CADENCES as readonly string[]).includes(value);
}

/** A whole hour of the day, 0 to 23. */
export function isRepeatHour(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 23;
}

/**
 * The 5-field cron expression for `cadence` at `hour`:00. No time zone is
 * set, so the scheduler reads it in the machine's local time, exactly as
 * a `tasks.cron` call without `tz` does.
 */
export function repeatCadenceCron(cadence: RepeatCadence, hour: number = DEFAULT_REPEAT_HOUR): string {
  const h = isRepeatHour(hour) ? hour : DEFAULT_REPEAT_HOUR;
  return `0 ${h} * * ${DAYS[cadence]}`;
}

/** Plain words for `cadence`: "every weekday". */
export function repeatCadenceLabel(cadence: RepeatCadence): string {
  return LABEL[cadence];
}

/** "09:00". */
export function formatRepeatHour(hour: number): string {
  return `${String(isRepeatHour(hour) ? hour : DEFAULT_REPEAT_HOUR).padStart(2, "0")}:00`;
}

/** "every weekday at 09:00". */
export function describeRepeatSchedule(cadence: RepeatCadence, hour: number = DEFAULT_REPEAT_HOUR): string {
  return `${repeatCadenceLabel(cadence)} at ${formatRepeatHour(hour)}`;
}

/** The next hour, wrapping round midnight; `delta` is +1 or -1. */
export function stepRepeatHour(hour: number, delta: number): number {
  const h = isRepeatHour(hour) ? hour : DEFAULT_REPEAT_HOUR;
  return (((h + Math.sign(delta)) % 24) + 24) % 24;
}

/** The next cadence in the list, wrapping; `delta` is +1 or -1. */
export function stepRepeatCadence(cadence: RepeatCadence, delta: number): RepeatCadence {
  const i = REPEAT_CADENCES.indexOf(cadence);
  const n = REPEAT_CADENCES.length;
  return REPEAT_CADENCES[(((i + Math.sign(delta)) % n) + n) % n] ?? cadence;
}

const WEEKLY = /\b(week|weekly|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b|недел|понедельн|вторник|сред[уа]\b|четверг|пятниц|суббот|воскресен/i;
const WEEKDAYS = /\b(weekdays?|work ?days?|business days?)\b|будн|рабоч(ий|им|ие) д/i;

/**
 * The cadence the offer suggests first, from the request's own words:
 * "weekly report" reads as weekly, "on workdays" as weekdays, anything
 * else as every morning. The person can still pick another.
 */
export function suggestRepeatCadence(request: string): RepeatCadence {
  if (WEEKDAYS.test(request)) return "weekdays";
  if (WEEKLY.test(request)) return "weekly";
  return "daily";
}
