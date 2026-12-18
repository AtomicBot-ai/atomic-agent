import { describe, expect, it, vi } from "vitest";

vi.mock("../persist-fusion-auto-place.js", () => ({
  setFusionAutoPlaceInConfig: vi.fn(),
}));

import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import { setFusionAutoPlaceInConfig } from "../persist-fusion-auto-place.js";
import type { TuiAction } from "../tui-action.js";
import { applyAutoPlaceCommand } from "./run-mode-auto-place.js";

const base: ResolvedRunMode = {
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

function harness(rm: ResolvedRunMode) {
  const emitted: TuiAction[] = [];
  const refresh = vi.fn();
  return {
    emitted,
    refresh,
    deps: { bus: { emit: (a: TuiAction) => emitted.push(a) }, refresh, current: () => rm },
  };
}

const lines = (emitted: TuiAction[]) =>
  emitted.flatMap((a) => (a.type === "runtime_info" ? [a.line] : []));

describe("applyAutoPlaceCommand (ATO-2817)", () => {
  it("writes the switch, re-mirrors, and says what it now does", () => {
    const h = harness({ ...base, autoPlace: { target: null } });
    applyAutoPlaceCommand(h.deps, true, "or-cloud");
    expect(setFusionAutoPlaceInConfig).toHaveBeenCalledWith(true, "or-cloud");
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(lines(h.emitted)[0]).toMatch(/^Auto place: on\. .*no turn spend cap is set, so tasks stay local/);
  });

  it("an unpriced target says tasks stay local, not that they go there", () => {
    const h = harness({
      ...base,
      turnBudgetUsd: 1,
      autoPlace: { target: { providerId: "or-cloud", model: "mystery-1" } },
    });
    applyAutoPlaceCommand({ ...h.deps, pricingKnown: () => false }, true, "or-cloud");
    expect(lines(h.emitted)[0]).toContain("tasks stay local: mystery-1 on or-cloud has no known price");
    expect(lines(h.emitted)[0]).not.toContain("goes to");
  });

  it("off says off", () => {
    const h = harness(base);
    applyAutoPlaceCommand(h.deps, false);
    expect(lines(h.emitted)).toEqual(["Auto place: off"]);
  });

  it("outside Fusion, keeps the switch and says it applies in Fusion", () => {
    const h = harness({ ...base, effective: "cloud" });
    applyAutoPlaceCommand(h.deps, false);
    expect(lines(h.emitted)).toEqual(["Auto place: off (applies in Fusion)"]);
  });

  it("a refused provider writes nothing more and re-mirrors nothing", () => {
    vi.mocked(setFusionAutoPlaceInConfig).mockImplementationOnce(() => {
      throw new Error('provider "nope" is not configured');
    });
    const h = harness(base);
    applyAutoPlaceCommand(h.deps, true, "nope");
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.emitted[0]).toEqual({ type: "composer_notice", text: 'provider "nope" is not configured' });
  });
});
