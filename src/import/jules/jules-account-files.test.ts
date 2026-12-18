import { describe, expect, it } from "vitest";

import { parseEnvVariables, parseScheduledTasks } from "./jules-account-files.js";
import { envNameRefusal } from "./env-names.js";
import { resolveJulesOptions } from "./import-options.js";

describe("parseScheduledTasks", () => {
  it("reads an envelope with frequency, time of day, weekday and time zone", () => {
    const tasks = parseScheduledTasks({
      scheduledTasks: [
        {
          name: "scheduledTasks/a",
          sourceId: "sources/github/acme/web",
          prompt: "bump deps",
          frequency: "FREQUENCY_DAILY",
          timeOfDay: { hours: 7, minutes: 30 },
          timeZone: "Europe/Berlin",
        },
        { id: "b", description: "flaky tests", cadence: "WEEKLY", dayOfWeek: "FRIDAY", timeOfDay: "18:05" },
      ],
    });
    expect(tasks).toEqual([
      {
        id: "a",
        prompt: "bump deps",
        repo: "github/acme/web",
        enabled: true,
        schedule: { kind: "cron", expression: "30 7 * * *", tz: "Europe/Berlin" },
      },
      {
        id: "b",
        prompt: "flaky tests",
        repo: null,
        enabled: true,
        schedule: { kind: "cron", expression: "5 18 * * 5" },
      },
    ]);
  });

  it("keeps a cron string, an interval and hourly runs", () => {
    const [cron, every, hourly] = parseScheduledTasks([
      { prompt: "x", cron: "0 3 * * 1" },
      { prompt: "y", intervalMinutes: 45 },
      { prompt: "z", frequency: "HOURLY" },
    ]);
    expect(cron!.schedule).toEqual({ kind: "cron", expression: "0 3 * * 1" });
    expect(every!.schedule).toEqual({ kind: "interval", minutes: 45 });
    expect(hourly!.schedule).toEqual({ kind: "interval", minutes: 60 });
  });

  it("keeps every weekday of a multi-day weekly task", () => {
    const [task] = parseScheduledTasks([
      { prompt: "x", frequency: "WEEKLY", daysOfWeek: ["FRIDAY", "MONDAY", "WEDNESDAY"], timeOfDay: "08:00" },
    ]);
    expect(task!.schedule).toEqual({ kind: "cron", expression: "0 8 * * 1,3,5" });
  });

  it("defaults a missing time to 09:00 and says so", () => {
    const [task] = parseScheduledTasks([{ prompt: "x", frequency: "WEEKDAYS" }]);
    expect(task!.schedule).toEqual({
      kind: "cron",
      expression: "0 9 * * 1-5",
      note: "time of day not in the export; set to 09:00",
    });
  });

  it("marks paused or disabled tasks and an unrecognised schedule", () => {
    const tasks = parseScheduledTasks([
      { prompt: "a", frequency: "DAILY", state: "PAUSED" },
      { prompt: "b", frequency: "DAILY", enabled: false },
      { prompt: "c", rrule: "FREQ=MONTHLY" },
    ]);
    expect(tasks.map((t) => t.enabled)).toEqual([false, false, true]);
    expect(tasks[2]!.schedule.kind).toBe("unknown");
  });

  it("reads an empty response as no tasks", () => {
    expect(parseScheduledTasks({})).toEqual([]);
    expect(parseScheduledTasks(null)).toEqual([]);
  });
});

describe("parseEnvVariables", () => {
  it("reads resource names, flat maps and per-repo groups", () => {
    expect(
      parseEnvVariables({
        environmentVariables: [
          { name: "sources/github/a/environmentVariables/TOKEN", value: "v1" },
          { key: "PLAIN", value: "v2", sourceId: "sources/github/b" },
        ],
      }),
    ).toEqual([
      { name: "TOKEN", value: "v1", repo: "github/a" },
      { name: "PLAIN", value: "v2", repo: "github/b" },
    ]);
    expect(parseEnvVariables({ A: "1", B: "2" })).toHaveLength(2);
    expect(
      parseEnvVariables([{ sourceId: "sources/r", variables: [{ name: "X", value: "1" }] }]),
    ).toEqual([{ name: "X", value: "1", repo: "r" }]);
    expect(parseEnvVariables({})).toEqual([]);
    expect(parseEnvVariables({ nextPageToken: "" })).toEqual([]);
  });
});

describe("envNameRefusal", () => {
  it("refuses names that steer the runtime or this agent", () => {
    expect(envNameRefusal("STRIPE_KEY")).toBeNull();
    expect(envNameRefusal("NODE_OPTIONS")).not.toBeNull();
    expect(envNameRefusal("DYLD_INSERT_LIBRARIES")).not.toBeNull();
    expect(envNameRefusal("ATOMIC_AGENT_STATE_DIR")).not.toBeNull();
    expect(envNameRefusal("BAD-NAME")).not.toBeNull();
    expect(envNameRefusal("lowercase_name")).not.toBeNull();
  });
});

describe("resolveJulesOptions", () => {
  it("never selects secrets without the explicit flag", () => {
    expect(resolveJulesOptions()).toEqual(["memory", "skills", "cron", "sessions"]);
    expect(() => resolveJulesOptions({ include: ["secrets"] })).toThrow(/migrate-secrets/);
    expect(resolveJulesOptions({ exclude: ["sessions"], migrateSecrets: true })).toEqual([
      "memory",
      "skills",
      "cron",
      "secrets",
    ]);
  });
});
