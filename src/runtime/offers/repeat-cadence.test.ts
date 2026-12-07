import { describe, expect, it } from "vitest";

import {
  isRepeatCadence,
  repeatCadenceCron,
  repeatCadenceLabel,
  stepRepeatCadence,
  suggestRepeatCadence,
} from "./repeat-cadence.js";

describe("repeat cadence (ATO-4569)", () => {
  it("maps each cadence to a 09:00 cron line", () => {
    expect(repeatCadenceCron("daily")).toBe("0 9 * * *");
    expect(repeatCadenceCron("weekdays")).toBe("0 9 * * 1-5");
    expect(repeatCadenceCron("weekly")).toBe("0 9 * * 1");
    expect(repeatCadenceLabel("weekly")).toBe("every Monday morning");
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
