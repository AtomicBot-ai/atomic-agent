import { describe, expect, it } from "vitest";

import { applyAutoPlace, type AutoPlaceDispatchInput } from "./auto-place-dispatch.js";
import type { DelegateTask } from "./delegate-args.js";
import type { TaskLeg } from "./role-models.js";

// ATO-2816: the rule wired into a fan-out's legs. 5 tok/s, 60 s limit.

const WORKER: TaskLeg = { providerId: "local-llama", model: "qwen-27b", isWorkerLeg: true };

function tasks(): DelegateTask[] {
  return [
    { id: "big", title: "Big", instructions: "write the long file", outputTokens: 400 },
    { id: "short", title: "Short", instructions: "write a plan", outputTokens: 50 },
  ];
}

function input(over: Partial<AutoPlaceDispatchInput> = {}): AutoPlaceDispatchInput {
  const t = tasks();
  return {
    autoPlace: { target: { providerId: "openrouter", model: "claude-sonnet" } },
    tasks: t,
    taskLegs: new Map(t.map((task) => [task.id, WORKER])),
    tokensPerSecond: 5,
    concurrency: 1,
    budgetMsFor: () => 60_000,
    budgetLeftUsd: 1,
    localLegStuck: false,
    canAsk: true,
    pricingFor: (providerId) => (providerId === "openrouter" ? { input: 3, output: 15 } : undefined),
    ...over,
  };
}

describe("applyAutoPlace (ATO-2816)", () => {
  it("touches nothing while auto-place is off", () => {
    const i = input({ autoPlace: undefined });
    const out = applyAutoPlace(i);
    expect(out).toEqual({ movedTo: null, cloudIds: [], askIds: [], keptWithWarning: [], plannerNote: "" });
    expect(i.taskLegs.get("big")).toBe(WORKER);
    expect(i.taskLegs.get("short")).toBe(WORKER);
  });

  it("moves the task that will not fit to the target leg and keeps the short one, each with its reason", () => {
    const i = input();
    const out = applyAutoPlace(i);
    expect(out.cloudIds).toEqual(["big"]);
    expect(out.movedTo).toEqual({ providerId: "openrouter", model: "claude-sonnet", isWorkerLeg: false });
    expect(i.taskLegs.get("big")).toMatchObject({ providerId: "openrouter", isWorkerLeg: false });
    expect(i.taskLegs.get("big")!.note).toMatch(/^cloud: ~1m20s at 5 tok\/s locally, over its 1m00s limit; sent to claude-sonnet/);
    expect(i.taskLegs.get("short")).toMatchObject({ providerId: "local-llama", isWorkerLeg: true });
    expect(i.taskLegs.get("short")!.note).toMatch(/^local: fits locally \(~10s of 1m00s at 5 tok\/s\)/);
    // The shared worker leg object is never written to.
    expect(WORKER.note).toBeUndefined();
  });

  it("a target with no model set moves nothing and its row says the model is missing, not a price", () => {
    const i = input({ autoPlace: { target: { providerId: "openrouter", model: null } } });
    const out = applyAutoPlace(i);
    expect(out.cloudIds).toEqual([]);
    expect(out.movedTo).toBeNull();
    expect(i.taskLegs.get("big")).toMatchObject({ providerId: "local-llama" });
    expect(i.taskLegs.get("big")!.note).toContain("stays local: openrouter has no model set");
    expect(i.taskLegs.get("big")!.note).not.toContain("has no price");
  });

  it("never judges a task the planner pinned to a model", () => {
    const t: DelegateTask[] = [{ id: "big", title: "Big", instructions: "x", outputTokens: 400, model: "qwen-27b" }];
    const i = input({ tasks: t, taskLegs: new Map([["big", WORKER]]) });
    const out = applyAutoPlace(i);
    expect(out.cloudIds).toEqual([]);
    expect(i.taskLegs.get("big")).toBe(WORKER);
  });

  it("with no target, hands the question to the orchestrator when a person can be asked", () => {
    const i = input({ autoPlace: { target: null } });
    const out = applyAutoPlace(i);
    expect(out.askIds).toEqual(["big"]);
    expect(out.movedTo).toBeNull();
    expect(i.taskLegs.get("big")).toMatchObject({ providerId: "local-llama" });
    expect(out.plannerNote).toContain("[big] will not fit");
    expect(out.plannerNote).toContain("Ask the user which cloud model");
    expect(out.plannerNote).toContain("do not pick a model yourself");
  });

  it("with no target and nobody to ask, keeps it local with a warning and asks nothing", () => {
    const i = input({ autoPlace: { target: null }, canAsk: false });
    const out = applyAutoPlace(i);
    expect(out.askIds).toEqual([]);
    expect(out.keptWithWarning).toEqual(["big"]);
    expect(out.plannerNote).toBe("");
    expect(i.taskLegs.get("big")!.note).toContain("autoPlaceProvider");
  });

  it("keeps a task local when what is left of the cap cannot pay for it", () => {
    const i = input({ budgetLeftUsd: 0 });
    const out = applyAutoPlace(i);
    expect(out.cloudIds).toEqual([]);
    expect(out.keptWithWarning).toEqual(["big"]);
    expect(i.taskLegs.get("big")!.note).toMatch(/over the .* left in this turn/);
  });

  it("keeps an earlier note on the leg in front of the placement line", () => {
    const noted: TaskLeg = { ...WORKER, note: "asked for role review, ran on the worker leg" };
    const t = tasks();
    const i = input({ tasks: t, taskLegs: new Map([["big", noted], ["short", noted]]) });
    applyAutoPlace(i);
    expect(i.taskLegs.get("short")!.note).toBe(
      "asked for role review, ran on the worker leg; local: fits locally (~10s of 1m00s at 5 tok/s)",
    );
  });
});
