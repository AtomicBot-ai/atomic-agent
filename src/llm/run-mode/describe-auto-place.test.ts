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
  workersPinned: true,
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
    const line = describeAutoPlace({ ...fusion, autoPlace: { target: { providerId: "or-cloud", model: "claude-sonnet" } } });
    expect(line).toContain("goes to or-cloud (claude-sonnet);");
    expect(line).toContain("no turn spend cap is set, so tasks stay local");
  });

  it("a target with no model keeps tasks local and says so, not \"goes to\"", () => {
    const line = describeAutoPlace({
      ...fusion,
      turnBudgetUsd: 1,
      autoPlace: { target: { providerId: "or-cloud", model: null } },
    });
    expect(line).toBe("Auto place: on, but tasks stay local: or-cloud has no model set (pick one in Manage › LLM)");
    expect(line).not.toContain("goes to");
  });

  it("a target whose model has no known price keeps tasks local and says so", () => {
    const rm: ResolvedRunMode = {
      ...fusion,
      turnBudgetUsd: 1,
      autoPlace: { target: { providerId: "or-cloud", model: "mystery-1" } },
    };
    const line = describeAutoPlace(rm, () => false);
    expect(line).toContain("tasks stay local: mystery-1 on or-cloud has no known price");
    expect(line).not.toContain("goes to");
    expect(describeAutoPlace(rm, () => true)).toContain("goes to or-cloud (mystery-1)");
  });

  it("without a target, says nobody is guessed: you are asked", () => {
    const line = describeAutoPlace({ ...fusion, turnBudgetUsd: 1, autoPlace: { target: null } });
    expect(line).toContain("no cloud model is set for it (/runmode autoplace on <provider>), so you are asked");
  });

  it("says nothing outside Fusion", () => {
    expect(describeAutoPlace({ ...fusion, effective: "cloud" })).toBeNull();
  });
});
