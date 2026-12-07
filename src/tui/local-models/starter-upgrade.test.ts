import { describe, expect, it, vi } from "vitest";
import { STARTER_LOCAL_MODEL_ID, getLocalModelDef } from "../../local-llm/index.js";
import type { StartedUpgrade } from "../../local-llm/model-upgrade-runner.js";
import { askLine, planStarterUpgrade, readyLine, upgradeName } from "./starter-upgrade.js";

const runner = vi.hoisted(() => ({ startModelUpgrade: vi.fn() }));
vi.mock("../../local-llm/model-upgrade-runner.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startModelUpgrade: runner.startModelUpgrade,
}));

const machine = { ramGb: 32, gpuBudgetGb: 24, freeDiskGb: 200, cpuOnly: false };
const tiers = { fast: null, balanced: null, quality: null };
const big = getLocalModelDef("gemma-4-26b-a4b");
const starter = { id: STARTER_LOCAL_MODEL_ID } as const;

function started(decision: StartedUpgrade["snapshot"]["decision"]): () => Promise<StartedUpgrade> {
  return async () => ({ snapshot: { machine, tiers, decision, activeModelId: STARTER_LOCAL_MODEL_ID }, job: null });
}

/** ATO-1045 / ATO-1475 / ATO-4567: the starter lands, the best model is offered, never pulled unasked. */
describe("planStarterUpgrade", () => {
  it("asks before downloading a model that is not on disk", async () => {
    expect(await planStarterUpgrade(starter, null, { start: started({ action: "download", model: big }) })).toEqual({
      kind: "ask",
      model: big,
    });
  });

  it("offers the switch when the best model is already on disk", async () => {
    expect(await planStarterUpgrade(starter, null, { start: started({ action: "switch", model: big }) })).toEqual({
      kind: "offer",
      model: big,
    });
  });

  it("does not ask again about a model the person said not now to", async () => {
    expect(await planStarterUpgrade(starter, big.id, { start: started({ action: "download", model: big }) })).toBeNull();
  });

  it("says nothing when there is nothing better, or the probe failed", async () => {
    expect(await planStarterUpgrade(starter, null, { start: started({ action: "none", why: "nothing_fits" }) })).toBeNull();
    expect(
      await planStarterUpgrade(starter, null, {
        start: async () => {
          throw new Error("probe failed");
        },
      }),
    ).toBeNull();
  });

  it("does nothing for any other model", async () => {
    const start = vi.fn();
    expect(await planStarterUpgrade({ id: "qwen-3.5-4b" }, null, { start })).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("by default only decides: the runner is asked for a dry run (ATO-1475)", async () => {
    runner.startModelUpgrade.mockResolvedValueOnce({
      snapshot: { machine, tiers, decision: { action: "download", model: big }, activeModelId: STARTER_LOCAL_MODEL_ID },
      job: null,
    });
    expect((await planStarterUpgrade(starter, null))?.kind).toBe("ask");
    expect(runner.startModelUpgrade).toHaveBeenCalledWith({ dryRun: true });
  });
});

describe("starter upgrade lines", () => {
  it("name the model, its size and the commands that answer", () => {
    const ask = askLine(big);
    expect(ask).toContain(upgradeName(big));
    expect(ask).toContain(big.sizeLabel);
    expect(ask).toContain("/model upgrade download");
    expect(ask).toContain("/model upgrade not-now");
    expect(readyLine(big)).toContain("/model upgrade switch");
    expect(readyLine(big)).toContain("/model upgrade later");
    expect(upgradeName({ name: "Gemma 4 26B GGUF" })).toBe("Gemma 4 26B");
  });
});
