import { describe, expect, it } from "vitest";

import { placeTasks, type AutoPlaceInput, type PlaceTask } from "./auto-place.js";
import type { TaskLeg } from "./role-models.js";

// ATO-2815: the pure "local or cloud" rule, with the target order from
// ATO-2813 (decision C: only the configured autoPlaceProvider, else ask).

const WORKER: TaskLeg = { providerId: "local-llama", model: "qwen-27b", isWorkerLeg: true };
const ROLE: TaskLeg = { providerId: "groq", model: "llama-3.3", isWorkerLeg: false, role: "review" };
const CLOUD: TaskLeg = { providerId: "openrouter", model: "claude-sonnet", isWorkerLeg: false };
const PRICED = { input: 3, output: 15 };

/** 10 tok/s, 20-minute limit: 12,000 tokens fit alone, 15,000 do not. */
function task(id: string, outputTokens: number | undefined, extra: Partial<PlaceTask> = {}): PlaceTask {
  return {
    id,
    leg: WORKER,
    pinned: false,
    budgetMs: 20 * 60_000,
    briefChars: 400,
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...extra,
  };
}

function input(tasks: PlaceTask[], over: Partial<AutoPlaceInput> = {}): AutoPlaceInput {
  return {
    enabled: true,
    tasks,
    tokensPerSecond: 10,
    concurrency: 1,
    target: { leg: CLOUD, pricing: PRICED },
    budgetLeftUsd: 5,
    localLegStuck: false,
    canAsk: true,
    ...over,
  };
}

const kinds = (i: AutoPlaceInput) => placeTasks(i).map((p) => `${p.id}:${p.kind}`);

describe("placeTasks (ATO-2815)", () => {
  it("sends a task that will not fit to the configured target and keeps a short one local", () => {
    const out = placeTasks(input([task("big", 15_000), task("small", 2_000)]));
    expect(out.map((p) => p.kind)).toEqual(["cloud", "keep"]);
    expect(out[0]!.leg).toBe(CLOUD);
    expect(out[0]!.costUsd).toBeGreaterThan(0);
    expect(out[0]!.reason).toMatch(/over its 20m limit; sent to claude-sonnet/);
    expect(out[1]!.leg).toBe(WORKER);
    expect(out[1]!.reason).toMatch(/fits locally/);
  });

  it("counts workers sharing the GPU, as checkWorkerFit does", () => {
    expect(kinds(input([task("t", 8_000)], { concurrency: 2 }))).toEqual(["t:cloud"]);
    expect(kinds(input([task("t", 8_000)], { concurrency: 1 }))).toEqual(["t:keep"]);
  });

  it("changes nothing while the rule is off", () => {
    const out = placeTasks(input([task("big", 50_000)], { enabled: false }));
    expect(out).toEqual([{ id: "big", kind: "keep", leg: WORKER, reason: "auto-place is off" }]);
  });

  it("never moves a task the planner placed (a model, or a role with its own model)", () => {
    expect(kinds(input([task("m", 50_000, { pinned: true }), task("r", 50_000, { leg: ROLE })]))).toEqual([
      "m:keep",
      "r:keep",
    ]);
  });

  it("does nothing without a measured speed or an output estimate", () => {
    expect(placeTasks(input([task("t", 50_000)], { tokensPerSecond: null }))[0]).toMatchObject({
      kind: "keep",
      reason: "no measured local speed yet",
    });
    expect(placeTasks(input([task("t", undefined)]))[0]).toMatchObject({ kind: "keep", reason: "no output estimate" });
  });

  describe("target order (ATO-2813, decision C)", () => {
    it("asks the person when no target is configured", () => {
      const out = placeTasks(input([task("big", 15_000)], { target: null }));
      expect(out[0]).toMatchObject({ kind: "ask", leg: WORKER });
      expect(out[0]!.reason).toMatch(/no cloud model is set for this, asking you/);
    });

    it("stays local with a warning when nobody can be asked", () => {
      const out = placeTasks(input([task("big", 15_000)], { target: null, canAsk: false }));
      expect(out[0]).toMatchObject({ kind: "keep", warn: true, leg: WORKER });
      expect(out[0]!.reason).toMatch(/autoPlaceProvider/);
    });

    it("a short task is never asked about, target or not", () => {
      expect(kinds(input([task("small", 2_000)], { target: null }))).toEqual(["small:keep"]);
    });
  });

  it("stays local without a turn spend cap", () => {
    const out = placeTasks(input([task("big", 15_000)], { budgetLeftUsd: null }));
    expect(out[0]).toMatchObject({ kind: "keep", warn: true });
    expect(out[0]!.reason).toMatch(/no turn spend cap/);
  });

  it("stays local when the target has no price", () => {
    const out = placeTasks(input([task("big", 15_000)], { target: { leg: CLOUD, pricing: undefined } }));
    expect(out[0]).toMatchObject({ kind: "keep", warn: true });
    expect(out[0]!.reason).toMatch(/no price/);
  });

  it("spends the cap in order: with room for one big task, the second stays local", () => {
    const one = placeTasks(input([task("a", 15_000)]))[0]!.costUsd!;
    const out = placeTasks(input([task("a", 15_000), task("b", 15_000)], { budgetLeftUsd: one * 1.5 }));
    expect(out.map((p) => p.kind)).toEqual(["cloud", "keep"]);
    expect(out[1]!.reason).toMatch(/is over the .* left in this turn/);
  });

  it("moves new tasks off a local model marked as not answering, even ones that fit", () => {
    const out = placeTasks(input([task("small", 2_000)], { localLegStuck: true }));
    expect(out[0]).toMatchObject({ kind: "cloud", leg: CLOUD });
    expect(out[0]!.reason).toMatch(/not answering/);
  });

  it("a stuck local model with no target asks, and without an estimate cannot be priced", () => {
    expect(kinds(input([task("t", 2_000)], { localLegStuck: true, target: null }))).toEqual(["t:ask"]);
    const out = placeTasks(input([task("t", undefined)], { localLegStuck: true }));
    expect(out[0]).toMatchObject({ kind: "keep", warn: true });
    expect(out[0]!.reason).toMatch(/no output estimate to price it/);
  });
});

describe("serial local estimates by wave", () => {
  const serialWave = new Map([["a",0],["b",0],["c",1]]);
  it("counts a pin ahead but leaves a later wave independent", () => {
    const tasks=[task("a",9000,{pinned:true}),task("b",4000),task("c",4000)];
    expect(kinds(input(tasks,{serialWave}))).toEqual(["a:keep","b:cloud","c:keep"]);
    expect(kinds(input(tasks,{serialWave,budgetLeftUsd:0,canAsk:false}))).toEqual(["a:keep","b:keep","c:keep"]);
  });
  it("honours explicit selections and unknown speed", () => {
    const tasks=[task("a",11000),task("b",4000,{pinned:true})];
    expect(kinds(input(tasks,{serialWave}))).toEqual(["a:keep","b:keep"]);
    expect(kinds(input(tasks,{serialWave,tokensPerSecond:null}))).toEqual(["a:keep","b:keep"]);
  });
});
