import { describe, expect, it } from "vitest";

import { formatTaskStoppedReply } from "./turn-finalization.js";

/**
 * ATO-2802: a `cost_ceiling` stop names the setting that actually set
 * the cap. A local-first turn's cloud ceiling comes from
 * `llm.fallback.localFirstMaxTurnUsd` / `localFirstMaxDayUsd`, not from
 * `agent.task.maxCostUsd`.
 */

function stopped(setting?: string): string {
  return formatTaskStoppedReply({
    cause: "cost_ceiling",
    stepsTaken: 3,
    stepCeiling: 1000,
    elapsedMs: 60_000,
    budget: { spentUsd: 0.5, ceilingUsd: 0.5, ...(setting !== undefined ? { setting } : {}) },
  });
}

describe("cost-ceiling stop names the cap that fired (ATO-2802)", () => {
  it("names the task budget and its flag by default", () => {
    const text = stopped();
    expect(text).toContain("raise `agent.task.maxCostUsd` (or the task's `--max-cost-usd`) for longer runs.");
    expect(stopped("agent.task.maxCostUsd")).toBe(text);
  });

  it("names the local-first per-turn cap, without the task flag", () => {
    const text = stopped("llm.fallback.localFirstMaxTurnUsd");
    expect(text).toContain("raise `llm.fallback.localFirstMaxTurnUsd` for longer runs.");
    expect(text).not.toContain("agent.task.maxCostUsd");
    expect(text).not.toContain("--max-cost-usd");
  });

  it("names the local-first day cap and does not promise a fresh budget", () => {
    const text = stopped("llm.fallback.localFirstMaxDayUsd");
    expect(text).toContain("raise `llm.fallback.localFirstMaxDayUsd` to keep using the cloud today.");
    // Not a promise of the local model: a turn routed `too-long` or
    // `cooling-down` runs in the cloud (G3-2175-2).
    expect(text).toContain("the next turn stays local where it fits");
    expect(text).not.toContain("on the local model");
    expect(text).not.toContain("fresh budget");
    expect(text).not.toContain("agent.task.maxCostUsd");
  });
});
