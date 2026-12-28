import { WorkerGate } from "./global-workers.js";
import { testWorkerGate } from "./global-workers-self-test.js";
import { FanoutScopeRegistry } from "../../approval/fanout-scope.js";
import { describe, expect, it } from "vitest";
import type { RunTurnResult } from "../../agent/agent-loop.js";
import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import { createEmptySessionState } from "../../session/session-state.js";
import { FUSION_WORKER_ID_PREFIX } from "../../session/fusion-worker-session.js";
import { StructuredLogger } from "../../tracing/structured-logger.js";
import type { ToolContext } from "../tool-registry.js";
import {
  buildFusionDelegateTool,
  type FusionDelegateDeps,
} from "./fusion-delegate.js";

const logger = new StructuredLogger({ level: "error", sinks: [] });

function fusionMode(over: Partial<ResolvedRunMode> = {}): ResolvedRunMode {
  return {
    stored: "fusion",
    effective: "fusion",
    orchestratorProviderId: "openrouter",
    orchestratorModel: "big",
    workerProviderId: "local-llama",
    workerModel: "small",
    workers: 3,
    workersPinned: true,
    workerMaxSteps: 7,
    workerTimeoutMs: 60_000,
    primaryProviderId: "openrouter",
    degraded: null,
    ...over,
  };
}

function ctx(over: Partial<ToolContext> = {}): ToolContext {
  return {
    workingDir: "/repo",
    sessionId: "s-parent",
    stepIndex: 0,
    signal: new AbortController().signal,
    ...over,
  };
}

function deps(over: Partial<FusionDelegateDeps> = {}): FusionDelegateDeps {
  let minted = 0;
  return {
    runTurn: async () => turnResult(),
    createEphemeralSession: (meta) => {
      minted += 1;
      return createEmptySessionState({
        id: `${FUSION_WORKER_ID_PREFIX}${minted}`,
        workingDir: "/repo",
        metadata: { fusionWorker: { ...meta } },
      });
    },
    approvals: {
      setSessionPolicy: () => {},
      clearSessionPolicy: () => {},
      fanoutScopes: new FanoutScopeRegistry(),
    },
    // The documented test seam: exercise the fan-out without a gate.
    approvalRequired: false,
    emitEvent: () => {},
    workingDir: "/repo",
    slotManager: { poolSize: () => 4 },
    resolveRunMode: () => fusionMode(),
    workerSupportsSlotAffinity: () => true,
    warmWorkerBackend: async () => {},
    outputCharCap: 4000,
    logger,
    ...over,
  };
}

function turnResult(over: Partial<RunTurnResult> = {}): RunTurnResult {
  return {
    session: createEmptySessionState({ id: "s-w", workingDir: "/repo" }),
    reason: "reply",
    stepCount: 1,
    ...over,
  };
}
const roleModels: NonNullable<ResolvedRunMode["roles"]> = {
  byRole: {
    build: { providerId: "strata-flash-next", model: "qwen", local: false },
    review: { providerId: "other", model: "review", local: false },
    utility: { providerId: "default", model: "small", local: true },
  },
  mixLocalModels: false,
  localLegProviderIds: ["default"],
};

async function exercise(
  assignments: Array<"build" | "review" | "utility">,
  requested: number, cloud = 4, local = false, slots = 2,
) {
  let live = 0, peak = 0;
  const tool = buildFusionDelegateTool(deps({
    resolveRunMode: () => fusionMode({ workerProviderId:"default", roles:roleModels, cloudWorkers:cloud }),
    workerSupportsSlotAffinity: (id) => id==="default" || (local && id==="strata-flash-next"),
    slotManager: {poolSize:()=>slots},
    runTurn: async () => {
      live++;
      peak=Math.max(peak,live);
      await new Promise(resolve=>setTimeout(resolve,12));
      live--;
      return turnResult();
    },
  }));
  const tasks=assignments.map((role,i)=>({id:"s"+i,role,instructions:"reply once"}));
  const result=await tool.run({tasks,maxWorkers:requested},ctx());
  expect(result.details.outcome).toBe("all_ok");
  expect(result.details.requestedWorkers).toBe(requested);
  return {peak,d:result.details,output:result.summary};
}
describe("global worker scheduling",()=>{
  it.each([1,2,3,4])("honours a separate Build route with limit %s",async width=>{
    const {peak,d}=await exercise(["build","build","build","build"],width);
    expect(peak).toBe(width);
    expect(d.maxWorkers).toBe(width);
    expect(d.peakWorkers).toBe(width);
  });
  it("uses a single cap across primary, Build and Review",async()=>{
    const {peak,d}=await exercise(["build","utility","review","review","build","utility"],2);
    expect(peak).toBe(2); expect(d.peakWorkers).toBe(2);
  });
  it("shares the cloud budget among providers",async()=>{
    const {peak,d}=await exercise(["build","review","review","build"],4,2);
    expect(peak).toBe(2);expect(d.maxWorkers).toBe(2);
  });
  it("keeps a second unmeasured local backend serial",async()=>{
    const {peak,d}=await exercise(["build","build","build"],4,4,true);
    expect(peak).toBe(1);expect(d.peakWorkers).toBe(1);expect(d.maxWorkers).toBe(1);
  });
  it("uses the actual local slots",async()=>{
    const {peak,d}=await exercise(["utility","utility","utility","utility"],4,4,false,2);
    expect(peak).toBe(2);expect(d.maxWorkers).toBe(2);expect(d.peakWorkers).toBe(2);
  });
  it("measures elapsed wall time separately from the longest worker",async()=>{
    const {d,output}=await exercise(["utility","utility","utility"],1);
    const rows=d.tasks as {durationMs:number}[];
    expect(d.wallMs).toBeGreaterThanOrEqual(rows.reduce((n,r)=>n+r.durationMs,0)-2);
    expect(d.wallMs).toBeGreaterThan(Math.max(...rows.map(r=>r.durationMs)));
    expect(output).toContain("peak 1/1");
  });
});

describe("shared permits", () => {
  it("does not reserve a job for a skipped turn or starve an idle pool", async () => {
    const gate = new WorkerGate(2);
    const local = {pool:"local", limit:1};
    const skip = await gate.enter(local);
    const waiting = gate.enter(local);
    const other = await gate.enter({pool:"cloud",limit:1});
    other.start();
    expect(gate.peakWorkers).toBe(1);
    skip.release();
    skip.release();
    const second=await waiting;
    second.start();
    expect(gate.peakWorkers).toBe(2);
    expect(() => second.start()).toThrow();
    second.release();
    other.release();
  });
  it("releases capacity on exceptions", async () => {
    const gate = new WorkerGate(1);
    const route = { pool:"cloud", limit:4 };
    const f = async (fail:boolean) => {
      const permit = await gate.enter(route);
      try { permit.start(); if(fail) throw Error("test"); }
      finally { permit.release(); }
    };
    const jobs=await Promise.allSettled([f(true), f(false)]);
    expect(jobs.map(x=>x.status)).toEqual(["rejected","fulfilled"]);
    expect(gate.peakWorkers).toBe(1);
  });
  it("runs sixteen tasks with a shared pool and separate roles", async () => {
    const {peak,d}=await exercise(Array.from({length:16},(_,i)=>i%2?"review":"build"),4);
    expect(peak).toBe(4);
    expect(d.peakWorkers).toBe(4);
    expect(d.wallMs).toBeGreaterThan(d.slowestTaskMs as number);
    expect(d.queueSumMs).toBeGreaterThanOrEqual(0);
  });
  it("executes the four offline CLI cases",async()=>{
    expect((await testWorkerGate()).passed).toBe(true);
  });
});
