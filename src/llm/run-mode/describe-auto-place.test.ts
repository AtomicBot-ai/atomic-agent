import { describe, expect, it } from "vitest";

import { describeAutoPlace } from "./describe-auto-place.js";
import type { ResolvedRunMode } from "./resolve-run-mode.js";

const fusion: ResolvedRunMode = {
  stored: "fusion",
  effective: "fusion",
  orchestratorProviderId: "openrouter",
  orchestratorModel: "sonnet",
  workerProviderId: "local-llama",
  workerModel: "qwen",
  workers: 2,
  workerMaxSteps: 40,
  workerTimeoutMs: 600_000,
  primaryProviderId: "openrouter",
  degraded: null,
};

describe("describeAutoPlace (ATO-2817, ATO-1591)", () => {
  it("says off when the flag is off", () => {
    expect(describeAutoPlace(fusion)).toBe("Auto place: off");
  });

  it("says where a big task goes and that the turn cap bounds it", () => {
    const line = describeAutoPlace({
      ...fusion,
      turnBudgetUsd: 1,
      autoPlace: { target: { providerId: "or-cloud", model: "claude-sonnet" } },
    });
    expect(line).toBe(
      "Auto place: on. A task that would overrun its time limit at the measured local speed goes to or-cloud (claude-sonnet), within the $1 turn spend cap",
    );
  });

  it("without a spend cap, says tasks stay local", () => {
    const line = describeAutoPlace({ ...fusion, autoPlace: { target: { providerId: "or-cloud", model: null } } });
    expect(line).toContain("goes to or-cloud;");
    expect(line).toContain("no turn spend cap is set, so tasks stay local");
  });

  it("without a target, says nobody is guessed: you are asked", () => {
    const line = describeAutoPlace({ ...fusion, turnBudgetUsd: 1, autoPlace: { target: null } });
    expect(line).toContain("no cloud model is set for it (/runmode autoplace on <provider>), so you are asked");
  });

  it("says nothing outside Fusion", () => {
    expect(describeAutoPlace({ ...fusion, effective: "cloud" })).toBeNull();
  });
});
