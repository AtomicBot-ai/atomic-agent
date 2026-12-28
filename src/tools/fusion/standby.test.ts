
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


import { parseLlmRunModeConfig, scrubRunModeProviderPins } from "../../config/llm-run-mode-config.js";
import { acceptsStandby, quotaReason, ReviewPool } from "./standby.js";

const control={total:4,judges:2,advisors:2,standby:["claude","other","default"]};
const providers=control.standby.map(id=>({id,kind:id==="default"?"llama-server":"subscription-cli"}));
const cfg=(obj:unknown)=>parseLlmRunModeConfig({fusion:{control:obj}},providers,"llm.runMode");
const roles={...roleModels,byRole:{...roleModels.byRole,build:{providerId:"claude",model:"opus",local:false}}};
describe("Fusion control policy",()=>{
  it("roundtrips optional controls and removes a stale route",()=>{
    expect(cfg(control)?.fusion?.control).toEqual(control);
    expect(scrubRunModeProviderPins(cfg(control),"other")?.fusion?.control?.standby).toEqual([]);
  });
  it.each([{total:0},{judges:9},{advisors:1.5},{extra:true},{standby:["claude"]},{standby:["claude","claude"]},{standby:["claude","missing"]}])("refuses invalid %o",v=>{
    expect(()=>cfg({...control,...v})).toThrow();
  });
  it.each(["request timed out","401 invalid api key","daily cloud limit reached","502 network","quota service offline","blocked by budget","cancelled 429","quota test failed","file at line 429","401 unauthorized"])("does not switch for %s",line=>expect(quotaReason(line)).toBeUndefined());
  it.each(["claude reported an error (api status 429)","usage limit reached","You've hit your limit","quota exhausted","insufficient_quota","rate_limit_error"])("recognizes %s",line=>expect(quotaReason(line)).toBeDefined());
  it("never switches protected operations or pinned models",()=>{
    const task={id:"a",title:"A",role:"build" as const,instructions:"a"};
    expect(acceptsStandby(task,true)).toBe(false);
    expect(acceptsStandby({...task,model:"claude"},false)).toBe(false);
    expect(acceptsStandby({...task,role:"review"},false)).toBe(false);
    expect(acceptsStandby({...task,requiredOutputs:["a"]},false)).toBe(false);
  });
  it("limits simultaneous jobs from separate delegations",async()=>{
    let live=0,peak=0;
    const run=(id:string)=>buildFusionDelegateTool(deps({
      resolveRunMode:()=>fusionMode({workerProviderId:"default",roles,control:{...control,total:2},cloudWorkers:1}),
      workerSupportsSlotAffinity:()=>false,isLocalWorker:pid=>pid==="default",
      runTurn:async()=>{
        peak=Math.max(peak,++live);
        await new Promise(resolve=>setTimeout(resolve,12));live--;
        return turnResult();
      },
    })).run({tasks:[{id,role:"build",instructions:"a"}]},ctx({sessionId:id}));
    await Promise.all([run("x"),run("y"),run("z")]);expect(peak).toBe(1);
  });
  it("queues and releases independent review calls",async()=>{
    const pool=new ReviewPool(2,"review:test");
    await Promise.all(Array.from({length:6},()=>pool.use(new AbortController().signal,async()=>new Promise(r=>setTimeout(r,5)))));
    expect(pool.peak).toBe(2);
    const stop=new AbortController();stop.abort();
    await expect(pool.use(stop.signal,async()=>true)).rejects.toThrow();
  });
  async function runCase(mode:string, n=1) {
    const seen:string[]=[];
    const tool=buildFusionDelegateTool(deps({
      resolveRunMode:()=>fusionMode({workerProviderId:"default",roles,control:mode==="off"?{...control,standby:[]}:control,cloudWorkers:1}),
      workerSupportsSlotAffinity:()=>false,isLocalWorker:id=>id==="default",
      runTurn:async(_session,_msg,opt)=>{
        const id=opt?.providerId??"";
        seen.push(id);
        if(id==="claude" || (id==="other" && mode==="double")){
          if(mode==="action")opt?.eventHook?.({type:"llm_event",event:{type:"tool_call_parsed",call:{tool:"os.fs.list",args:{}},batchIndex:0}} as never);
          if(mode==="stream")opt?.eventHook?.({type:"llm_event",event:{type:"assistant_delta",text:"answer"}} as never);
          if(mode==="returned"){
            const turn=turnResult({reason:"failed",stepCount:0});
            turn.session.lastError="usage limit reached";
            return turn;
          }
          throw Error(mode==="auth"?"401 invalid api key":"claude reported an error (api status 429)");
        }
        return turnResult();
      }
    }));
    const tasks=Array.from({length:n},(_,i)=>({id:"t"+i,role:"build",instructions:"reply with ok",...(mode==="pin"?{model:"claude"}:{})}));
    const res=await tool.run({tasks,maxWorkers:4},ctx());
    return {seen,d:res.details};
  }
  it.each(["quota","returned"])("executes a fresh fallback for %s",async mode=>{
    const {seen,d}=await runCase(mode);
    expect(seen).toEqual(["claude","other"]);expect(d.outcome).toBe("all_ok");
    expect(d.buildSwitches).toHaveLength(1);
    expect((d.tasks as Array<{attempts:unknown[]}>)[0]?.attempts).toHaveLength(2);
  });
  it.each(["off","pin","auth","action","stream"])("does not retry %s",async mode=>{
    const {seen,d}=await runCase(mode);
    expect(seen).toEqual(["claude"]);expect(d.buildSwitches).toHaveLength(0);
  });
  it("exhausts two cloud routes then serializes Qwen",async()=>{
    const {seen,d}=await runCase("double",4);
    expect(d.outcome).toBe("all_ok");expect(d.peakLocalWorkers).toBe(1);
    expect(seen.filter(x=>x==="default")).toHaveLength(4);
  });
});
