/**
 * The three schedules the "Repeat this?" offer can create (ATO-4569):
 * every morning, every weekday morning, every Monday morning, all at
 * 09:00 local time. Kept to three on purpose; anything else the person
 * asks the agent for in plain words (`tasks.cron`).
 */
export const REPEAT_CADENCES = ["daily", "weekdays", "weekly"] as const;
export type RepeatCadence = (typeof REPEAT_CADENCES)[number];

const CRON: Record<RepeatCadence, string> = {
  daily: "0 9 * * *",
  weekdays: "0 9 * * 1-5",
  weekly: "0 9 * * 1",
};

const LABEL: Record<RepeatCadence, string> = {
  daily: "every morning",
  weekdays: "every weekday morning",
  weekly: "every Monday morning",
};

export function isRepeatCadence(value: unknown): value is RepeatCadence {
  return typeof value === "string" && (REPEAT_CADENCES as readonly string[]).includes(value);
}

/** The 5-field cron expression for `cadence`, in local time. */
export function repeatCadenceCron(cadence: RepeatCadence): string {
  return CRON[cadence];
}

/** Plain words for `cadence`: "every morning". */
export function repeatCadenceLabel(cadence: RepeatCadence): string {
  return LABEL[cadence];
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
