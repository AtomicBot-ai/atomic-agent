import { describe, expect, it } from "vitest";

import {
  describeRepeatSchedule,
  isRepeatCadence,
  isRepeatHour,
  stepRepeatHour,
  repeatCadenceCron,
  repeatCadenceLabel,
  stepRepeatCadence,
  suggestRepeatCadence,
} from "./repeat-cadence.js";

describe("repeat cadence (ATO-4569)", () => {
  it("maps each cadence to a 09:00 cron line by default", () => {
    expect(repeatCadenceCron("daily")).toBe("0 9 * * *");
    expect(repeatCadenceCron("weekdays")).toBe("0 9 * * 1-5");
    expect(repeatCadenceCron("weekly")).toBe("0 9 * * 1");
    expect(repeatCadenceLabel("weekly")).toBe("every Monday");
  });

  it("puts the chosen hour in the cron line, with no time zone (local, like tasks.cron)", () => {
    expect(repeatCadenceCron("weekdays", 7)).toBe("0 7 * * 1-5");
    expect(repeatCadenceCron("daily", 0)).toBe("0 0 * * *");
    expect(repeatCadenceCron("weekly", 23)).toBe("0 23 * * 1");
    // A bad hour never reaches the scheduler.
    expect(repeatCadenceCron("daily", 24)).toBe("0 9 * * *");
    expect(repeatCadenceCron("daily", 7.5)).toBe("0 9 * * *");
    expect(describeRepeatSchedule("weekdays", 7)).toBe("every weekday at 07:00");
  });

  it("steps the hour round midnight and checks it", () => {
    expect(stepRepeatHour(23, 1)).toBe(0);
    expect(stepRepeatHour(0, -1)).toBe(23);
    expect(stepRepeatHour(9, 1)).toBe(10);
    expect(isRepeatHour(0)).toBe(true);
    expect(isRepeatHour(24)).toBe(false);
    expect(isRepeatHour("9")).toBe(false);
  });

  it("suggests from the request's own words", () => {
    expect(suggestRepeatCadence("Summarize my inbox")).toBe("daily");
    expect(suggestRepeatCadence("Write the weekly report")).toBe("weekly");
    expect(suggestRepeatCadence("Check CI on workdays")).toBe("weekdays");
    expect(suggestRepeatCadence("Сделай отчёт за неделю")).toBe("weekly");
    expect(suggestRepeatCadence("проверяй почту по будням")).toBe("weekdays");
  });

  it("steps through the three and wraps", () => {
    expect(stepRepeatCadence("daily", 1)).toBe("weekdays");
    expect(stepRepeatCadence("weekly", 1)).toBe("daily");
    expect(stepRepeatCadence("daily", -1)).toBe("weekly");
  });

  it("accepts only the three names", () => {
    expect(isRepeatCadence("weekdays")).toBe(true);
    expect(isRepeatCadence("hourly")).toBe(false);
    expect(isRepeatCadence(3)).toBe(false);
  });
});
