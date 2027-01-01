import {
  ApprovalGate,
  type ApprovalDecision,
  type ApprovalRequest,
} from "../../approval/approval-gate.js";
import { FanoutScopeRegistry } from "../../approval/fanout-scope.js";
import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { RunTurnResult } from "../../agent/agent-loop.js";
import { resetConfigCache } from "../../config/index.js";
import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import { createEmptySessionState, type SessionState } from "../../session/session-state.js";
import { createRuntimeSessionFactories } from "../../runtime/composition/runtime-session-services.js";
import {
  FUSION_WORKER_ID_PREFIX,
  FUSION_WORKER_METADATA_KEY,
} from "../../session/fusion-worker-session.js";
import { StructuredLogger } from "../../tracing/structured-logger.js";
import type { ToolContext } from "../tool-registry.js";
import {
  buildFusionDelegateTool,
  fanoutQuietUnderLevel,
  scopeInsideStateDir,
  type FusionDelegateDeps,
} from "./fusion-delegate.js";
import type { WorkerTaskResult } from "./worker-result.js";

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

describe("registered evidence plan",()=>{
  it("binds the session and provider, has no tools and delivers once",async()=>{
    const {ReviewStore}=await import("./review-store.js");
    const {sha}=await import("./review-contract.js");
    const {localModel:model}=await import("./review-local.js");
    const root=mkdtempSync(join(tmpdir(),"plan-"));
    const provider="strata-flash-next";
    const store=new ReviewStore(root,root);
    const data="Dimensions are 14 mm.";
    const id=store.create({scope:"offline",mode:"full",session:"s-parent",role:"explore",source:"runtime",provider,model,
      cycleId:"test",mandate:"Check dimensions",subject:{kind:"snapshot",sha256:sha(data),incrementSha256:sha("new")},
      files:[{name:"in.txt",offset:0,bytes:data.length,sha256:sha(data)}],
      criteria:[{id:"A",reads:["in.txt"],requirement:"14 mm"}]},data);
    let count=0;
    const mock=vi.spyOn(globalThis,"fetch").mockImplementation(async(url,init)=>{
      if(String(url).endsWith("/status"))return Response.json({loaded:true,model,context:{max_positions:4096},structured_output:{formats:["json_schema"]}});
      if(String(url).endsWith("/count_tokens"))return Response.json({input_tokens:300});
      count++;
      const body=JSON.parse(String(init?.body));
      expect(body.tools).toBeUndefined();
      expect(body.messages).toHaveLength(1);
      const content=count===1?"14 mm":JSON.stringify({items:[{id:"A",grade:"PASS",reason:"exact",quotes:[{file:"in.txt",quote:"14 mm"}]}]});
      return Response.json({model,choices:[{message:{content},finish_reason:"stop"}]});
    });
    try{
      const data={evidencePlanId:id};
      const make=(request:string,workerModel:string)=>buildFusionDelegateTool(deps({
        agentStateDir:root,resolveOriginalRequest:()=>request,resolveRunMode:()=>fusionMode({workerProviderId:provider,workerModel}),
        runTurn:async()=>{throw new Error("no workspace tools");},
      }));
      const tool=make(id,model),context=ctx({workingDir:root});
      for(const context of [ctx({workingDir:root,guest:true}),ctx({workingDir:root,incognito:true}),ctx({workingDir:root,sessionId:"foreign"})])
        expect((await tool.run(data,context)).status).toBe("error");
      expect((await tool.run({...data,tasks:[]},context)).status).toBe("error");
      expect((await make("other",model).run(data,context)).status).toBe("error");
      expect((await make(id,"changed").run(data,context)).status).toBe("error");
      expect(mock).not.toHaveBeenCalled();
      expect((await tool.run(data,context)).status).toBe("ok");
      expect((await tool.run(data,context)).status).toBe("ok");
      expect(count).toBe(3);
      expect(store.view(id).state).toBe("accepted");
    }finally{mock.mockRestore();rmSync(root,{recursive:true,force:true});}
  });
});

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

const TASKS = [
  { id: "t1", title: "One", instructions: "Do one" },
  { id: "t2", title: "Two", instructions: "Do two" },
];

/** Six independent tasks — more than the fixture's configured `workers` (3). */
function sixTasks(): Array<{
  id: string;
  title: string;
  instructions: string;
}> {
  return Array.from({ length: 6 }, (_, i) => ({
    id: `t${i + 1}`,
    title: `Task ${i + 1}`,
    instructions: `Do ${i + 1}`,
  }));
}

describe("fusion.delegate", () => {
  it("passes a cloud parent's workspace into worker creation", async () => {
    const create = vi.fn((meta, workingDir?: string, _inheritWorkspace?: boolean) => createEmptySessionState({ id: `${FUSION_WORKER_ID_PREFIX}inherit`, workingDir: workingDir ?? "/boot", metadata: { fusionWorker: meta } }));
    const runTurn = vi.fn(async session => {
      expect(session.workingDir).toBe("/selected"); return turnResult({ session });
    });
    const result = await buildFusionDelegateTool(deps({ createEphemeralSession: create, runTurn, workingDir: "/boot" })).run(
      { tasks: [TASKS[0]!] }, ctx({ workingDir: "/selected", modelMode: "cloud" }));
    expect(result.status).toBe("ok"); expect(create.mock.calls[0]?.[1]).toBe("/selected"); expect(runTurn).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[2]).toBe(true);
  });

  it("runs a local worker in the parent's folder, with that folder's workspace once the folder changed (issue #1121, ATO-1601)", async () => {
    // The real factory: bootstrap folder /boot, parent switched live to /selected.
    const factories = createRuntimeSessionFactories("/boot", { save: () => {} }, () => null);
    const create = vi.fn(factories.createEphemeralSession);
    const runTurn = vi.fn(async (session: SessionState) => {
      expect(session.workingDir).toBe("/selected");
      // The startup folder's skill registry is the wrong one here; the
      // worker builds its own view of /selected (skills only on a local leg).
      expect(session.inheritedWorkspace).toBe(true);
      return turnResult({ session });
    });
    const result = await buildFusionDelegateTool(deps({ createEphemeralSession: create, runTurn, workingDir: "/boot" })).run(
      { tasks: [TASKS[0]!] }, ctx({ workingDir: "/selected", modelMode: "local" }));
    expect(result.status).toBe("ok");
    expect(create.mock.calls[0]?.[1]).toBe("/selected");
    expect(create.mock.calls[0]?.[2]).toBe(true);
    expect(runTurn).toHaveBeenCalledOnce();
  });

  it("runs a local worker in the startup folder without inheriting a workspace (issue #1121)", async () => {
    const factories = createRuntimeSessionFactories("/boot", { save: () => {} }, () => null);
    const create = vi.fn(factories.createEphemeralSession);
    const runTurn = vi.fn(async (session: SessionState) => {
      expect(session.workingDir).toBe("/boot");
      expect(session.inheritedWorkspace).toBeUndefined();
      return turnResult({ session });
    });
    const result = await buildFusionDelegateTool(deps({ createEphemeralSession: create, runTurn, workingDir: "/boot" })).run(
      { tasks: [TASKS[0]!] }, ctx({ workingDir: "/boot", modelMode: "local" }));
    expect(result.status).toBe("ok");
    expect(create.mock.calls[0]?.[2]).toBe(false);
  });

  it("is not readonly and carries its own name", () => {
    const tool = buildFusionDelegateTool(deps());
    expect(tool.name).toBe("fusion.delegate");
    expect(tool.readonly).toBe(false);
  });

  it("refuses when called from inside a worker session", async () => {
    // One level of fan-out. The descriptor is already hidden from a
    // worker's catalog, so this is the hard stop for a model that emits
    // the name anyway — and it must fire before any turn is started.
    const runTurn = vi.fn(async () => turnResult());
    const tool = buildFusionDelegateTool(deps({ runTurn }));
    const result = await tool.run(
      { tasks: TASKS },
      ctx({ sessionId: `${FUSION_WORKER_ID_PREFIX}abc` }),
    );
    expect(result.status).toBe("error");
    expect(result.summary).toContain("not available to a worker");
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("refuses a fan-out that would write in the agent's state directory (ATO-1267)", async () => {
    const runTurn = vi.fn(async () => turnResult());
    const tool = buildFusionDelegateTool(
      deps({ runTurn, agentStateDir: resolve("/home/u/.atomic-agent") }),
    );
    const result = await tool.run(
      {
        tasks: [
          {
            id: "t1",
            title: "Tweak skills",
            instructions: "Write " + resolve("/home/u/.atomic-agent/skills/x/SKILL.md"),
          },
        ],
      },
      ctx(),
    );
    expect(result.status).toBe("error");
    expect(result.summary).toContain("agent's own state directory");
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("still runs a fan-out whose scope only sits next to the state directory", async () => {
    const runTurn = vi.fn(async () => turnResult());
    const tool = buildFusionDelegateTool(
      deps({ runTurn, agentStateDir: "/repo-state/.atomic-agent" }),
    );
    const result = await tool.run({ tasks: [TASKS[0]!] }, ctx());
    expect(result.status).toBe("ok");
    expect(runTurn).toHaveBeenCalledOnce();
  });

  it("refuses when the run mode is no longer effectively fusion", async () => {
    // The operator switching provider by hand leaves fusion on the next
    // read (§"Run modes"). A tool that kept fanning out would spend on a
    // leg the operator just walked away from.
    const runTurn = vi.fn(async () => turnResult());
    const tool = buildFusionDelegateTool(
      deps({
        runTurn,
        resolveRunMode: () => fusionMode({ effective: "cloud" }),
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(result.status).toBe("error");
    expect(result.summary).toContain('run mode is "cloud"');
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("refuses when fusion is effective but no worker leg resolved", async () => {
    const tool = buildFusionDelegateTool(
      deps({ resolveRunMode: () => fusionMode({ workerProviderId: null }) }),
    );
    expect((await tool.run({ tasks: TASKS }, ctx())).status).toBe("error");
  });

  it("re-resolves the worker leg on every call, never at registration", async () => {
    // The pin the workers run on is spend. A leg captured when the tool
    // was built would keep charging an operator who reconfigured the
    // worker provider mid-session — and this branch registers the tool
    // unconditionally at boot, so "registration time" can now be a run
    // mode that no longer exists.
    let mode = fusionMode();
    const pins: Array<string | undefined> = [];
    const tool = buildFusionDelegateTool(
      deps({
        resolveRunMode: () => mode,
        runTurn: async (_session, _msg, options) => {
          pins.push(options.providerId);
          return turnResult();
        },
      }),
    );
    await tool.run({ tasks: [TASKS[0]!] }, ctx());
    mode = fusionMode({ workerProviderId: "other-llama", workerModel: "tiny" });
    await tool.run({ tasks: [TASKS[0]!] }, ctx());
    expect(pins).toEqual(["local-llama", "other-llama"]);
  });

  it("labels a task that named no title with its humanised id — in the table, the details and the feed", async () => {
    // Every task of one live call lacked `title`; refusing it cost a
    // ~5 tok/s orchestrator four minutes for a label.
    const events: Array<Record<string, unknown>> = [];
    const tool = buildFusionDelegateTool(
      deps({
        emitEvent: (sessionId, event) => events.push({ sessionId, ...event }),
      }),
    );
    const result = await tool.run(
      { tasks: [{ id: "fix_main_sync", instructions: "Fix it." }] },
      ctx(),
    );
    expect(result.status).toBe("ok");
    expect(result.summary.split("\n")[1]).toBe(
      "- [fix_main_sync] ok — fix main sync",
    );
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows[0]).toMatchObject({
      id: "fix_main_sync",
      title: "fix main sync",
    });
    expect(
      events.filter((e) => e.role === "worker").map((e) => e.title),
    ).toEqual(["fix main sync", "fix main sync"]);
  });

  it("brackets the fan-out with the orchestrator's own model", async () => {
    // Between these two lines every feed line belongs to a worker on the
    // local leg; the operator can otherwise only guess which model is
    // spending. Both ride the parent session id, like the worker lines.
    const events: Array<Record<string, unknown>> = [];
    const tool = buildFusionDelegateTool(
      deps({
        emitEvent: (sessionId, event) => events.push({ sessionId, ...event }),
      }),
    );
    await tool.run({ tasks: TASKS }, ctx());
    const orchestrator = events.filter((e) => e.role === "orchestrator");
    expect(orchestrator).toMatchObject([
      {
        sessionId: "s-parent",
        phase: "tool",
        model: "big",
        tool: "fusion.delegate",
        title: "2 tasks",
      },
      {
        sessionId: "s-parent",
        phase: "finished",
        model: "big",
        summary: "2/2 ok — merging",
      },
    ]);
    // The workers' own lines name the worker model, not the cloud one.
    expect(
      events
        .filter((e) => e.role === "worker")
        .every((e) => e.model === "small"),
    ).toBe(true);
  });

  it("falls back to the provider id when the resolver has no model label", async () => {
    // `orchestratorModel` / `workerModel` are both nullable. A made-up
    // string here would be attribution the runtime cannot stand behind.
    const events: Array<Record<string, unknown>> = [];
    const tool = buildFusionDelegateTool(
      deps({
        resolveRunMode: () =>
          fusionMode({ orchestratorModel: null, workerModel: null }),
        emitEvent: (sessionId, event) => events.push({ sessionId, ...event }),
      }),
    );
    await tool.run({ tasks: [TASKS[0]!] }, ctx());
    expect(new Set(events.map((e) => e.model))).toEqual(
      new Set(["openrouter", "local-llama"]),
    );
  });

  it("reports invalid args as an error the orchestrator can fix", async () => {
    const tool = buildFusionDelegateTool(deps());
    const result = await tool.run({ tasks: [] }, ctx());
    expect(result.status).toBe("error");
    expect(result.summary).toContain("at least one task");
  });

  it("warms the worker backend BEFORE it measures the slot pool", async () => {
    // A fusion boot is cloud-active, so the local pool is still sized 1
    // until the deferred `/props` lands inside the warm. Reading first
    // would cap every fan-out at one worker on a fresh runtime.
    const order: string[] = [];
    let pool = 1;
    const tool = buildFusionDelegateTool(
      deps({
        warmWorkerBackend: async () => {
          order.push("warm");
          pool = 4;
        },
        slotManager: {
          poolSize: () => {
            order.push("poolSize");
            return pool;
          },
        },
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(order).toEqual(["warm", "poolSize"]);
    expect(result.details.maxWorkers).toBe(2);
  });

  it("honours a maxWorkers ABOVE the configured `workers`", async () => {
    // `llm.runMode.fusion.workers` is 3 in this fixture and the
    // orchestrator asks for 6: it gets 6, and six turns really do run at
    // once. The model is the party that knows how divisible this job is
    // and what the machine can serve (the `### fusion` block tells it),
    // so an operator-set number in a config file must not veto it — the
    // config value is a default for a call that named nothing.
    let live = 0;
    let peak = 0;
    const tool = buildFusionDelegateTool(
      deps({
        slotManager: { poolSize: () => 8 },
        runTurn: async () => {
          live += 1;
          peak = Math.max(peak, live);
          await new Promise((resolve) => setTimeout(resolve, 1));
          live -= 1;
          return turnResult();
        },
      }),
    );
    const result = await tool.run({ tasks: sixTasks(), maxWorkers: 6 }, ctx());
    expect(result.details.maxWorkers).toBe(6);
    expect(result.details.requestedWorkers).toBe(6);
    expect(peak).toBe(6);
    expect(result.summary).not.toContain("localModels.managed.parallel");
  });

  it("runs one local worker at a time when the call names no width and nothing is pinned", async () => {
    // Slots share one GPU: the benchmark measured two local workers at
    // 2.6-2.9 tok/s each against 6.4 for one, and a fan-out that
    // overflows the shared context loses every worker at once. So a
    // call that named nothing on a slot-affine leg gets one worker
    // unless the operator pinned `runMode.fusion.workers`.
    const tool = buildFusionDelegateTool(
      deps({
        slotManager: { poolSize: () => 8 },
        resolveRunMode: () => fusionMode({ workers: 2, workersPinned: false }),
      }),
    );
    const result = await tool.run({ tasks: sixTasks() }, ctx());
    expect(result.details.maxWorkers).toBe(1);
    expect(result.details.requestedWorkers).toBe(1);
  });

  it("takes a pinned `runMode.fusion.workers` as the default width on a local leg", async () => {
    // `workers: 3` is pinned in this fixture; six tasks on eight slots
    // run three at a time.
    const tool = buildFusionDelegateTool(
      deps({ slotManager: { poolSize: () => 8 } }),
    );
    const result = await tool.run({ tasks: sixTasks() }, ctx());
    expect(result.details.maxWorkers).toBe(3);
    expect(result.details.requestedWorkers).toBe(3);
  });

  it("takes the configured default on a cloud leg, pinned or not", async () => {
    const tool = buildFusionDelegateTool(
      deps({
        workerSupportsSlotAffinity: () => false,
        resolveRunMode: () => fusionMode({ workers: 4, workersPinned: false }),
      }),
    );
    const result = await tool.run({ tasks: sixTasks() }, ctx());
    expect(result.details.maxWorkers).toBe(4);
  });

  it("honours an explicit maxWorkers on a local leg up to the pool", async () => {
    const tool = buildFusionDelegateTool(
      deps({
        slotManager: { poolSize: () => 4 },
        resolveRunMode: () => fusionMode({ workers: 2, workersPinned: false }),
      }),
    );
    expect(
      (await tool.run({ tasks: sixTasks(), maxWorkers: 3 }, ctx())).details
        .maxWorkers,
    ).toBe(3);
    expect(
      (await tool.run({ tasks: sixTasks(), maxWorkers: 6 }, ctx())).details
        .maxWorkers,
    ).toBe(4);
  });

  it("never runs more workers than there are tasks", async () => {
    const tool = buildFusionDelegateTool(
      deps({ slotManager: { poolSize: () => 8 } }),
    );
    expect(
      (await tool.run({ tasks: TASKS, maxWorkers: 8 }, ctx())).details
        .maxWorkers,
    ).toBe(2);
  });

  it("runs an over-ambitious maxWorkers as wide as it can, instead of refusing", async () => {
    // A number wider than the machine can go used to be a validation
    // error the orchestrator had to notice and retry. It is a decision
    // the tool can simply honour up to what exists.
    const tool = buildFusionDelegateTool(
      deps({ slotManager: { poolSize: () => 8 } }),
    );
    const result = await tool.run({ tasks: sixTasks(), maxWorkers: 40 }, ctx());
    expect(result.status).toBe("ok");
    expect(result.details.maxWorkers).toBe(6);
    expect(result.details.requestedWorkers).toBe(40);
  });

  it("still bounds the model's width by the slot pool on a slot-affine leg", async () => {
    // The one bound that survives: more workers than slots do not run,
    // they queue on the server and evict each other's KV cache.
    const tool = buildFusionDelegateTool(
      deps({ slotManager: { poolSize: () => 2 } }),
    );
    const result = await tool.run({ tasks: sixTasks(), maxWorkers: 6 }, ctx());
    expect(result.details.maxWorkers).toBe(2);
    expect(result.details.slotPoolSize).toBe(2);
  });

  it("ignores the slot pool for a worker leg without slot affinity", async () => {
    const tool = buildFusionDelegateTool(
      deps({
        slotManager: { poolSize: () => 1 },
        workerSupportsSlotAffinity: () => false,
        resolveRunMode: () => fusionMode({ cloudWorkers: 8 }),
      }),
    );
    const result = await tool.run({ tasks: sixTasks(), maxWorkers: 6 }, ctx());
    expect(result.details.maxWorkers).toBe(6);
    expect(result.details.slotPoolSize).toBeUndefined();
    expect(result.summary).not.toContain("localModels.managed.parallel");
    expect(result.summary).not.toContain("cloudWorkers");
  });

  it("hands the worker reasoning and cap to every worker turn, and prices the fan-out (F20)", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const tool = buildFusionDelegateTool(
      deps({
        runTurn: async (_session, _message, options) => {
          seen.push({ ...options });
          options.eventHook?.({
            type: "llm_event",
            event: {
              type: "llm_completed",
              completion: {
                content: "",
                reasoningContent: "",
                stop: true,
                truncated: false,
                timing: {
                  promptMs: 1,
                  predictedMs: 1,
                  promptTokens: 1,
                  predictedTokens: 1,
                },
                cacheHitTokens: 0,
                slotId: 0,
                modelId: "small",
                usage: {
                  promptTokens: 1_000_000,
                  completionTokens: 250_000,
                  totalTokens: 1_250_000,
                },
              },
            },
          });
          return turnResult();
        },
        resolveRunMode: () =>
          fusionMode({ workerReasoning: "low", workerMaxOutputTokens: 12_000 }),
        resolveWorkerPricing: (providerId, modelId) =>
          providerId === "local-llama" && modelId === "small"
            ? { input: 1, output: 4 }
            : undefined,
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({
      reasoningEffort: "low",
      maxOutputTokens: 12_000,
    });
    expect(result.summary).toContain(
      "cloud spend $4.00 on small (2,000,000 in / 500,000 out)",
    );
    expect(result.details.workerSpendUsd).toBeCloseTo(4);
  });

  it("sends no reasoning or cap and no spend line when nothing is configured or priced (F20)", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const tool = buildFusionDelegateTool(
      deps({
        runTurn: async (_session, _message, options) => {
          seen.push({ ...options });
          return turnResult();
        },
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(seen[0]).not.toHaveProperty("reasoningEffort");
    expect(seen[0]).not.toHaveProperty("maxOutputTokens");
    expect(result.summary).not.toContain("cloud spend");
    expect(result.details).not.toHaveProperty("workerSpendUsd");
  });

  /**
   * The local pool is divided by `workerReplyAllowance` (16 384), not by
   * the raw `completionMaxTokens`. A cap raised past it (96k for long
   * single-stream runs) is sent as the local workers' own, so no worker
   * writes past its share of the shared context; a cloud leg has no pool
   * and is not capped.
   */
  it("caps local workers at the reply allowance the pool was sized for", async () => {
    const before = process.env.ATOMIC_AGENT_LLAMA_MAX_TOKENS;
    process.env.ATOMIC_AGENT_LLAMA_MAX_TOKENS = "96000";
    resetConfigCache();
    try {
      const seen: Array<Record<string, unknown>> = [];
      const run = async (over: Partial<FusionDelegateDeps>) => {
        seen.length = 0;
        await buildFusionDelegateTool(
          deps({
            runTurn: async (_session, _message, options) => {
              seen.push({ ...options });
              return turnResult();
            },
            ...over,
          }),
        ).run({ tasks: TASKS }, ctx());
        return seen[0];
      };
      expect(await run({})).toMatchObject({ maxOutputTokens: 16_384 });
      expect(
        await run({ workerSupportsSlotAffinity: () => false }),
      ).not.toHaveProperty("maxOutputTokens");
      // The operator's own worker cap still wins.
      expect(
        await run({
          resolveRunMode: () => fusionMode({ workerMaxOutputTokens: 40_000 }),
        }),
      ).toMatchObject({ maxOutputTokens: 40_000 });
    } finally {
      if (before === undefined) delete process.env.ATOMIC_AGENT_LLAMA_MAX_TOKENS;
      else process.env.ATOMIC_AGENT_LLAMA_MAX_TOKENS = before;
      resetConfigCache();
    }
  });

  it("sizes a local worker's time limit from the measured speed, a cloud one from the ceiling (F19)", async () => {
    const limits: Array<number | undefined> = [];
    const capture = (over: Partial<FusionDelegateDeps>) =>
      buildFusionDelegateTool(
        deps({
          runTurn: async (_s, _m, options) => {
            limits.push(options.taskMaxDurationMs);
            return turnResult();
          },
          resolveRunMode: () => fusionMode({ workerTimeoutMs: 2_700_000 }),
          localTokensPerSecond: () => 10,
          ...over,
        }),
      );
    const task = {
      id: "t1",
      title: "One",
      instructions: "Do one",
      files: ["a.js", "b.js"],
    };
    // What the LOOP is handed is the worker's budget plus its queue
    // allowance (a third): the loop's clock starts at turn start, which
    // includes the wait for a slot, while the worker's own clock starts
    // at its first token.
    const withQueue = (ms: number): number => ms + Math.floor(ms / 3);
    await capture({}).run({ tasks: [task] }, ctx());
    expect(limits[0]).toBeGreaterThanOrEqual(withQueue(600_000));
    expect(limits[0]).toBeLessThan(withQueue(2_700_000));
    await capture({ workerSupportsSlotAffinity: () => false }).run(
      { tasks: [task] },
      ctx(),
    );
    expect(limits[1]).toBe(withQueue(2_700_000));
    await capture({ localTokensPerSecond: () => null }).run(
      { tasks: [task] },
      ctx(),
    );
    expect(limits[2]).toBe(withQueue(2_700_000));
  });

  it("clamps a cloud fan-out to cloudWorkers and says so (F21)", async () => {
    // A cloud leg has no slot pool, so before this the width was whatever
    // the model asked for — three workers from a one-worker config, and
    // no ceiling on forty. Default cap 4; the note names the knob.
    const tool = buildFusionDelegateTool(
      deps({
        slotManager: { poolSize: () => 1 },
        workerSupportsSlotAffinity: () => false,
      }),
    );
    const result = await tool.run({ tasks: sixTasks(), maxWorkers: 6 }, ctx());
    expect(result.details.maxWorkers).toBe(4);
    expect(result.details.requestedWorkers).toBe(6);
    expect(result.summary).toContain(
      "maxWorkers 6 was clamped to 4, the cloud worker cap (`llm.runMode.fusion.cloudWorkers`)",
    );
    // A call that names nothing keeps `workers` as its default, under the cap.
    const quiet = await tool.run({ tasks: sixTasks() }, ctx());
    expect(quiet.details.maxWorkers).toBe(3);
    expect(quiet.summary).not.toContain("cloudWorkers");
  });

  it("names both numbers and the knob when the pool is the binding constraint", async () => {
    // The orchestrator is the party that can adapt, so the note has to
    // reach its tool result and carry all three facts: what was wanted,
    // what actually ran at once, and the key that moves the second one.
    const tool = buildFusionDelegateTool(
      deps({ slotManager: { poolSize: () => 2 } }),
    );
    const result = await tool.run({ tasks: sixTasks(), maxWorkers: 6 }, ctx());
    expect(result.summary).toContain("6 workers' worth of work was sent");
    expect(result.summary).toContain("2 request slots");
    expect(result.summary).toContain("only 2 ran at a time");
    // The knob is still named, but as where the number comes from
    // rather than as something to go and raise: it is `"auto"` now.
    expect(result.summary).toContain("localModels.managed.parallel");
    expect(result.summary).toContain("comes from the machine");
  });

  it("says nothing about the pool when it was not what held the fan-out down", async () => {
    const tool = buildFusionDelegateTool(
      deps({ slotManager: { poolSize: () => 1 } }),
    );
    // One task on a one-slot server: the task count is the constraint,
    // and naming `parallel` would send the operator after the wrong knob.
    const solo = await tool.run({ tasks: [TASKS[0]!] }, ctx());
    expect(solo.summary).not.toContain("localModels.managed.parallel");
    // Two tasks on the same server: the pool really did serialise them.
    const pair = await tool.run({ tasks: TASKS }, ctx());
    expect(pair.summary).toContain("localModels.managed.parallel");
    expect(pair.summary).toContain("1 request slot,");
  });

  it("hands the parent turn's original request to every worker brief", async () => {
    const briefs: string[] = [];
    const asked: string[] = [];
    const tool = buildFusionDelegateTool(
      deps({
        resolveOriginalRequest: (sessionId) => {
          asked.push(sessionId);
          return "Build the whole snake game";
        },
        runTurn: async (_session, userMessage) => {
          briefs.push(userMessage);
          return turnResult();
        },
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(result.status).toBe("ok");
    expect(asked).toEqual(["s-parent"]);
    expect(briefs).toHaveLength(2);
    for (const brief of briefs) {
      expect(brief).toContain("ORIGINAL REQUEST — context only");
      expect(brief).toContain("Build the whole snake game");
    }
  });

  it("stays status:ok with partial results when workers fail", async () => {
    // An orchestrator handed a bare error learns nothing about which
    // parts survived, and partial results are the value of a fan-out.
    const tool = buildFusionDelegateTool(
      deps({
        runTurn: async (session) =>
          session.id.endsWith("1")
            ? Promise.reject(new Error("worker died"))
            : turnResult(),
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(result.status).toBe("ok");
    expect(result.details.outcome).toBe("partial");
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows.map((r) => r.status)).toEqual(["failed", "ok"]);
    expect(result.summary.split("\n")[0]).toBe("2 tasks: 1 ok, 1 failed");
    expect(result.summary).toContain("[t1] failed");
    expect(result.summary).toContain("[t2] ok");
  });

  it("reports all_ok when every task delivered", async () => {
    const result = await buildFusionDelegateTool(deps()).run(
      { tasks: TASKS },
      ctx(),
    );
    expect(result.status).toBe("ok");
    expect(result.details.outcome).toBe("all_ok");
  });

  it("sums the files every worker changed into details.diffstats, one row per path (ATO-1700)", async () => {
    // Discord, 21.11: after a fan-out the desktop showed no "Changed
    // files" card, because the workers' write results never reach the
    // chat's stream.
    const edit = (path: string, added: number, removed: number, tool = "os.fs.edit", status: "ok" | "error" = "ok") => ({
      type: "llm_event" as const,
      event: {
        type: "tool_call_executed" as const,
        result: {
          tool,
          status,
          summary: `edited ${path}`,
          details: { path, diffstat: { added, removed } },
          truncated: false,
        },
        batchIndex: 0,
        batchSize: 1,
      },
    });
    const tool = buildFusionDelegateTool(
      deps({
        runTurn: async (session, _message, options) => {
          if (session.id.endsWith("1")) {
            options.eventHook?.(edit("/repo/shared.ts", 3, 1));
            options.eventHook?.(edit("/repo/one.md", 10, 0, "os.fs.write"));
          } else {
            options.eventHook?.(edit("/repo/shared.ts", 2, 2));
            options.eventHook?.(edit("/repo/failed.ts", 7, 0, "os.fs.edit", "error"));
            options.eventHook?.(edit("/repo/ran.txt", 1, 0, "os.shell.run"));
          }
          options.eventHook?.({
            type: "llm_event",
            event: { type: "assistant_reply", text: "done" },
          });
          return turnResult();
        },
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(result.status).toBe("ok");
    expect(result.details.diffstats).toEqual([
      { path: "/repo/shared.ts", added: 5, removed: 3 },
      { path: "/repo/one.md", added: 10, removed: 0 },
    ]);
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows[0]?.diffstats).toEqual([
      { path: "/repo/shared.ts", added: 3, removed: 1 },
      { path: "/repo/one.md", added: 10, removed: 0 },
    ]);
    // The model reads the summary, never the list.
    expect(result.summary).not.toContain("diffstats");
  });

  it("leaves details.diffstats out when no worker changed a file (ATO-1700)", async () => {
    const result = await buildFusionDelegateTool(deps()).run({ tasks: TASKS }, ctx());
    expect(result.details).not.toHaveProperty("diffstats");
  });

  it("carries a worker's replaced input into the head line, the row and details.tasks (F43)", async () => {
    // Live, 2026-09-15: the worker's write result warned that it had
    // replaced the user's 2,401-row `sales.csv`; the orchestrator saw
    // the warning only inside the worker's prose block and merged.
    const replaced = {
      path: "/repo/sales.csv",
      display: "sales.csv",
      bytesBefore: 60_000,
      linesBefore: 2401,
      linesAfter: 9,
      shrunk: true,
      headerChanged: false,
      saved: "saved",
      copy: "1-sales.csv",
    };
    const tool = buildFusionDelegateTool(
      deps({
        runTurn: async (session, _message, options) => {
          if (session.id.endsWith("1")) {
            options.eventHook?.({
              type: "llm_event",
              event: {
                type: "tool_call_executed",
                result: {
                  tool: "os.fs.write",
                  status: "ok",
                  summary:
                    "⚠ replaced the user's file `sales.csv` (2,401 lines → 9); …",
                  details: { replaced },
                  truncated: false,
                },
                batchIndex: 0,
                batchSize: 1,
              },
            });
          }
          options.eventHook?.({
            type: "llm_event",
            event: { type: "assistant_reply", text: "done" },
          });
          return turnResult();
        },
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(result.status).toBe("ok");
    expect(result.details.outcome).toBe("all_ok");
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows[0]?.replacedInputs).toEqual([
      {
        path: "sales.csv",
        tool: "os.fs.write",
        bytesBefore: 60_000,
        linesBefore: 2401,
        linesAfter: 9,
        headerChanged: false,
        saved: "saved",
      },
    ]);
    expect(rows[1]?.replacedInputs).toBeUndefined();
    const lines = result.summary.split("\n");
    expect(lines[0]).toBe("2 tasks: 2 ok — 1 replaced input");
    expect(lines[1]).toBe(
      "- [t1] ok — One — replaced the user's file sales.csv (2,401 → 9 lines)",
    );
    expect(lines[2]).toBe("- [t2] ok — Two");
  });

  it("is status:error only when every task failed — the per-task rows still come back", async () => {
    // A fan-out where every worker died used to return `ok`; an
    // orchestrator reading the status merged nothing as something.
    const tool = buildFusionDelegateTool(
      deps({ runTurn: async () => Promise.reject(new Error("worker died")) }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(result.status).toBe("error");
    expect(result.details.outcome).toBe("all_failed");
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows.map((r) => r.status)).toEqual(["failed", "failed"]);
    expect(result.summary).toContain("2 tasks: 2 failed");
    expect(result.summary).toContain("[t1] failed");
    expect(result.summary).toContain("[t2] failed");
  });

  it("is status:error when every worker was cut off before its first token (ATO-234)", async () => {
    // Two local workers aborted before they said anything came back
    // `partial` and therefore `ok`: the UI drew "Delegated 2 tasks ✓"
    // and the planner read it as work to merge.
    vi.useFakeTimers();
    try {
      const tool = buildFusionDelegateTool(
        deps({
          runTurn: (_session, _message, options) =>
            new Promise<RunTurnResult>((resolve) => {
              options.signal?.addEventListener("abort", () =>
                resolve(turnResult({ reason: "cancelled", stepCount: 0 })),
              );
            }),
          probeSlotOccupancy: async () => ({ total: 4, busy: 2 }),
        }),
      );
      const pending = tool.run({ tasks: TASKS, maxWorkers: 2 }, ctx());
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      const result = await pending;
      expect(result.status).toBe("error");
      expect(result.details.outcome).toBe("all_failed");
      const rows = result.details.tasks as WorkerTaskResult[];
      expect(rows.map((r) => r.status)).toEqual(["queued", "queued"]);
      // Two slots of four were free: not a full server.
      for (const row of rows) {
        expect(row.hint).not.toMatch(/had no free slot/);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("survives an aborted orchestrator turn without throwing, and reports it as every task cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const tool = buildFusionDelegateTool(
      deps({
        runTurn: async () => {
          const err = new Error("This operation was aborted");
          err.name = "AbortError";
          throw err;
        },
      }),
    );
    const result = await tool.run(
      { tasks: TASKS },
      ctx({ signal: controller.signal }),
    );
    // Nothing was delivered, so the call itself is an error — but a
    // readable one, with the rows.
    expect(result.status).toBe("error");
    expect(result.details.outcome).toBe("all_failed");
    expect(
      (result.details.tasks as WorkerTaskResult[]).every(
        (r) => r.status === "cancelled",
      ),
    ).toBe(true);
  });

  it("does not fail the call when warming the backend throws", async () => {
    const tool = buildFusionDelegateTool(
      deps({
        warmWorkerBackend: async () => {
          throw new Error("llama-server is down");
        },
      }),
    );
    expect((await tool.run({ tasks: TASKS }, ctx())).status).toBe("ok");
  });
  it("asks the operator once per turn, not once per fan-out", async () => {
    // The operator's complaint, in one test: a turn that reviews and
    // re-delegates used to raise the same question on every pass.
    const asked: Array<{ category: string; resources?: readonly string[] }> =
      [];
    const scopes = new FanoutScopeRegistry();
    const d = deps({
      approvalRequired: true,
      approvals: {
        setSessionPolicy: () => {},
        clearSessionPolicy: () => {},
        fanoutScopes: scopes,
        request: async (req: {
          category: string;
          affectedResources?: readonly string[];
        }) => {
          asked.push({
            category: req.category,
            ...(req.affectedResources
              ? { resources: req.affectedResources }
              : {}),
          });
          return { approved: true };
        },
      } as unknown as FusionDelegateDeps["approvals"],
    });
    const tool = buildFusionDelegateTool(d);
    const tasks = [
      { id: "t1", title: "One", instructions: "Write /repo/src/a.js" },
    ];
    const first = await tool.run({ tasks }, ctx());
    expect(first.status).not.toBe("error");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.category).toBe("fusion_fanout");

    // The review pass: same turn, same directory, no second question.
    const second = await tool.run(
      {
        tasks: [{ id: "t2", title: "Two", instructions: "Fix /repo/src/a.js" }],
      },
      ctx(),
    );
    expect(second.status).not.toBe("error");
    expect(asked).toHaveLength(1);
  });

  function deciding(decision: Record<string, unknown>): {
    deps: FusionDelegateDeps;
    turns: () => number;
  } {
    let turns = 0;
    return {
      deps: deps({
        approvalRequired: true,
        runTurn: async () => {
          turns += 1;
          return turnResult();
        },
        approvals: {
          setSessionPolicy: () => {},
          clearSessionPolicy: () => {},
          fanoutScopes: new FanoutScopeRegistry(),
          request: async () => decision,
        } as unknown as FusionDelegateDeps["approvals"],
      }),
      turns: () => turns,
    };
  }
  const writeTask = [
    { id: "t1", title: "One", instructions: "Write /repo/src/a.js" },
  ];

  it("a fan-out the user declined tells the model it was their decision, and runs no worker", async () => {
    const { deps: d, turns } = deciding({ approved: false });
    const result = await buildFusionDelegateTool(d).run({ tasks: writeTask }, ctx());
    expect(result.status).toBe("error");
    expect(result.summary).toContain(
      "The user declined this fusion.delegate call (they pressed Deny)",
    );
    expect(result.summary).not.toContain("was not approved");
    expect(result.details).toMatchObject({
      reason: "fan-out-denied",
      deniedByUser: true,
    });
    expect(turns()).toBe(0);
  });

  it("a fan-out refused with nobody's decision never says the user declined", async () => {
    const { deps: d, turns } = deciding({
      approved: false,
      automatic: true,
      reason: "nobody is there",
    });
    const result = await buildFusionDelegateTool(d).run({ tasks: writeTask }, ctx());
    expect(result.status).toBe("error");
    expect(result.summary).toContain("the fan-out was not approved");
    expect(result.summary).toContain("refused without a decision from the user");
    expect(result.summary).toContain("nobody is there");
    expect(result.summary).not.toContain("declined");
    expect(turns()).toBe(0);
  });

  /**
   * ATO-225 by delegation: after the user pressed Deny on the
   * orchestrator's own write of a file, the turn's standing yes to a
   * fan-out into its directory would let the workers write it unasked.
   */
  function gateAnswering(): {
    gate: ApprovalGate;
    prompts: ApprovalRequest[];
    answer: (next: Omit<ApprovalDecision, "approvalId">) => void;
  } {
    const prompts: ApprovalRequest[] = [];
    let current: Omit<ApprovalDecision, "approvalId"> = { approved: true };
    const gate: ApprovalGate = new ApprovalGate({
      level: 1,
      emit: (req) => {
        prompts.push(req);
        const decision = current;
        queueMicrotask(() =>
          gate.resolve({ approvalId: req.approvalId, ...decision }),
        );
      },
    });
    return { gate, prompts, answer: (next) => (current = next) };
  }
  const denyOrchestratorWrite = async (gate: ApprovalGate) =>
    gate.request({
      sessionId: "s-parent",
      tool: "os.fs.write",
      category: "fs_write_workspace",
      reason: "write /repo/src/a.js",
      targetPaths: ["/repo/src/a.js"],
    });

  it("asks again before re-delegating into a directory where the user declined a file, and a no stays theirs", async () => {
    const { gate, prompts, answer } = gateAnswering();
    const tool = buildFusionDelegateTool(
      deps({ approvalRequired: true, approvals: gate }),
    );
    expect((await tool.run({ tasks: writeTask }, ctx())).status).not.toBe("error");
    answer({ approved: false });
    await denyOrchestratorWrite(gate);
    expect(prompts).toHaveLength(2);

    const redelegated = await tool.run({ tasks: writeTask }, ctx());
    expect(prompts).toHaveLength(3);
    expect(prompts[2]?.tool).toBe("fusion.delegate");
    expect(redelegated.status).toBe("error");
    expect(redelegated.details).toMatchObject({ deniedByUser: true });

    // The same fan-out again is refused unasked, and still reads as the
    // user's decision rather than "the fan-out was not approved".
    const again = await tool.run({ tasks: writeTask }, ctx());
    expect(prompts).toHaveLength(3);
    expect(again.status).toBe("error");
    expect(again.summary).toContain(
      "fusion.delegate was not run: the user already declined this same call earlier in this turn, so it was not asked again.",
    );
    expect(again.summary).not.toContain("was not approved");
    expect(again.details).toMatchObject({ deniedByUser: true });
  });

  it("a yes to the re-delegation, asked knowing, is the newer answer for the turn", async () => {
    const { gate, prompts, answer } = gateAnswering();
    const tool = buildFusionDelegateTool(
      deps({ approvalRequired: true, approvals: gate }),
    );
    await tool.run({ tasks: writeTask }, ctx());
    answer({ approved: false });
    await denyOrchestratorWrite(gate);
    answer({ approved: true });
    expect((await tool.run({ tasks: writeTask }, ctx())).status).not.toBe("error");
    expect(prompts).toHaveLength(3);
    expect(gate.hasDeclinedUnder("s-parent", ["/repo/src"])).toBe(false);
    // The review pass rides the standing yes again.
    expect((await tool.run({ tasks: writeTask }, ctx())).status).not.toBe("error");
    expect(prompts).toHaveLength(3);
  });

  describe("with a contract", () => {
    const CONTRACT = {
      owners: { "js/ship.js": "t1", "index.html": "t2" },
      provides: [
        { task: "t1", kind: "symbol", name: "HD.Ship", in: "js/ship.js" },
        { task: "t1", kind: "symbol", name: "HD.Ship.reset", in: "js/ship.js" },
        { task: "t2", kind: "id", name: "btn-launch", in: "index.html" },
      ],
      requires: [{ task: "t2", name: "HD.Ship" }],
      checks: [
        {
          task: "t1",
          kind: "command",
          cmd: "node",
          args: ["--check", "js/ship.js"],
        },
        { task: "t2", kind: "page", path: "index.html", checks: ["no errors"] },
        { kind: "command", cmd: "npm", args: ["test"] },
      ],
    };

    function fixture(): string {
      const dir = mkdtempSync(join(tmpdir(), "fusion-delegate-contract-"));
      mkdirSync(join(dir, "js"));
      writeFileSync(join(dir, "js", "ship.js"), "HD.Ship = class {};");
      writeFileSync(
        join(dir, "index.html"),
        '<button id="launch-btn"></button>',
      );
      return dir;
    }

    it("briefs every worker with it, checks presence on disk and runs the checks through the injected runner", async () => {
      const dir = fixture();
      try {
        const briefs: string[] = [];
        const runChecks = vi.fn(
          async (
            specs: readonly Record<string, unknown>[],
            runCtx: { workingDir: string },
          ) => ({
            ok: false,
            results: specs.map((spec) =>
              spec.kind === "page"
                ? {
                    ok: false,
                    summary:
                      "no errors: 1 pageerror — ReferenceError: p is not defined",
                  }
                : { ok: true, summary: `${runCtx.workingDir}: exit 0` },
            ),
          }),
        );
        const tool = buildFusionDelegateTool(
          deps({
            workingDir: dir,
            runChecks,
            runTurn: async (_session, userMessage) => {
              briefs.push(userMessage);
              return turnResult();
            },
          }),
        );
        const result = await tool.run(
          { tasks: TASKS, contract: CONTRACT },
          ctx({ workingDir: dir }),
        );
        expect(briefs).toHaveLength(2);
        expect(briefs[0]).toContain(
          "CONTRACT — the interface between the parts",
        );
        expect(briefs[0]).toContain(
          "You provide: symbol HD.Ship in js/ship.js; symbol HD.Ship.reset in js/ship.js",
        );
        expect(briefs[1]).toContain(
          "You may rely on: HD.Ship (symbol from t1 in js/ship.js)",
        );

        // The runner sees the specs without their `task` key, and the call's cwd.
        expect(runChecks).toHaveBeenCalledTimes(1);
        expect(runChecks.mock.calls[0]![0]).toEqual([
          { kind: "command", cmd: "node", args: ["--check", "js/ship.js"] },
          { kind: "page", path: "index.html", checks: ["no errors"] },
          { kind: "command", cmd: "npm", args: ["test"] },
        ]);
        expect(runChecks.mock.calls[0]![1].workingDir).toBe(dir);

        // Presence: `HD.Ship.reset` was never written; the id is spelled the other way.
        const lines = result.summary.split("\n");
        // t2 requires what t1 provides, so t2 ran in a second wave (F45).
        expect(lines[0]).toBe("2 tasks in 2 waves (t1 → t2): 1 ok, 1 failed");
        expect(lines[1]).toBe(
          "contract: 2 missing — [t1] symbol HD.Ship.reset not in js/ship.js; [t2] id btn-launch not in index.html; call-level checks: 1 of 1 passed",
        );
        expect(lines[2]).toBe(
          "- [t1] ok — One — checks: 1 of 1 passed — contract: symbol HD.Ship.reset not in js/ship.js",
        );
        // The task whose declared check failed is `failed`, with the verdict as its error.
        expect(lines[3]).toBe(
          "- [t2] failed — Two — error: checks: no errors: 1 pageerror — ReferenceError: p is not defined — checks: 1 of 1 failed — contract: id btn-launch not in index.html",
        );
        const rows = result.details.tasks as WorkerTaskResult[];
        expect(rows.map((r) => r.status)).toEqual(["ok", "failed"]);
        const report = result.details.contract as {
          findings: unknown[];
          checks: unknown[];
        };
        expect(report.findings).toHaveLength(3);
        expect(report.checks).toHaveLength(3);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("calls a provide's example after the fan-out and fails its producer on a mismatch (ATO-1362)", async () => {
      const dir = fixture();
      try {
        writeFileSync(join(dir, "js", "phys.js"), "export const PHYS = {};");
        const runChecks = vi.fn(
          async (specs: readonly Record<string, unknown>[]) => ({
            ok: false,
            results: specs.map((spec) =>
              Array.isArray(spec.args) && spec.args[0] === "--input-type=module"
                ? {
                    ok: false,
                    summary:
                      'verify.run command: FAILED\nexample: expect was false for r = [{"o":{"x":9}}]',
                  }
                : { ok: true, summary: "exit 0" },
            ),
          }),
        );
        const tool = buildFusionDelegateTool(deps({ workingDir: dir, runChecks }));
        const result = await tool.run(
          {
            tasks: TASKS,
            contract: {
              provides: [
                {
                  task: "t1",
                  kind: "symbol",
                  name: "PHYS",
                  in: "js/phys.js",
                  shape: "corners(b) -> [{w: world point, o: local offset}]",
                  example: {
                    call: "PHYS.corners({x:10,y:10,w:2,h:2,a:0})",
                    expect: "r.every(c => Math.abs(c.w.x - 10) <= 1)",
                  },
                },
              ],
              requires: [{ task: "t2", name: "PHYS" }],
              checks: [{ task: "t2", kind: "command", cmd: "node", args: ["--check", "js/phys.js"] }],
            },
          },
          ctx({ workingDir: dir }),
        );
        // The declared check first, then the example — one runner call.
        expect(runChecks).toHaveBeenCalledTimes(1);
        const specs = runChecks.mock.calls[0]![0];
        expect(specs).toHaveLength(2);
        expect(specs[0]).toEqual({ kind: "command", cmd: "node", args: ["--check", "js/phys.js"] });
        expect(specs[1]).toMatchObject({ kind: "command", cmd: "node" });
        const rows = result.details.tasks as WorkerTaskResult[];
        expect(rows.map((r) => r.status)).toEqual(["failed", "ok"]);
        expect(rows[0]!.error).toMatch(/^checks: .*expect was false/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("runs only the old name checks, with no failure and no warning, for a contract with no shape or example (ATO-1362)", async () => {
      const dir = fixture();
      try {
        writeFileSync(join(dir, "js", "phys.js"), "export const PHYS = {};");
        const runChecks = vi.fn(
          async (specs: readonly Record<string, unknown>[]) => ({
            ok: true,
            results: specs.map(() => ({ ok: true, summary: "exit 0" })),
          }),
        );
        const tool = buildFusionDelegateTool(deps({ workingDir: dir, runChecks }));
        const result = await tool.run(
          {
            tasks: TASKS,
            contract: {
              provides: [{ task: "t1", kind: "symbol", name: "PHYS", in: "js/phys.js" }],
              requires: [{ task: "t2", name: "PHYS" }],
              checks: [{ task: "t2", kind: "command", cmd: "node", args: ["--check", "js/phys.js"] }],
            },
          },
          ctx({ workingDir: dir }),
        );
        // Exactly the declared spec: no extra example run.
        expect(runChecks).toHaveBeenCalledTimes(1);
        expect(runChecks.mock.calls[0]![0]).toEqual([
          { kind: "command", cmd: "node", args: ["--check", "js/phys.js"] },
        ]);
        const rows = result.details.tasks as WorkerTaskResult[];
        expect(rows.map((r) => r.status)).toEqual(["ok", "ok"]);
        expect(rows.every((r) => r.error === undefined)).toBe(true);
        // The name check ran and passed; nothing about a missing shape or example.
        const report = result.details.contract as { findings: { present: boolean }[]; warnings?: string[] };
        expect(report.findings).toEqual([expect.objectContaining({ name: "PHYS", present: true })]);
        expect(report.warnings ?? []).toEqual([]);
        expect(result.summary).not.toMatch(/shape|example/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("does not accuse cancelled tasks of missing their provides", async () => {
      // Live, run2-attempt0: a 34.5-minute fan-out ended `all_failed`
      // with every task cancelled — three of them after 0 steps — and
      // the summary still led with "9 missing — symbol Cam not in
      // scenes/js/camera.js". The files were absent because nobody had
      // started, which is the turn's story, not the workers'.
      const dir = fixture();
      const controller = new AbortController();
      controller.abort();
      try {
        const tool = buildFusionDelegateTool(
          deps({
            workingDir: dir,
            runTurn: async () => {
              const err = new Error("This operation was aborted");
              err.name = "AbortError";
              throw err;
            },
          }),
        );
        const result = await tool.run(
          { tasks: TASKS, contract: CONTRACT },
          ctx({ workingDir: dir, signal: controller.signal }),
        );
        const rows = result.details.tasks as WorkerTaskResult[];
        expect(rows.every((r) => r.status === "cancelled")).toBe(true);
        const line = result.summary
          .split("\n")
          .find((l) => l.startsWith("contract: "))!;
        expect(line).not.toContain("missing");
        expect(line).toContain(
          "3 provides not checked — the turn was cancelled",
        );
        // And no `contract:` note lands on a row that never ran.
        for (const row of rows) expect(row.notes ?? []).toEqual([]);
        const report = result.details.contract as { findings: unknown[] };
        expect(report.findings).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("reports declared checks as not run when no runner is wired, and never fails a task on them", async () => {
      const dir = fixture();
      try {
        const tool = buildFusionDelegateTool(deps({ workingDir: dir }));
        const result = await tool.run(
          { tasks: TASKS, contract: CONTRACT },
          ctx({ workingDir: dir }),
        );
        expect(result.summary.split("\n")[1]).toContain(
          "3 checks not run — no check runner is wired",
        );
        const rows = result.details.tasks as WorkerTaskResult[];
        expect(rows.map((r) => r.status)).toEqual(["ok", "ok"]);
        expect(rows[0]).not.toHaveProperty("checks");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("runs a contract whose require has no provider and whose provide cannot be checked, warning everyone instead of refusing", async () => {
      // Live, 2026-09-15: the third and fourth consecutive refusals of
      // one fan-out, ~4–5 minutes of local generation each, were these
      // two. Neither stops a worker from working, so the call runs and
      // the notes travel with it — into every brief, onto the
      // `contract:` line, into the details.
      const dir = fixture();
      try {
        const briefs: string[] = [];
        const tool = buildFusionDelegateTool(
          deps({
            workingDir: dir,
            runTurn: async (_session, userMessage) => {
              briefs.push(userMessage);
              return turnResult();
            },
          }),
        );
        const result = await tool.run(
          {
            tasks: [
              { id: "t1", title: "One", instructions: "x" },
              { id: "organize", instructions: "y" },
            ],
            contract: {
              provides: [
                {
                  task: "t1",
                  kind: "symbol",
                  name: "HD.Ship",
                  in: "js/ship.js",
                },
                { task: "organize", kind: "other", name: "done" },
              ],
              requires: [{ task: "t1", name: "organized_files" }],
            },
          },
          ctx({ workingDir: dir }),
        );
        const provideNote =
          'provides "done" (task organize) cannot be checked: no `in`, no owned path, no declared files';
        const requireNote =
          'requires "organized_files" (task t1) has no provider — nothing produces it';
        expect(result.status).toBe("ok");
        expect(briefs).toHaveLength(2);
        for (const brief of briefs) {
          expect(brief).toContain(`contract: ${provideNote}`);
          expect(brief).toContain(`contract: ${requireNote}`);
          expect(brief).toContain("- [organize] other done");
        }
        expect(briefs[0]).toContain(
          "You may rely on: nothing from the other parts",
        );
        const lines = result.summary.split("\n");
        expect(lines[0]).toBe("2 tasks: 2 ok");
        expect(lines[1]).toBe(
          `contract: all 1 provide present; ${provideNote}; ${requireNote}`,
        );
        expect(lines[2]).toBe("- [t1] ok — One");
        // The title-less task is labelled by its id.
        expect(lines[3]).toBe("- [organize] ok — organize");
        const report = result.details.contract as {
          findings: unknown[];
          warnings: string[];
        };
        // The uncheckable provide got no finding — nothing was searched.
        expect(report.findings).toHaveLength(1);
        expect(report.warnings).toEqual([provideNote, requireNote]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("refuses a malformed call with every problem named at once, before any worker runs", async () => {
      const runTurn = vi.fn(async () => turnResult());
      const tool = buildFusionDelegateTool(deps({ runTurn }));
      const result = await tool.run(
        {
          tasks: [
            { id: "a" },
            { id: "b", instructions: "x", files: ["ok.js", 3] },
          ],
          contract: { provides: [{ task: "ghost", kind: "file", name: "x" }] },
        },
        ctx(),
      );
      expect(result.status).toBe("error");
      expect(result.summary).toContain(
        "validation: tasks[0].instructions must be a non-empty string; " +
          "tasks[1].files[1] must be a non-empty string; " +
          'contract.provides[0].task names unknown task "ghost"',
      );
      expect(runTurn).not.toHaveBeenCalled();
    });

    it("rejects a contract that does not bind the tasks, before any worker runs", async () => {
      const runTurn = vi.fn(async () => turnResult());
      const tool = buildFusionDelegateTool(deps({ runTurn }));
      const result = await tool.run(
        {
          tasks: TASKS,
          contract: { provides: [{ task: "ghost", kind: "file", name: "a" }] },
        },
        ctx(),
      );
      expect(result.status).toBe("error");
      expect(result.summary).toContain(
        'contract.provides[0].task names unknown task "ghost"',
      );
      expect(runTurn).not.toHaveBeenCalled();
    });
  });

  describe("waves ordered by the contract (F45)", () => {
    it("is byte-identical without a contract: one wave, no wave plan on the head line or in the details", async () => {
      const tool = buildFusionDelegateTool(deps());
      // Pin the tie for the snapshot. Real sub-millisecond workers can finish in either order.
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
      const result = await tool.run({ tasks: TASKS, maxWorkers: 2 }, ctx()).finally(() => clock.mockRestore());
      const rows = (result.details.tasks as WorkerTaskResult[]).map(
        // Both are wall-clock readings and neither is what this snapshot
        // is pinning.
        ({ durationMs: _ms, queueWaitMs: _q, ...row }) => row,
      );
      // The critical-path line (ATO-1586) closes every fan-out; it is
      // built from those wall-clock readings, so it is checked by shape.
      const pathLine =
        /\nCritical path \d+s \(tasks t[12]\), total work \d+s, idle local slot \d+s\.$/;
      expect(result.summary).toMatch(pathLine);
      expect(result.summary.replace(pathLine, "")).toMatchInlineSnapshot(`
        "2 tasks: 2 ok
        - [t1] ok — One
        - [t2] ok — Two
        timing: 0s wall, peak 2/2, slowest [t1] 0s
        [t1] ok — One (1 steps, 0s, 0 tool calls, 0 errors)
        (the worker produced no reply)
        [t2] ok — Two (1 steps, 0s, 0 tool calls, 0 errors)
        (the worker produced no reply)"
      `);
      expect(result.details).not.toHaveProperty("waves");
      const { criticalPath, wallMs, slowestTaskMs, queueSumMs, peakWorkers, ...details } = result.details;
      const measured = result.details.tasks as WorkerTaskResult[];
      expect(peakWorkers).toBe(2);
      expect(wallMs).toBeGreaterThanOrEqual(0);
      expect(slowestTaskMs).toEqual(Math.max(...measured.map(t => t.durationMs)));
      expect(queueSumMs).toEqual(measured.reduce((n,t) => n + (t.queueWaitMs ?? 0), 0));
      expect(criticalPath).toMatchObject({ tasks: [expect.stringMatching(/^t[12]$/)] });
      expect({ ...details, tasks: rows }).toMatchInlineSnapshot(`
        {
          "maxWorkers": 2,
          "outcome": "all_ok",
          "requestedWorkers": 2,
          "slotPoolSize": 4,
          "tasks": [
            {
              "id": "t1",
              "reply": "",
              "status": "ok",
              "stepCount": 1,
              "title": "One",
              "tools": {
                "byTool": {},
                "calls": 0,
                "errors": 0,
                "writes": 0,
              },
            },
            {
              "id": "t2",
              "reply": "",
              "status": "ok",
              "stepCount": 1,
              "title": "Two",
              "tools": {
                "byTool": {},
                "calls": 0,
                "errors": 0,
                "writes": 0,
              },
            },
          ],
        }
      `);
    });

    /** The live pipeline: `analyze` provides the manifest both others require. */
    const PIPELINE = [
      {
        id: "analyze",
        title: "Analyze",
        instructions: "a",
        files: ["manifest.json"],
      },
      { id: "organize", title: "Organize", instructions: "o" },
      { id: "index", title: "Index", instructions: "i" },
    ];
    const PIPELINE_CONTRACT = {
      provides: [{ task: "analyze", kind: "file", name: "manifest.json" }],
      requires: [
        { task: "organize", name: "manifest.json" },
        { task: "index", name: "manifest.json" },
      ],
    };

    /**
     * A fake `runTurn` that records, for each worker, which siblings had
     * already RESOLVED when it started, and how many were in flight.
     */
    function ordering(
      over: {
        reasonFor?: (taskId: string) => RunTurnResult["reason"];
        briefs?: string[];
      } = {},
    ) {
      const started: string[] = [];
      const resolvedBefore: Record<string, string[]> = {};
      const resolved: string[] = [];
      let inFlight = 0;
      let peakInFlight = 0;
      const runTurn: FusionDelegateDeps["runTurn"] = async (session, brief) => {
        const taskId = (
          session.metadata as { fusionWorker: { taskId: string } }
        ).fusionWorker.taskId;
        started.push(taskId);
        over.briefs?.push(brief);
        resolvedBefore[taskId] = [...resolved];
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
        resolved.push(taskId);
        return turnResult({ reason: over.reasonFor?.(taskId) ?? "reply" });
      };
      return { runTurn, started, resolvedBefore, peak: () => peakInFlight };
    }

    it("runs the dependents in a second wave, after the provider's turn resolved", async () => {
      const fake = ordering();
      const tool = buildFusionDelegateTool(deps({ runTurn: fake.runTurn }));
      const result = await tool.run(
        { tasks: PIPELINE, contract: PIPELINE_CONTRACT, maxWorkers: 3 },
        ctx(),
      );
      expect(fake.started).toEqual(["analyze", "organize", "index"]);
      expect(fake.resolvedBefore.analyze).toEqual([]);
      expect(fake.resolvedBefore.organize).toEqual(["analyze"]);
      expect(fake.resolvedBefore.index).toEqual(["analyze"]);
      // The second wave still ran two wide.
      expect(fake.peak()).toBe(2);
      expect(result.status).toBe("ok");
      const lines = result.summary.split("\n");
      expect(lines[0]).toBe(
        "3 tasks in 2 waves (analyze → organize, index): 2 ok, 1 failed",
      );
      expect(result.details.waves).toEqual([
        ["analyze"],
        ["organize", "index"],
      ]);
      // Rows keep the caller's order, whatever wave each ran in.
      expect(
        (result.details.tasks as WorkerTaskResult[]).map((r) => r.id),
      ).toEqual(["analyze", "organize", "index"]);
    });

    it("bounds each wave by maxWorkers", async () => {
      const fake = ordering();
      const tool = buildFusionDelegateTool(deps({ runTurn: fake.runTurn }));
      const tasks = [
        ...PIPELINE,
        { id: "report", title: "Report", instructions: "r" },
      ];
      const contract = {
        ...PIPELINE_CONTRACT,
        requires: [
          ...PIPELINE_CONTRACT.requires,
          { task: "report", name: "manifest.json" },
        ],
      };
      const result = await tool.run({ tasks, contract, maxWorkers: 2 }, ctx());
      expect(fake.started).toEqual(["analyze", "organize", "index", "report"]);
      expect(fake.resolvedBefore.report).toContain("analyze");
      expect(fake.peak()).toBe(2);
      expect(result.details.waves).toEqual([
        ["analyze"],
        ["organize", "index", "report"],
      ]);
      expect(result.summary.split("\n")[0]).toBe(
        "4 tasks in 2 waves (analyze → organize, index, report): 3 ok, 1 failed",
      );
    });

    it("still runs a dependent whose provider did not deliver, warning it and the orchestrator", async () => {
      const briefs: string[] = [];
      const fake = ordering({
        briefs,
        reasonFor: (taskId) => (taskId === "analyze" ? "failed" : "reply"),
      });
      const tool = buildFusionDelegateTool(deps({ runTurn: fake.runTurn }));
      const result = await tool.run(
        { tasks: PIPELINE, contract: PIPELINE_CONTRACT },
        ctx(),
      );
      const organizeNote =
        "task organize depends on analyze, which ended failed";
      const indexNote = "task index depends on analyze, which ended failed";
      expect(fake.started).toEqual(["analyze", "organize", "index"]);
      // The provider's own brief carried no such note; the dependents' do.
      expect(briefs[0]).not.toContain("depends on");
      expect(briefs[1]).toContain(`contract: ${organizeNote}`);
      expect(briefs[1]).toContain(`contract: ${indexNote}`);
      expect(briefs[2]).toContain(`contract: ${indexNote}`);
      const lines = result.summary.split("\n");
      expect(lines[0]).toBe(
        "3 tasks in 2 waves (analyze → organize, index): 2 ok, 1 failed",
      );
      expect(lines[1]).toBe(
        `contract: 1 missing — [analyze] file manifest.json does not exist; ${organizeNote}; ${indexNote}`,
      );
      expect(
        (result.details.tasks as WorkerTaskResult[]).map((r) => r.status),
      ).toEqual(["failed", "ok", "ok"]);
      const report = result.details.contract as { warnings: string[] };
      expect(report.warnings).toEqual([organizeNote, indexNote]);
    });

    it("runs a cyclic contract as one wave, in the order given, with a warning", async () => {
      const briefs: string[] = [];
      const fake = ordering({ briefs });
      const tool = buildFusionDelegateTool(deps({ runTurn: fake.runTurn }));
      const result = await tool.run(
        {
          tasks: [
            { id: "a", title: "A", instructions: "a" },
            { id: "b", title: "B", instructions: "b" },
          ],
          contract: {
            provides: [
              { task: "a", kind: "file", name: "a.txt" },
              { task: "b", kind: "file", name: "b.txt" },
            ],
            requires: [
              { task: "a", name: "b.txt" },
              { task: "b", name: "a.txt" },
            ],
          },
          maxWorkers: 2,
        },
        ctx(),
      );
      const note =
        "requires form a cycle (a → b → a), so the tasks run in one wave in the order given";
      expect(fake.started).toEqual(["a", "b"]);
      expect(fake.peak()).toBe(2);
      for (const brief of briefs) expect(brief).toContain(`contract: ${note}`);
      expect(result.details.waves).toEqual([["a", "b"]]);
      const lines = result.summary.split("\n");
      expect(lines[0]).toBe("2 tasks in 1 wave (a, b): 2 ok");
      expect(lines[1]).toContain(note);
      expect(
        (result.details.contract as { warnings: string[] }).warnings,
      ).toEqual([note]);
    });

    it("orders nothing when the requires name nothing any task provides", async () => {
      const fake = ordering();
      const tool = buildFusionDelegateTool(deps({ runTurn: fake.runTurn }));
      const result = await tool.run(
        {
          tasks: PIPELINE,
          contract: { requires: [{ task: "organize", name: "ghost" }] },
          maxWorkers: 3,
        },
        ctx(),
      );
      expect(fake.peak()).toBe(3);
      expect(result.details).not.toHaveProperty("waves");
      expect(result.summary.split("\n")[0]).toBe("3 tasks: 2 ok, 1 failed");
    });
  });

  it("asks again when a later fan-out reaches outside what was approved", async () => {
    const asked: string[] = [];
    const scopes = new FanoutScopeRegistry();
    const d = deps({
      approvalRequired: true,
      approvals: {
        setSessionPolicy: () => {},
        clearSessionPolicy: () => {},
        fanoutScopes: scopes,
        request: async (req: { affectedResources?: readonly string[] }) => {
          asked.push((req.affectedResources ?? []).join(","));
          return { approved: true };
        },
      } as unknown as FusionDelegateDeps["approvals"],
    });
    const tool = buildFusionDelegateTool(d);
    await tool.run(
      {
        tasks: [
          { id: "t1", title: "One", instructions: "x", files: ["/repo/a.js"] },
        ],
      },
      ctx(),
    );
    await tool.run(
      {
        tasks: [
          {
            id: "t2",
            title: "Two",
            instructions: "x",
            files: [resolve("/elsewhere/b.js")],
          },
        ],
      },
      ctx(),
    );
    expect(asked).toHaveLength(2);
  });
});

describe("fusion.delegate — contract inputs (F51)", () => {
  it("declares the contract's inputs to every worker session before its turn and clears them after", async () => {
    const log: string[] = [];
    const tool = buildFusionDelegateTool(
      deps({
        declaredInputs: {
          declare: (sessionId, paths) =>
            log.push(`declare ${sessionId} ${paths.join(",")}`),
          clear: (sessionId) => log.push(`clear ${sessionId}`),
        },
        runTurn: async (session, userMessage) => {
          log.push(
            `turn ${session.id} ${userMessage.includes("never replace; os.fs.write on one is refused):\n- sales.csv") ? "briefed" : "unbriefed"}`,
          );
          return turnResult();
        },
      }),
    );
    const result = await tool.run(
      { tasks: TASKS, contract: { inputs: ["sales.csv", "js/*.js"] } },
      ctx(),
    );
    expect(result.status).toBe("ok");
    const input = resolve("/repo", "sales.csv");
    for (const id of ["s-w-1", "s-w-2"]) {
      const declared = log.indexOf(`declare ${id} ${input}`);
      const turned = log.indexOf(`turn ${id} briefed`);
      const cleared = log.indexOf(`clear ${id}`);
      expect(declared).toBeGreaterThanOrEqual(0);
      expect(turned).toBeGreaterThan(declared);
      expect(cleared).toBeGreaterThan(turned);
    }
    expect(log).toHaveLength(6);
  });
});

describe("fusion.delegate models by role (ATO-943)", () => {
  const roles: NonNullable<ResolvedRunMode["roles"]> = {
    byRole: {
      build: { providerId: "or-coder", model: "qwen-coder", local: false },
      utility: { providerId: "local-llama", model: "small", local: true },
      review: { providerId: "or-sonnet", model: "sonnet", local: false },
    },
    mixLocalModels: false,
    localLegProviderIds: ["local-llama"],
  };
  const affine = (providerId: string): boolean =>
    providerId === "local-llama" || providerId === "other-llama";

  it("runs each task on its role's model and says so on the row", async () => {
    const pins = new Map<string, string | undefined>();
    const result = await buildFusionDelegateTool(
      deps({
        resolveRunMode: () => fusionMode({ roles }),
        workerSupportsSlotAffinity: affine,
        runTurn: async (session, _msg, options) => {
          const meta = session.metadata?.fusionWorker as { taskId: string };
          pins.set(meta.taskId, options.providerId);
          return turnResult();
        },
      }),
    ).run(
      {
        tasks: [
          { id: "b", instructions: "build it", role: "build" },
          { id: "u", instructions: "rename", role: "utility" },
          { id: "d", instructions: "plain" },
          { id: "m", instructions: "check", model: "sonnet" },
        ],
      },
      ctx(),
    );
    expect(result.status).toBe("ok");
    expect(Object.fromEntries(pins)).toEqual({
      b: "or-coder",
      u: "local-llama",
      d: "local-llama",
      m: "or-sonnet",
    });
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows.map((r) => r.id)).toEqual(["b", "u", "d", "m"]);
    expect(rows[0]).toMatchObject({ model: "qwen-coder", modelRole: "build" });
    expect(rows[0]!.notes).toContain("ran on qwen-coder (role build)");
    expect(rows[1]).toMatchObject({ model: "small", modelRole: "utility" });
    expect(rows[2]).toMatchObject({ model: "small" });
    expect(rows[3]).toMatchObject({ model: "sonnet" });
  });

  it("asks each leg's provider for its turn model on the wire (ATO-1560)", async () => {
    const asked = new Map<string, string | undefined>();
    const withTurns: NonNullable<ResolvedRunMode["roles"]> = {
      ...roles,
      byRole: {
        ...roles.byRole,
        build: { providerId: "or-coder", model: "qwen-coder", turnModel: "qwen/qwen3-coder", local: false },
      },
    };
    const result = await buildFusionDelegateTool(
      deps({
        resolveRunMode: () => fusionMode({ roles: withTurns, workerTurnModel: "qwen3.8-27b" }),
        workerSupportsSlotAffinity: affine,
        runTurn: async (session, _msg, options) => {
          const meta = session.metadata?.fusionWorker as { taskId: string };
          asked.set(meta.taskId, options.model);
          return turnResult();
        },
      }),
    ).run(
      {
        tasks: [
          { id: "b", instructions: "build it", role: "build" },
          { id: "d", instructions: "plain" },
          { id: "r", instructions: "check", role: "review" },
        ],
      },
      ctx(),
    );
    expect(result.status).toBe("ok");
    expect(Object.fromEntries(asked)).toEqual({
      b: "qwen/qwen3-coder",
      d: "qwen3.8-27b",
      r: undefined,
    });
  });

  it("runs two roles on one shared provider entry with a model each", async () => {
    const asked = new Map<string, [string | undefined, string | undefined]>();
    // One OpenRouter entry serving review and plan, a model each (roleModels).
    const shared: NonNullable<ResolvedRunMode["roles"]> = {
      byRole: {
        review: { providerId: "openrouter", model: "deepseek/deepseek-v4.1", turnModel: "deepseek/deepseek-v4.1", local: false },
        plan: { providerId: "openrouter", model: "anthropic/claude-opus-5.5", turnModel: "anthropic/claude-opus-5.5", local: false },
      },
      mixLocalModels: false,
      localLegProviderIds: ["local-llama"],
    };
    const result = await buildFusionDelegateTool(
      deps({
        resolveRunMode: () => fusionMode({ roles: shared }),
        workerSupportsSlotAffinity: affine,
        runTurn: async (session, _msg, options) => {
          const meta = session.metadata?.fusionWorker as { taskId: string };
          asked.set(meta.taskId, [options.providerId, options.model]);
          return turnResult();
        },
      }),
    ).run(
      {
        tasks: [
          { id: "r", instructions: "check", role: "review" },
          { id: "p", instructions: "outline", role: "plan" },
        ],
      },
      ctx(),
    );
    expect(result.status).toBe("ok");
    // Keyed by provider alone, both tasks would run on the first model.
    expect(Object.fromEntries(asked)).toEqual({
      r: ["openrouter", "deepseek/deepseek-v4.1"],
      p: ["openrouter", "anthropic/claude-opus-5.5"],
    });
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows[0]).toMatchObject({ model: "deepseek/deepseek-v4.1", modelRole: "review" });
    expect(rows[1]).toMatchObject({ model: "anthropic/claude-opus-5.5", modelRole: "plan" });
  });

  it("keeps one failure breaker per model on a shared provider entry", async () => {
    // Review's model breaks the tool-call protocol (a blocker). Keyed by
    // provider alone, that breaker would also stop plan's tasks on the
    // same entry, though plan runs a different, healthy model.
    const shared: NonNullable<ResolvedRunMode["roles"]> = {
      byRole: {
        review: { providerId: "openrouter", model: "broken/model", turnModel: "broken/model", local: false },
        plan: { providerId: "openrouter", model: "healthy/model", turnModel: "healthy/model", local: false },
      },
      mixLocalModels: false,
      localLegProviderIds: ["local-llama"],
    };
    const ran: string[] = [];
    const result = await buildFusionDelegateTool(
      deps({
        resolveRunMode: () => fusionMode({ roles: shared }),
        workerSupportsSlotAffinity: affine,
        runTurn: async (session, _msg, options) => {
          const meta = session.metadata?.fusionWorker as { taskId: string };
          ran.push(meta.taskId);
          if (options.model === "broken/model") {
            throw new Error("invalid tool-call JSON: oops");
          }
          return turnResult();
        },
      }),
    ).run(
      {
        tasks: [
          { id: "r1", instructions: "check one", role: "review" },
          { id: "r2", instructions: "check two", role: "review" },
          { id: "p1", instructions: "outline one", role: "plan" },
          { id: "p2", instructions: "outline two", role: "plan" },
        ],
      },
      ctx(),
    );
    const rows = result.details.tasks as WorkerTaskResult[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get("r1")?.status).toBe("failed");
    // Plan's leg never tripped: both of its tasks started and finished.
    expect(ran).toEqual(expect.arrayContaining(["p1", "p2"]));
    expect(byId.get("p1")?.status).toBe("ok");
    expect(byId.get("p2")?.status).toBe("ok");
    for (const id of ["p1", "p2"]) {
      expect(byId.get(id)?.error ?? "").not.toMatch(/^not started:/);
    }
  });

  it("refuses a model that is not on the allowed list before any worker starts", async () => {
    const runTurn = vi.fn(async () => turnResult());
    const result = await buildFusionDelegateTool(
      deps({ resolveRunMode: () => fusionMode({ roles }), runTurn }),
    ).run(
      { tasks: [{ id: "x", instructions: "go", model: "gpt-9" }] },
      ctx(),
    );
    expect(result.status).toBe("error");
    expect(result.summary).toContain('names model "gpt-9"');
    expect(result.summary).toContain("`qwen-coder`");
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("keeps a second local model off the machine unless mixLocalModels says it fits", async () => {
    const twoLocal: NonNullable<ResolvedRunMode["roles"]> = {
      ...roles,
      byRole: {
        utility: { providerId: "other-llama", model: "tiny-8b", local: true },
      },
    };
    const run = async (mode: ResolvedRunMode) => {
      const pins: Array<string | undefined> = [];
      const result = await buildFusionDelegateTool(
        deps({
          resolveRunMode: () => mode,
          workerSupportsSlotAffinity: affine,
          runTurn: async (_s, _m, options) => {
            pins.push(options.providerId);
            return turnResult();
          },
        }),
      ).run({ tasks: [{ id: "u", instructions: "tidy", role: "utility" }] }, ctx());
      return { pins, row: (result.details.tasks as WorkerTaskResult[])[0]! };
    };
    const guarded = await run(fusionMode({ roles: twoLocal }));
    expect(guarded.pins).toEqual(["local-llama"]);
    expect(guarded.row.notes?.join("\n")).toContain("mixLocalModels");
    const mixed = await run(
      fusionMode({ roles: { ...twoLocal, mixLocalModels: true } }),
    );
    expect(mixed.pins).toEqual(["other-llama"]);
  });

  it("without roles runs everything on the worker leg and leaves the rows as before", async () => {
    const pins: Array<string | undefined> = [];
    const result = await buildFusionDelegateTool(
      deps({
        runTurn: async (_s, _m, options) => {
          pins.push(options.providerId);
          return turnResult();
        },
      }),
    ).run(
      {
        tasks: [
          { id: "a", instructions: "one", role: "build" },
          { id: "b", instructions: "two" },
        ],
      },
      ctx(),
    );
    expect(pins).toEqual(["local-llama", "local-llama"]);
    for (const row of result.details.tasks as WorkerTaskResult[]) {
      expect(row).not.toHaveProperty("model");
      expect((row.notes ?? []).join("\n")).not.toMatch(/ran on|role /);
    }
  });
});

describe("fusion.delegate — task tree (ATO-940)", () => {
  const PROPOSAL =
    "Too big for one worker.\n```split_proposal\n" +
    JSON.stringify({
      reason: "two parts",
      tasks: [
        { id: "a", title: "Part A", instructions: "Write part A" },
        { id: "b", title: "Part B", instructions: "Write part B" },
      ],
    }) +
    "\n```";

  /** t1 proposes a split; everything else replies "done". */
  function scripted(briefs: string[]): FusionDelegateDeps["runTurn"] {
    return async (_session, userMessage, options) => {
      briefs.push(userMessage);
      const text =
        userMessage.includes("Write part A") || userMessage.includes("Write part B")
          ? "part written"
          : userMessage.includes("Do one")
            ? PROPOSAL
            : "done";
      options.eventHook?.({
        type: "llm_event",
        event: { type: "assistant_reply", text },
      });
      return turnResult();
    };
  }

  it("is the flat fan-out when the flag is off: a proposal is just a reply", async () => {
    const briefs: string[] = [];
    const tool = buildFusionDelegateTool(deps({ runTurn: scripted(briefs) }));
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(briefs).toHaveLength(2);
    expect(briefs.some((b) => b.includes("If this task is too big"))).toBe(false);
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows[0]).toMatchObject({ id: "t1", status: "ok" });
    expect(rows[0]?.reply).toContain("```split_proposal");
    expect(result.details.taskTree).toBeUndefined();
    expect(result.summary).not.toContain("Task tree:");
  });

  it("dispatches the proposed subtasks under their parent and returns the tree", async () => {
    const briefs: string[] = [];
    const tool = buildFusionDelegateTool(
      deps({
        runTurn: scripted(briefs),
        resolveRunMode: () =>
          fusionMode({ taskTree: { maxDepth: 2, maxNodes: 24 } }),
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    // t1, t2, then t1's two children.
    expect(briefs).toHaveLength(4);
    expect(briefs[0]).toContain("If this task is too big");
    const childBriefs = briefs.filter((b) => b.includes("Write part"));
    expect(childBriefs).toHaveLength(2);
    for (const brief of childBriefs) {
      expect(brief).toContain("Part of a larger task");
      // Depth 2 is the limit: a child is not offered a split of its own.
      expect(brief).not.toContain("If this task is too big");
    }
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows.map((r) => r.id)).toEqual(["t1", "t2"]);
    expect(rows[0]?.status).toBe("ok");
    expect(rows[0]?.reply).toContain("Split by the worker into 2 subtasks (two parts)");
    expect(rows[0]?.reply).toContain("[t1/a] ok");
    const tree = result.details.taskTree as {
      nodes: number;
      splits: number;
      roots: Array<{ id: string; children: Array<{ id: string; depth: number }> }>;
    };
    expect(tree.nodes).toBe(4);
    expect(tree.splits).toBe(1);
    expect(tree.roots.map((r) => r.id)).toEqual(["t1", "t2"]);
    expect(tree.roots[0]?.children).toMatchObject([
      { id: "t1/a", depth: 2 },
      { id: "t1/b", depth: 2 },
    ]);
    expect(result.summary).toContain("Task tree: 1 task split by their workers");
  });

  it("runs the children on the model their parent ran on", async () => {
    const pins = new Map<string, string | undefined>();
    const roles: NonNullable<ResolvedRunMode["roles"]> = {
      byRole: { build: { providerId: "or-coder", model: "qwen-coder", local: false } },
      mixLocalModels: false,
      localLegProviderIds: ["local-llama"],
    };
    const script = scripted([]);
    const tool = buildFusionDelegateTool(
      deps({
        resolveRunMode: () =>
          fusionMode({ roles, taskTree: { maxDepth: 2, maxNodes: 24 } }),
        runTurn: async (session, message, options) => {
          const meta = session.metadata?.fusionWorker as { taskId: string };
          pins.set(meta.taskId, options.providerId);
          return script(session, message, options);
        },
      }),
    );
    await tool.run(
      { tasks: [{ id: "t1", title: "One", instructions: "Do one", role: "build" }] },
      ctx(),
    );
    expect(Object.fromEntries(pins)).toEqual({
      t1: "or-coder",
      "t1/a": "or-coder",
      "t1/b": "or-coder",
    });
  });

  it("refuses a proposal past the node cap and leaves the task to the orchestrator", async () => {
    const briefs: string[] = [];
    const tool = buildFusionDelegateTool(
      deps({
        runTurn: scripted(briefs),
        resolveRunMode: () =>
          fusionMode({ taskTree: { maxDepth: 2, maxNodes: 3 } }),
      }),
    );
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(briefs).toHaveLength(2);
    const rows = result.details.tasks as WorkerTaskResult[];
    expect(rows[0]?.status).toBe("needs_orchestrator");
    expect(rows[0]?.error).toMatch(/split proposal refused: .*limit is 3/);
    expect(result.details.taskTree).toMatchObject({ splits: 0, rejected: 1, nodes: 2 });
  });
});

describe("scopeInsideStateDir (ATO-1267)", () => {
  it("flags the state directory itself and anything under it", () => {
    expect(
      scopeInsideStateDir(
        ["/repo", "/home/u/.atomic-agent", "/home/u/.atomic-agent/plugins"],
        "/home/u/.atomic-agent",
      ),
    ).toEqual(["/home/u/.atomic-agent", "/home/u/.atomic-agent/plugins"]);
  });

  it("leaves a parent (home) and a look-alike sibling alone", () => {
    expect(
      scopeInsideStateDir(
        ["/home/u", "/home/u/.atomic-agent-backup"],
        "/home/u/.atomic-agent",
      ),
    ).toEqual([]);
  });

  it("checks nothing when no state directory is known", () => {
    expect(scopeInsideStateDir(["/home/u/.atomic-agent"], undefined)).toEqual([]);
  });
});

describe("fusion.delegate — outcome log (ATO-949)", () => {
  it("logs one row per finished task, counts and labels only", async () => {
    const append = vi.fn();
    const tool = buildFusionDelegateTool(deps({ outcomeLog: { append } }));
    const result = await tool.run({ tasks: TASKS }, ctx());
    expect(result.status).toBe("ok");
    expect(append).toHaveBeenCalledTimes(2);
    const rows = append.mock.calls.map((c) => c[0]);
    for (const row of rows) {
      expect(row).toMatchObject({ leg: "local", model: "small", size: "small", costUsd: null });
      expect(JSON.stringify(row)).not.toMatch(/Do one|Do two|One|Two|t1|t2/);
    }
  });

  it("calls a cloud leg cloud", async () => {
    const append = vi.fn();
    const tool = buildFusionDelegateTool(
      deps({ outcomeLog: { append }, workerSupportsSlotAffinity: () => false }),
    );
    await tool.run({ tasks: [TASKS[0]!] }, ctx());
    expect(append.mock.calls[0]?.[0]).toMatchObject({ leg: "cloud" });
  });
});

describe("fusion.delegate — output estimate vs the worker's limit (ATO-1363)", () => {
  // Fixture: workerTimeoutMs 60 s, so the longest a task may ask for is
  // 4 min; a local leg measured at 5 tok/s.
  const measured = (over: Partial<FusionDelegateDeps> = {}) =>
    deps({ localTokensPerSecond: () => 5, ...over });

  it("dispatches a task no allowed limit could hold, with a warning and a planner note, never a worker-fit refusal", async () => {
    const runTurn = vi.fn(async () => turnResult());
    // 2,000 tokens at 5 tok/s = 6m40s even alone, over the 4 min max.
    const result = await buildFusionDelegateTool(measured({ runTurn })).run(
      { tasks: [{ id: "huge", instructions: "Write it all", outputTokens: 2_000 }] },
      ctx(),
    );
    expect(runTurn).toHaveBeenCalledOnce();
    expect(result.status).toBe("ok");
    expect(result.details.reason).not.toBe("worker-fit");
    expect(result.details.oversizedTasks).toEqual(["huge"]);
    expect(result.summary).toContain("fit: ~2,000 tokens at 5 tok/s is ~6m40s even running alone");
    expect(result.summary).toContain("split it into smaller tasks");
    expect(result.summary).toContain("[huge] stated more output than any time limit");
    expect(result.summary).toContain("it was dispatched anyway");
  });

  it("runs a task over its limit, warns on its row, and reports estimate vs actual", async () => {
    const runTurn = vi.fn(async () => turnResult());
    // 400 tokens at 5 tok/s = 80 s, over the 60 s limit, under 4 min.
    const result = await buildFusionDelegateTool(measured({ runTurn })).run(
      { tasks: [{ id: "big", instructions: "Write it", outputTokens: 400 }] },
      ctx(),
    );
    expect(runTurn).toHaveBeenCalledOnce();
    expect(result.summary).toContain("fit: ~400 tokens at 5 tok/s is ~1m20s, over its 1m00s limit");
    expect(result.summary).toContain("Estimates vs actual");
    expect(result.summary).toContain("- [big] estimated ~400 tokens, ~1m20s; actual");
    expect(result.details.estimates).toEqual([
      expect.objectContaining({ id: "big", estimatedTokens: 400, estimatedMs: 80_000 }),
    ]);
  });

  it("says nothing without a measured speed or without an estimate", async () => {
    const unmeasured = await buildFusionDelegateTool(
      deps({ localTokensPerSecond: () => null }),
    ).run(
      { tasks: [{ id: "huge", instructions: "Write it all", outputTokens: 2_000 }] },
      ctx(),
    );
    expect(unmeasured.status).toBe("ok");
    expect(unmeasured.summary).not.toContain("fit:");
    expect(unmeasured.details).not.toHaveProperty("oversizedTasks");
    // The size is still reported back, without a time estimate.
    expect(unmeasured.summary).toContain("- [huge] estimated ~2,000 tokens; actual");
    const plain = await buildFusionDelegateTool(measured()).run(
      { tasks: TASKS },
      ctx(),
    );
    expect(plain.summary).not.toContain("fit:");
    expect(plain.summary).not.toContain("Estimates vs actual");
    expect(plain.details).not.toHaveProperty("estimates");
  });
});

describe("fusion.delegate subagent profiles (ATO-566)", () => {
  const roles: NonNullable<ResolvedRunMode["roles"]> = {
    byRole: { review: { providerId: "or-sonnet", model: "sonnet", local: false } },
    mixLocalModels: false,
    localLegProviderIds: ["local-llama"],
  };

  it("applies a built-in profile: its brief, its read-only tools and its role's model", async () => {
    const seen: Array<{ brief: string; providerId?: string; filter?: (n: string) => boolean }> = [];
    const result = await buildFusionDelegateTool(
      deps({
        resolveRunMode: () => fusionMode({ roles }),
        workerSupportsSlotAffinity: (id) => id === "local-llama",
        runTurn: async (_session, brief, options) => {
          seen.push({ brief, providerId: options.providerId, ...(options.toolFilter ? { filter: options.toolFilter } : {}) });
          return turnResult();
        },
      }),
    ).run({ tasks: [{ id: "r", instructions: "review src/a.ts", profile: "review" }] }, ctx());
    expect(result.status).toBe("ok");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.brief).toContain("PROFILE review");
    expect(seen[0]!.providerId).toBe("or-sonnet");
    expect(seen[0]!.filter?.("os.fs.read")).toBe(true);
    expect(seen[0]!.filter?.("os.fs.write")).toBe(false);
    expect(seen[0]!.filter?.("os.shell.run")).toBe(false);
    expect(result.details.profiles).toEqual([
      expect.objectContaining({ task: "r", profile: "review", source: "builtin", model: "role review" }),
    ]);
  });

  it("refuses an unknown profile before any worker starts and uses the runtime's profile set", async () => {
    const runTurn = vi.fn(async () => turnResult());
    const asked: string[] = [];
    const result = await buildFusionDelegateTool(
      deps({
        runTurn,
        resolveAgentProfiles: (dir) => {
          asked.push(dir);
          return { profiles: [], get: () => undefined, diagnostics: [], withheld: [] };
        },
      }),
    ).run({ tasks: [{ id: "x", instructions: "go", profile: "explore" }] }, ctx());
    expect(result.status).toBe("error");
    expect(result.summary).toContain('names profile "explore"');
    expect(asked).toEqual(["/repo"]);
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("loads no profiles and changes nothing when no task names one", async () => {
    const resolveAgentProfiles = vi.fn();
    let filter: ((n: string) => boolean) | undefined;
    const result = await buildFusionDelegateTool(
      deps({
        resolveAgentProfiles,
        runTurn: async (_s, _b, options) => {
          filter = options.toolFilter;
          return turnResult();
        },
      }),
    ).run({ tasks: TASKS }, ctx());
    expect(result.status).toBe("ok");
    expect(resolveAgentProfiles).not.toHaveBeenCalled();
    expect(filter?.("os.fs.write")).toBe(true);
    expect(result.details).not.toHaveProperty("profiles");
  });
});

describe("fusion.delegate on a llama.cpp server that is not ours (ATO-1562)", () => {
  it("labels the workers with the model the server serves and says once that it differs from the pick", async () => {
    const events: Array<Record<string, unknown>> = [];
    const tool = buildFusionDelegateTool(
      deps({
        emitEvent: (sessionId, event) => events.push({ sessionId, ...event }),
        resolveRunMode: () => fusionMode({ workerModel: "picked-model", workerModelPinned: true }),
        servedModelOf: async () => "served-model",
      }),
    );
    const first = await tool.run({ tasks: TASKS }, ctx());
    const workerEvents = events.filter((e) => e.role === "worker");
    expect(workerEvents.length).toBeGreaterThan(0);
    expect(workerEvents.every((e) => e.model === "served-model")).toBe(true);
    expect(first.summary).toContain(
      "Selected picked-model, but the server serves served-model. The model is changed on the server side.",
    );
    const second = await tool.run({ tasks: TASKS }, ctx());
    expect(second.summary).not.toContain("Selected picked-model");
  });

  it("says nothing when nothing was picked, and keeps the pick when the server does not say", async () => {
    const events: Array<Record<string, unknown>> = [];
    const quiet = buildFusionDelegateTool(
      deps({
        emitEvent: (sessionId, event) => events.push({ sessionId, ...event }),
        resolveRunMode: () => fusionMode({ workerModel: "managed-default" }),
        servedModelOf: async () => "served-model",
      }),
    );
    const unpinned = await quiet.run({ tasks: TASKS }, ctx());
    expect(events.filter((e) => e.role === "worker").every((e) => e.model === "served-model")).toBe(true);
    expect(unpinned.summary).not.toContain("but the server serves");

    const kept: Array<Record<string, unknown>> = [];
    const silent = buildFusionDelegateTool(
      deps({
        emitEvent: (sessionId, event) => kept.push({ sessionId, ...event }),
        resolveRunMode: () => fusionMode({ workerModel: "picked-model", workerModelPinned: true }),
        servedModelOf: async () => {
          throw new Error("unreachable");
        },
      }),
    );
    const result = await silent.run({ tasks: TASKS }, ctx());
    expect(kept.filter((e) => e.role === "worker").every((e) => e.model === "picked-model")).toBe(true);
    expect(result.summary).not.toContain("but the server serves");
  });
});

/**
 * ATO-1689 (Discord, 21.11): in auto mode a normal chat writes inside its
 * folder unasked, but Fusion still asked before every fan-out into that
 * same folder, because `fusion_fanout` only goes quiet at level 4.
 */
describe("fusion.delegate in auto mode (ATO-1689)", () => {
  function gateAt(level: 1 | 2 | 3 | 4): {
    gate: ApprovalGate;
    prompts: ApprovalRequest[];
  } {
    const prompts: ApprovalRequest[] = [];
    const gate: ApprovalGate = new ApprovalGate({
      level,
      emit: (req) => {
        prompts.push(req);
        queueMicrotask(() =>
          gate.resolve({ approvalId: req.approvalId, approved: true }),
        );
      },
    });
    return { gate, prompts };
  }
  const insideTask = [
    { id: "t1", title: "One", instructions: "Write /repo/src/a.js" },
  ];

  it("does not ask before a fan-out that stays inside the chat's folder", async () => {
    const { gate, prompts } = gateAt(2);
    const tool = buildFusionDelegateTool(
      deps({ approvalRequired: true, approvals: gate }),
    );
    const result = await tool.run({ tasks: insideTask }, ctx());
    expect(result.status).not.toBe("error");
    expect(prompts).toHaveLength(0);
    // A later fan-out of the same turn is decided again, not on a yes
    // nobody gave.
    expect(gate.fanoutScopes.turnGrantCovers("s-parent", ["/repo"])).toBe(false);
  });

  it("gives its workers no more than the chat has: workspace writes run, shell commands do not", async () => {
    const { gate, prompts } = gateAt(2);
    const seen: Array<{ scope: readonly string[]; write: boolean; shell: boolean }> = [];
    const briefs: string[] = [];
    const tool = buildFusionDelegateTool(
      deps({
        approvalRequired: true,
        approvals: gate,
        runTurn: async (session, message) => {
          briefs.push(message);
          const write = await gate.request({
            sessionId: session.id,
            tool: "os.fs.write",
            category: "fs_write_workspace",
            reason: "write /repo/src/a.js",
          });
          const shell = await gate.request({
            sessionId: session.id,
            tool: "os.shell.run",
            category: "shell",
            reason: "npm test",
          });
          seen.push({
            scope: gate.fanoutScopes.scopeFor(session.id),
            write: write.approved,
            shell: shell.approved,
          });
          return turnResult();
        },
      }),
    );
    expect((await tool.run({ tasks: insideTask }, ctx())).status).not.toBe("error");
    expect(seen).toHaveLength(1);
    // No fan-out scope: `os.shell.run` and `verify.run` read it as the
    // operator's yes to commands in the directory.
    expect(seen[0]?.scope).toEqual([]);
    expect(seen[0]?.write).toBe(true);
    // A level-2 chat asks before a shell command; a worker has nobody to
    // ask, so it is refused and handed back to the orchestrator.
    expect(seen[0]?.shell).toBe(false);
    expect(prompts).toHaveLength(0);
    // …and its brief says so, instead of promising it may run the tests.
    expect(briefs[0]).toContain("sent out in auto mode without asking the user");
    expect(briefs[0]).not.toContain("authorised this fan-out to write files AND run commands");
  });

  it("still asks after the chat read outside content, as a held chat would", async () => {
    const { gate, prompts } = gateAt(3);
    gate.setTaintReview(() => true);
    gate.noteUntrustedContent("s-parent", "web page");
    const tool = buildFusionDelegateTool(
      deps({ approvalRequired: true, approvals: gate }),
    );
    await tool.run({ tasks: insideTask }, ctx());
    expect(prompts.some((p) => p.category === "fusion_fanout")).toBe(true);
  });

  it("asks before the next fan-out once a worker was refused a command, and that yes covers commands", async () => {
    const { gate, prompts } = gateAt(2);
    const refusals: string[] = [];
    let wantsShell = true;
    const tool = buildFusionDelegateTool(
      deps({
        approvalRequired: true,
        approvals: gate,
        runTurn: async (session) => {
          if (wantsShell) {
            const shell = await gate.request({
              sessionId: session.id,
              tool: "os.shell.run",
              category: "shell",
              reason: "npm test",
            });
            if (!shell.approved) refusals.push(shell.reason ?? "");
          }
          return turnResult();
        },
      }),
    );
    await tool.run({ tasks: insideTask }, ctx());
    expect(prompts).toHaveLength(0);
    expect(refusals[0]).toContain("sent out in auto mode without asking the user");
    expect(refusals[0]).toContain("needs operator approval, which a worker cannot request");

    wantsShell = false;
    await tool.run({ tasks: insideTask }, ctx());
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.category).toBe("fusion_fanout");
    // A new turn starts quiet again.
    gate.fanoutScopes.clearTurnGrant("s-parent");
    await tool.run({ tasks: insideTask }, ctx());
    expect(prompts).toHaveLength(1);
  });

  it("asks before the next fan-out once a worker was refused moving a file to the Trash", async () => {
    const { gate, prompts } = gateAt(2);
    let first = true;
    const tool = buildFusionDelegateTool(
      deps({
        approvalRequired: true,
        approvals: gate,
        runTurn: async (session) => {
          if (first) {
            first = false;
            await gate.request({
              sessionId: session.id,
              tool: "os.fs.trash",
              category: "fs_trash",
              reason: "trash /repo/src/old.js",
            });
          }
          return turnResult();
        },
      }),
    );
    await tool.run({ tasks: insideTask }, ctx());
    expect(prompts).toHaveLength(0);
    await tool.run({ tasks: insideTask }, ctx());
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.category).toBe("fusion_fanout");
  });

  it("still asks when the contract's checks would run commands", async () => {
    const { gate, prompts } = gateAt(2);
    const tool = buildFusionDelegateTool(
      deps({ approvalRequired: true, approvals: gate }),
    );
    await tool.run(
      {
        tasks: insideTask,
        contract: { checks: [{ kind: "command", cmd: "npm", args: ["test"] }] },
      },
      ctx(),
    );
    expect(prompts.some((p) => p.category === "fusion_fanout")).toBe(true);
  });

  it("still asks before a fan-out that writes outside the chat's folder", async () => {
    const { gate, prompts } = gateAt(2);
    const tool = buildFusionDelegateTool(
      deps({ approvalRequired: true, approvals: gate }),
    );
    await tool.run(
      { tasks: [{ id: "t1", title: "One", instructions: "Write " + resolve("/elsewhere/b.js") }] },
      ctx(),
    );
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.category).toBe("fusion_fanout");
  });

  it("still asks at the default level, where a chat's own writes ask too", async () => {
    const { gate, prompts } = gateAt(1);
    const tool = buildFusionDelegateTool(
      deps({ approvalRequired: true, approvals: gate }),
    );
    await tool.run({ tasks: insideTask }, ctx());
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.category).toBe("fusion_fanout");
  });

  it("asks again where the user declined a file in the folder this turn", async () => {
    const prompts: ApprovalRequest[] = [];
    let approve = false;
    const gate: ApprovalGate = new ApprovalGate({
      level: 1,
      emit: (req) => {
        prompts.push(req);
        const approved = approve;
        queueMicrotask(() => gate.resolve({ approvalId: req.approvalId, approved }));
      },
    });
    await gate.request({
      sessionId: "s-parent",
      tool: "os.fs.write",
      category: "fs_write_workspace",
      reason: "write /repo/src/a.js",
      targetPaths: ["/repo/src/a.js"],
    });
    gate.setLevel(2);
    approve = true;
    const tool = buildFusionDelegateTool(
      deps({ approvalRequired: true, approvals: gate }),
    );
    await tool.run({ tasks: insideTask }, ctx());
    expect(prompts).toHaveLength(2);
    expect(prompts[1]?.category).toBe("fusion_fanout");
  });

  it("leaves level 4 as it was: no question, and the workers hold the scope", async () => {
    const { gate, prompts } = gateAt(4);
    const scopes: Array<readonly string[]> = [];
    const tool = buildFusionDelegateTool(
      deps({
        approvalRequired: true,
        approvals: gate,
        runTurn: async (session) => {
          scopes.push(gate.fanoutScopes.scopeFor(session.id));
          return turnResult();
        },
      }),
    );
    await tool.run({ tasks: insideTask }, ctx());
    expect(prompts).toHaveLength(0);
    expect(scopes[0]?.length).toBeGreaterThan(0);
  });
});

describe("fanoutQuietUnderLevel (ATO-1689)", () => {
  it("is quiet only where workspace writes are and the fan-out is not, inside the folder", () => {
    expect(fanoutQuietUnderLevel(1, ["/repo"], "/repo")).toBe(false);
    expect(fanoutQuietUnderLevel(2, ["/repo", "/repo/src"], "/repo")).toBe(true);
    expect(fanoutQuietUnderLevel(3, ["/repo/src"], "/repo")).toBe(true);
    expect(fanoutQuietUnderLevel(4, ["/repo"], "/repo")).toBe(false);
    expect(fanoutQuietUnderLevel(2, ["/repo", "/tmp/x"], "/repo")).toBe(false);
    expect(fanoutQuietUnderLevel(2, ["/repo-backup"], "/repo")).toBe(false);
    expect(fanoutQuietUnderLevel(2, ["/repo/../etc"], "/repo")).toBe(false);
    expect(fanoutQuietUnderLevel(2, [], "/repo")).toBe(false);
  });
});

describe("fusion.delegate refuses a worker by depth, not by name (ATO-1740)", () => {
  const depthStamp = (depth: unknown): Record<string, unknown> => ({
    [FUSION_WORKER_METADATA_KEY]: { parentSessionId: "s-parent", taskId: "t", depth },
  });

  it("refuses a session with an ordinary id whose metadata says depth 1", async () => {
    // A subagent's session need not carry the worker prefix: the stamp
    // is what makes it a worker. Without the depth check this call runs.
    const runTurn = vi.fn(async () => turnResult());
    const readSessionMetadata = vi.fn(() => depthStamp(1));
    const result = await buildFusionDelegateTool(
      deps({ runTurn, readSessionMetadata }),
    ).run({ tasks: TASKS }, ctx({ sessionId: "s-subagent" }));
    expect(result.status).toBe("error");
    expect(result.summary).toContain("not available to a worker");
    expect(result.details.reason).toBe("recursive-delegation");
    expect(readSessionMetadata).toHaveBeenCalledWith("s-subagent");
    expect(runTurn).not.toHaveBeenCalled();
  });

  const workerCases: Array<{ label: string; metadata: Record<string, unknown> | undefined }> = [
    { label: "no metadata", metadata: undefined },
    { label: "a broken stamp", metadata: { [FUSION_WORKER_METADATA_KEY]: 42 } },
    { label: "a stamp with a broken depth", metadata: depthStamp("deep") },
  ];
  it.each(workerCases)("refuses a worker id with $label (fails closed)", async ({ metadata }) => {
    const runTurn = vi.fn(async () => turnResult());
    const result = await buildFusionDelegateTool(
      deps({ runTurn, readSessionMetadata: () => metadata }),
    ).run({ tasks: TASKS }, ctx({ sessionId: `${FUSION_WORKER_ID_PREFIX}abc` }));
    expect(result.status).toBe("error");
    expect(result.details.reason).toBe("recursive-delegation");
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("lets a depth-0 session through to the run mode check", async () => {
    const runTurn = vi.fn(async () => turnResult());
    const result = await buildFusionDelegateTool(
      deps({
        runTurn,
        readSessionMetadata: () => ({}),
        resolveRunMode: () => fusionMode({ effective: "cloud" }),
      }),
    ).run({ tasks: TASKS }, ctx({ sessionId: "s-parent" }));
    expect(result.status).toBe("error");
    expect(result.details.reason).toBe("not-fusion");
    expect(runTurn).not.toHaveBeenCalled();
  });
});

describe("V2.2 mandatory acceptance on the final workspace", () => {
  const escalation: NonNullable<ResolvedRunMode["escalation"]> = {
    providerId:"sub",model:"sol",auto:true,replace:false,maxUsd:1,
    chain:{enabled:true,workerProvider:"local-llama",workerModel:"small",stages:[
      {action:"advisor", providerId:"sub",model:"sol"},
      {action:"advisor", providerId:"cli",model:"opus"},
      {action:"replace",providerId:"sub",model:"astra",maxSteps:12,timeoutMs:30000},
      {action:"handBack"},
    ]},
  };
  it.each([
    ["green","ok","VERIFIED"],["syntax","failed","FAILED"],["empty","failed","FAILED"],
    ["missing","failed","FAILED"],["unchanged","no_changes","PARTIAL"],
    ["no-test","needs_orchestrator","PARTIAL"],["red","failed","FAILED"],
    ["global-red","failed","FAILED"],["skipped","needs_orchestrator","PARTIAL"],
    ["stale","needs_orchestrator","PARTIAL"],["document","ok","VERIFIED"],
    ["unknown","needs_orchestrator","PARTIAL"],["missing-symbol","failed","FAILED"],
    ["sibling","failed","FAILED"],["time-ceiling","max_steps","PARTIAL"],
    ["legacy","ok",undefined],["inspect","ok",undefined],
  ])("%s",async(mode,status,verdict)=>{
    const dir=mkdtempSync(join(tmpdir(),"advisor-"));
    const file=mode==="document"?"notes.md":mode==="unknown"?"x.blob":"part.json";
    const path=join(dir,file);
    const logs:string[]=[];
    const noTest=["legacy","document","no-test","inspect"].includes(mode!);
    const runChecks=vi.fn(async()=>{
      if(mode==="stale")writeFileSync(path,'{"late":true}');
      if(mode==="skipped")throw Error("refused");
      const ok=!mode!.includes("red");
      return {ok,results:[{ok,summary:ok?"exit 0":"exit 1"}]};
    });
    try {
      if(mode==="unchanged"){writeFileSync(path,"{}");utimesSync(path,1,1);}
      const tool=buildFusionDelegateTool(deps({
        workingDir:dir,resolveRunMode:()=>fusionMode(mode==="legacy"?{}:{escalation}),
        emitEvent:(_id,e)=>{if(e.type==="fusion_worker"&&e.role==="orchestrator")logs.push(e.summary??"");},
        runChecks,runTurn:async()=>{
          if(!["missing","inspect","unchanged"].includes(mode!))
            writeFileSync(path,mode==="empty"?"":mode==="syntax"?"{broken":'{"ok":1}');
          if(mode==="sibling")writeFileSync(join(dir,"other.json"),"{bad");
          return mode==="time-ceiling"?turnResult({reason:"max_steps",stopCause:"time_ceiling"}):turnResult();
        },
      }));
      const r=await tool.run({tasks:[{...TASKS[0],...(mode==="inspect"?{}:{files:[file]})}],
        ...(noTest?{}:{contract:{checks:[{...(mode==="global-red"?{}:{task:"t1"}),kind:"command",cmd:"node",args:["test.js"]}],
          ...(mode==="missing-symbol"?{provides:[{task:"t1",kind:"symbol",name:"MissingSymbol",in:file}]}:{})}})},
        ctx({workingDir:dir}));
      const row=(r.details.tasks as WorkerTaskResult[])[0]!;
      expect(row.status,JSON.stringify(row)).toBe(status);
      expect(row.advisorReport?.verdict).toBe(verdict);
      expect(runChecks).toHaveBeenCalledTimes(noTest?0:1);
      if(verdict)expect(logs.at(-1)).toContain(verdict);
      if(mode==="sibling")expect(row.advisorReport?.files.map(f=>f.name)).toContain("other.json");
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
});
