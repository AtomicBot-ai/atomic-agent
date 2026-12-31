import { osFsReadTool } from "../os/fs/fs-read.js";
import {DeclaredInputsRegistry} from "../os/fs/fs-declared-inputs.js";
import {createHash} from "node:crypto";
import { JudgeTrace } from "./judge-evidence.js";
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FanoutScopeRegistry } from "../../approval/fanout-scope.js";
import type { RunTurnResult } from "../../agent/agent-loop.js";
import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import { createEmptySessionState } from "../../session/session-state.js";
import { FUSION_WORKER_ID_PREFIX } from "../../session/fusion-worker-session.js";
import { StructuredLogger } from "../../tracing/structured-logger.js";
import {
  buildAcceptanceChecklist,
  judgeTask,
  parseJudgeAnswer,
  type AcceptanceItem,
} from "./judge.js";
import {
  buildFusionDelegateTool,
  type FusionDelegateDeps,
} from "./fusion-delegate.js";
import type { EscalationComplete } from "./escalation.js";
import type { DelegateTask } from "./delegate-args.js";

const logger = new StructuredLogger({ level: "error", sinks: [] });
const TARGET = { providerId: "cloud", model: "judge-model" };

function answer(items: Array<{ id: string; pass: unknown; why?: string }>): EscalationComplete {
  return async () => ({ content: JSON.stringify({ items }) });
}

describe("acceptance checklist (ATO-944)", () => {
  it("lists the task's checks, provides, files, deliverable and instructions", () => {
    const task: DelegateTask = {
      id: "ui",
      title: "UI",
      instructions: "Build the HUD",
      deliverable: "a HUD showing score",
      files: ["hud.js"],
    };
    const items = buildAcceptanceChecklist(task, {
      checks: [{ task: "ui", command: "node test.js" }, { task: "other", command: "x" }],
      provides: [{ task: "ui", kind: "symbol", name: "HUD.draw", in: "hud.js", shape: "(ctx) => void" }],
    });
    expect(items.map((i) => i.kind)).toEqual([
      "check",
      "provide",
      "file",
      "deliverable",
      "instructions",
    ]);
    expect(items[0]!.checkIndex).toBe(0);
    expect(items[1]!.judged).toBe(true);
  });
});

describe("the judge cannot pass what the facts fail", () => {
  const dir = mkdtempSync(join(tmpdir(), "judge-"));
  const task: DelegateTask = { id: "t", title: "T", instructions: "write a.txt", files: ["a.txt"] };
  const items = buildAcceptanceChecklist(task, undefined);

  it("keeps a missing file red and does not pay the judge for it", async () => {
    let called = 0;
    const verdict = await judgeTask({
      task,
      items,
      facts: { checkOutcomes: [], findings: [] },
      reply: "Done! I wrote a.txt.",
      contract: undefined,
      workingDir: dir,
      target: TARGET,
      pricing: undefined,
      complete: async () => {
        called += 1;
        return { content: '{"items":[{"id":"a2","pass":true}]}' };
      },
      signal: new AbortController().signal,
    });
    expect(called).toBe(0);
    expect(verdict.green).toBe(false);
    expect(verdict.items.find((v) => v.id === "a1")).toMatchObject({ pass: false, why: "missing" });
  });

  it("reads only a literal true as a pass, and an item without a verdict as red", async () => {
    writeFileSync(join(dir, "a.txt"), "hello");
    const both: AcceptanceItem[] = [
      ...items,
      { id: "a3", kind: "deliverable", text: "x", judged: true },
    ];
    const verdict = await judgeTask({
      task,
      items: both,
      facts: { checkOutcomes: [], findings: [] },
      reply: "",
      contract: undefined,
      workingDir: dir,
      target: TARGET,
      pricing: undefined,
      complete: answer([{ id: "a2", pass: "yes" }]),
      signal: new AbortController().signal,
    });
    expect(verdict.green).toBe(false);
    expect(verdict.items.find((v) => v.id === "a2")?.pass).toBe(false);
    expect(verdict.items.find((v) => v.id === "a3")?.why).toBe("the judge gave no verdict");
  });

  it("asks the judge's provider for the judge role's model, and for none without one (ATO-1560)", async () => {
    writeFileSync(join(dir, "a.txt"), "hello");
    const asked: Array<string | undefined> = [];
    const complete: EscalationComplete = async (input) => {
      asked.push(input.model);
      return { content: '{"items":[{"id":"a2","pass":true}]}' };
    };
    for (const target of [{ ...TARGET, turnModel: "qwen3.8-27b" }, TARGET]) {
      await judgeTask({
        task,
        items,
        facts: { checkOutcomes: [], findings: [] },
        reply: "",
        contract: undefined,
        workingDir: dir,
        target,
        pricing: undefined,
        complete,
        signal: new AbortController().signal,
      });
    }
    expect(asked).toEqual(["qwen3.8-27b", undefined]);
  });

  it("leaves a task unverified, never green, when the answer cannot be read", async () => {
    const verdict = await judgeTask({
      task,
      items,
      facts: { checkOutcomes: [], findings: [] },
      reply: "",
      contract: undefined,
      workingDir: dir,
      target: TARGET,
      pricing: undefined,
      complete: async () => ({ content: "Looks great to me!" }),
      signal: new AbortController().signal,
    });
    expect(verdict.green).toBe(false);
    expect(verdict.unverified).toMatch(/could not be read/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("parses a JSON answer wrapped in prose", () => {
    const parsed = parseJudgeAnswer('Here: {"items":[{"id":"a1","pass":true,"why":"ok"}]} done');
    expect(parsed?.get("a1")).toEqual({ pass: true, why: "ok" });
  });
});

function mode(over: Partial<ResolvedRunMode> = {}): ResolvedRunMode {
  return {
    stored: "fusion",
    effective: "fusion",
    orchestratorProviderId: "cloud",
    orchestratorModel: "big",
    workerProviderId: "local",
    workerModel: "small",
    workers: 1,
    workersPinned: true,
    workerMaxSteps: 7,
    workerTimeoutMs: 60_000,
    primaryProviderId: "cloud",
    degraded: null,
    judge: TARGET,
    ...over,
  };
}

function deps(
  dir: string,
  complete: EscalationComplete,
  over: Partial<FusionDelegateDeps> = {},
): FusionDelegateDeps & { briefs: string[] } {
  let minted = 0;
  const d = {
    briefs: [] as string[],
    runTurn: async (_s: unknown, message: string) => {
      d.briefs.push(message);
      writeFileSync(join(dir, "a.txt"), `attempt ${d.briefs.length}`);
      return {
        session: createEmptySessionState({ id: "s-w", workingDir: dir }),
        reason: "reply",
        stepCount: 1,
      } as RunTurnResult;
    },
    createEphemeralSession: (meta: never) => {
      minted += 1;
      return createEmptySessionState({
        id: `${FUSION_WORKER_ID_PREFIX}${minted}`,
        workingDir: dir,
        metadata: { fusionWorker: { ...(meta as object) } },
      });
    },
    approvals: {
      setSessionPolicy: () => {},
      clearSessionPolicy: () => {},
      fanoutScopes: new FanoutScopeRegistry(),
    },
    approvalRequired: false,
    emitEvent: () => {},
    workingDir: dir,
    slotManager: { poolSize: () => 4 },
    resolveRunMode: () => mode(),
    workerSupportsSlotAffinity: () => false,
    warmWorkerBackend: async () => {},
    outputCharCap: 4000,
    logger,
    escalationComplete: complete,
    ...over,
  } as FusionDelegateDeps & { briefs: string[] };
  return d;
}

const TASK = [{ id: "t", title: "T", instructions: "write a.txt with the score", files: ["a.txt"] }];

describe("a node closes only on a green list (ATO-944)", () => {
  it("puts the list in the brief, re-runs a red task once with the findings, and fails it honestly if still red", async () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-d-"));
    let judged = 0;
    const d = deps(dir, async () => {
      judged += 1;
      return { content: JSON.stringify({ items: [{ id: "a2", pass: false, why: "no score in a.txt" }] }) };
    });
    const result = await buildFusionDelegateTool(d).run(
      { tasks: TASK },
      { workingDir: dir, sessionId: "s-p", stepIndex: 0, signal: new AbortController().signal },
    );
    expect(d.briefs).toHaveLength(2);
    expect(d.briefs[0]).toContain("ACCEPTANCE CHECKLIST (read-only)");
    expect(d.briefs[1]).toContain("[a2] the task is done as instructed: write a.txt with the score — no score in a.txt");
    expect(judged).toBe(2);
    const row = (result.details.tasks as Array<{ status: string; error?: string }>)[0]!;
    expect(row.status).toBe("failed");
    expect(row.error).toMatch(/^judge: 1 of 2 acceptance items not met after one retry — a2 no score in a\.txt/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("names the delegating session on every judge call, for its spend readout (ATO-1388)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-sid-"));
    const sessions: Array<string | undefined> = [];
    const d = deps(dir, async (call) => {
      sessions.push(call.sessionId);
      return { content: JSON.stringify({ items: [{ id: "a2", pass: true, why: "ok" }] }) };
    });
    await buildFusionDelegateTool(d).run(
      { tasks: TASK },
      { workingDir: dir, sessionId: "s-p", stepIndex: 0, signal: new AbortController().signal },
    );
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((id) => id === "s-p")).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it("closes a task the retry fixed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-g-"));
    let judged = 0;
    const d = deps(dir, async () => {
      judged += 1;
      return {
        content: JSON.stringify({
          items: [{ id: "a2", pass: judged > 1, why: judged > 1 ? "score present" : "missing score" }],
        }),
      };
    });
    const result = await buildFusionDelegateTool(d).run(
      { tasks: TASK },
      { workingDir: dir, sessionId: "s-p", stepIndex: 0, signal: new AbortController().signal },
    );
    const row = (result.details.tasks as Array<{ status: string; notes?: string[] }>)[0]!;
    expect(row.status).toBe("ok");
    expect(row.notes?.join(" ")).toContain("judge: all 2 acceptance items green after one retry");
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the first attempt's changed files next to the retry's (ATO-1700)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-files-"));
    let judged = 0;
    const d = deps(dir, async () => {
      judged += 1;
      return { content: JSON.stringify({ items: [{ id: "a2", pass: judged > 1, why: "x" }] }) };
    });
    const plain = d.runTurn;
    let attempt = 0;
    d.runTurn = (async (session: never, message: string, options: { eventHook?: (e: unknown) => void }) => {
      attempt += 1;
      const path = join(dir, attempt === 1 ? "a.txt" : "b.txt");
      options.eventHook?.({
        type: "llm_event",
        event: {
          type: "tool_call_executed",
          result: { tool: "os.fs.write", status: "ok", summary: "wrote", details: { path, diffstat: { added: attempt, removed: 0 } }, truncated: false },
          batchIndex: 0,
          batchSize: 1,
        },
      });
      return plain(session, message, options as never);
    }) as never;
    const result = await buildFusionDelegateTool(d).run(
      { tasks: TASK },
      { workingDir: dir, sessionId: "s-p", stepIndex: 0, signal: new AbortController().signal },
    );
    expect(attempt).toBe(2);
    expect(result.details.diffstats).toEqual([
      { path: join(dir, "a.txt"), added: 1, removed: 0 },
      { path: join(dir, "b.txt"), added: 2, removed: 0 },
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("lets the retry of a task with no files split it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-s-"));
    const proposal =
      "Too big.\n```split_proposal\n" +
      JSON.stringify({
        tasks: [
          { id: "a", title: "A", instructions: "research part a" },
          { id: "b", title: "B", instructions: "research part b" },
        ],
      }) +
      "\n```";
    let judged = 0;
    const briefs: string[] = [];
    const d = deps(
      dir,
      async () => {
        judged += 1;
        return {
          content: JSON.stringify({
            items: [{ id: "a1", pass: judged > 1, why: judged > 1 ? "covered" : "too thin" }],
          }),
        };
      },
      { resolveRunMode: () => mode({ taskTree: { maxDepth: 2, maxNodes: 24 } }) },
    );
    d.runTurn = async (_session, message, options) => {
      briefs.push(message);
      const text = message.includes("research part")
        ? "part done"
        : briefs.length === 1
          ? "thin answer"
          : proposal;
      options.eventHook?.({ type: "llm_event", event: { type: "assistant_reply", text } });
      return {
        session: createEmptySessionState({ id: "s-w", workingDir: dir }),
        reason: "reply",
        stepCount: 1,
      } as RunTurnResult;
    };
    const result = await buildFusionDelegateTool(d).run(
      { tasks: [{ id: "t", title: "T", instructions: "research the market" }] },
      { workingDir: dir, sessionId: "s-p", stepIndex: 0, signal: new AbortController().signal },
    );
    expect(briefs[1]).toContain("If this task is too big");
    expect(result.details.taskTree).toMatchObject({ splits: 1 });
    const row = (result.details.tasks as Array<{ status: string; reply: string }>)[0]!;
    expect(row.reply).toContain("[t/a] ok");
    expect(row.status).toBe("ok");
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the status of a retry that ended without being judged (stopped by the person)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-c-"));
    let runs = 0;
    const d = deps(dir, async () => ({
      content: JSON.stringify({ items: [{ id: "a2", pass: false, why: "no score" }] }),
    }));
    d.runTurn = async () => {
      runs += 1;
      writeFileSync(join(dir, "a.txt"), `attempt ${runs}`);
      return {
        session: createEmptySessionState({ id: "s-w", workingDir: dir }),
        reason: runs === 1 ? "reply" : "cancelled",
        stepCount: 1,
      } as RunTurnResult;
    };
    const result = await buildFusionDelegateTool(d).run(
      { tasks: TASK },
      { workingDir: dir, sessionId: "s-p", stepIndex: 0, signal: new AbortController().signal },
    );
    const row = (result.details.tasks as Array<{ status: string; notes?: string[] }>)[0]!;
    expect(row.status).toBe("cancelled");
    expect(row.notes?.join(" ")).toMatch(/the retry ended cancelled and was not judged/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("changes nothing when the judge is off", async () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-o-"));
    let judged = 0;
    const d = deps(
      dir,
      async () => {
        judged += 1;
        return { content: "{}" };
      },
      { resolveRunMode: () => mode({ judge: null }) },
    );
    const result = await buildFusionDelegateTool(d).run(
      { tasks: TASK },
      { workingDir: dir, sessionId: "s-p", stepIndex: 0, signal: new AbortController().signal },
    );
    expect(judged).toBe(0);
    expect(d.briefs).toHaveLength(1);
    expect(d.briefs[0]).not.toContain("ACCEPTANCE CHECKLIST");
    expect((result.details.tasks as Array<{ status: string }>)[0]!.status).toBe("ok");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("Portable Judge V2.24",()=>{
  const evidence={fileChars:20000,totalChars:80000,instructionChars:20000,maxOutputTokens:2400,recover:true};
  const target={...TARGET,evidence};
  const context=(dir:string)=>({workingDir:dir,sessionId:"s-p",stepIndex:0,signal:new AbortController().signal});
  const response=(id:string,verdict:string,quote="")=>({content:JSON.stringify({items:[{id,verdict,why:"measured",quote}]})});
  const fileResponse=(verdict:string,quote="")=>({content:JSON.stringify({items:[
    {id:"a2",verdict,why:"measured",quote},{id:"a3",verdict:"PASS",why:"procedure checked"}
  ]})});
  const temp=async(fn:(dir:string)=>Promise<void>)=>{
    const dir=mkdtempSync(join(tmpdir(),"judge24-"));
    try{await fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
  };
  const make=(dir:string,task:DelegateTask,complete:EscalationComplete)=>({
    task,items:buildAcceptanceChecklist(task,undefined),facts:{checkOutcomes:[],findings:[]},
    reply:"do not substitute this for file evidence",contract:undefined,workingDir:dir,
    target,pricing:undefined,complete,signal:new AbortController().signal,
  });
  const a=TASK[0]!;
  it.each(["complete", "gap", "range", "changed", "wrong", "compressed", "missing", "no-truncation-flag"])(
    "V2.26 checks actual worker read coverage end to end: %s", scenario => temp(async dir => {
      const prompts: string[] = [];
      const d = deps(dir, async o => {
        prompts.push(o.prompt);
        return fileResponse("PASS");
      }, {resolveRunMode: () => mode({judge:target})});
      const old = d.runTurn;
      const path = "source.txt";
      writeFileSync(join(dir,path), "one\ntwo\nthree\nfour");
      d.runTurn = async (s,m,o) => {
        const emit = (event:unknown) => o.eventHook?.({type:"llm_event",event} as never);
        for (const offset of scenario==="missing" ? [] : scenario==="range" ? [1] : [1,scenario==="gap"?4:3]) {
          if (offset===3 && scenario==="changed") writeFileSync(join(dir,path), "new\ntwo\nthree\nfour");
          const args = {path,offset,limit:2};
          const result = await osFsReadTool.run(args,context(dir));
          const coverage = result.details?.readCoverage as Record<string,unknown>;
          if (scenario==="wrong") coverage.path = join(dir,"another.txt");
          if (scenario==="no-truncation-flag") delete coverage.truncated;
          emit({type:"tool_call_parsed",batchIndex:0,call:{tool:"os.fs.read",args}});
          emit({type:"tool_call_executed",batchIndex:0,result:scenario==="compressed"?{...result,truncated:true}:result});
        }
        return old(s,m,o);
      };
      const requiredReads = scenario==="range" ? [{path,startLine:1,endLine:2}] : [{path}];
      const result = await buildFusionDelegateTool(d).run({tasks:TASK.map(t=>({...t,requiredReads}))},context(dir));
      const ok = scenario==="complete" || scenario==="range";
      expect(d.briefs[0]).toContain("Required os.fs.read evidence");
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("Mandatory os.fs.read coverage");
      expect(prompts[0]).not.toContain(dir);
      expect(result.details.tasks).toMatchObject([{judge:{
        decision:ok?"PASS":"INSUFFICIENT_EVIDENCE", recovered:false,
        execution:{readCheck:{code:ok?"MATCH":expect.not.stringMatching(/^MATCH$/)}},
      }}]);
    }),
  );

  it.each(["automatic","configured","off","guest","worktree","direct","long"])("OP3 checks the effective mandate before dispatch: %s",scenario=>temp(async dir=>{
    const goal=scenario==="direct"?"Calcolo diretto senza deleghe":scenario==="long"?"x".repeat(16001):"Leggi source.txt. Diametro 24 mm";
    const prompts:string[]=[];
    const d=deps(dir,async o=>{prompts.push(o.prompt);return fileResponse("PASS");},{
      resolveOriginalRequest:()=>goal,
      resolveRunMode:()=>mode({judge:scenario==="off"?null:scenario==="configured"?target:TARGET,...(scenario==="worktree"?{isolation:"worktree" as const}:{})})
    });
    const res=await buildFusionDelegateTool(d).run({tasks:[{id:"t",instructions:"Leggi source.txt",requiredReads:[{path:"source.txt"}]}]},{...context(dir),guest:scenario==="guest"});
    if(scenario==="automatic" || scenario==="configured"){
      expect(d.briefs.length).toBe(1);
      expect(res.details).toMatchObject({judgeEvidence:scenario,reviewContext:{chars:goal.length},tasks:[{judge:{decision:"INSUFFICIENT_EVIDENCE"}}]});
      expect(d.resolveRunMode().judge?.evidence).toEqual(scenario==="configured"?evidence:undefined);
    }else{
      expect(res.status).toBe("error");
      expect(d.briefs).toHaveLength(0);
    }
  }));
  it.each(["current","changed","changed-after","range"])("binds only the requested numeric cells from a verified CSV: %s",scenario=>temp(async dir=>{
    const goal="Leggi misure.csv. P2 diff_mm3 con tolleranza 0.01 mm3. Niente scritture, shell o altri file.";
    const path="misure.csv";
    const original="id,file,diff_mm3\nP2,private.step,456.000000\nP3,secret.step,222.000000";
    writeFileSync(join(dir,path),original);
    const prompts:string[]=[];
    const d=deps(dir,async o=>{
      prompts.push(o.prompt);
      if(scenario==="changed-after")writeFileSync(join(dir,path),original.replace("456","654"));
      return fileResponse("PASS");
    },{resolveOriginalRequest:()=>scenario==="range"?"Leggi righe 1-2 di misure.csv. P2 diff_mm3":goal});
    const old=d.runTurn;
    d.runTurn=async(s,m,o)=>{
      const emit=(event:unknown)=>o.eventHook?.({type:"llm_event",event} as never);
      const args={path,offset:1,limit:scenario==="range"?2:10};
      const result=await osFsReadTool.run(args,context(dir));
      emit({type:"tool_call_parsed",batchIndex:0,call:{tool:"os.fs.read",args}});
      emit({type:"tool_call_executed",batchIndex:0,result});
      if(scenario==="changed")writeFileSync(join(dir,path),original.replace("456","654"));
      return old(s,m,o);
    };
    const res=await buildFusionDelegateTool(d).run({tasks:[{id:"csv",instructions:"Leggi misure.csv e riporta il dato richiesto."}]},context(dir));
    const text=prompts.join("\n");
    expect(text.includes("P2,456.000000")).toBe(["current","changed-after"].includes(scenario));
    expect(text).not.toMatch(/private\.step|secret\.step|222\.000000|654\.000000/);
    if(scenario.startsWith("changed"))expect(res.details.tasks).toMatchObject([{judge:{green:false}}]);
  }));
  it("rejects mandatory reads without an evidence Judge before dispatch", () => temp(async dir => {
    const d = deps(dir, async()=>fileResponse("PASS"));
    const res = await buildFusionDelegateTool(d).run({tasks:TASK.map(t=>({...t,requiredReads:[{path:"input.txt"}]}))},context(dir));
    expect(res.status).toBe("error");
    expect(d.briefs).toHaveLength(0);
  }));

  it("keeps all four review outcomes and obeys the checks-only contract through fusion.delegate",()=>temp(async dir=>{
    const tasks = [1,2,3,4].map(n=>({
      id:"review"+n, title:"Review "+n, instructions:"Write opinion"+n+".txt. [ATOMIC_NO_RETRY] Reply with only ESITO=RISERVA.",
      files:["opinion"+n+".txt"],
    }));
    const checks=tasks.map(t=>({task:t.id,kind:"command",cmd:"python.exe",args:["-I","check.py",t.id]}));
    const d=deps(dir,async()=>({content:JSON.stringify({items:[
      {id:"a3",verdict:"PASS",why:"report"},
      {id:"a4",verdict:"PASS",why:"procedure checked"}
    ]})}),{
      resolveRunMode:()=>mode({judge:target,workers:4}),
      runChecks:async specs=>({ok:true,results:specs.map(()=>({ok:true}))}),
    });
    d.runTurn=async (_session,message)=>{
      d.briefs.push(message);
      const file=message.match(/opinion[1-4]\.txt/)![0];
      writeFileSync(join(dir,file),"ESITO=RISERVA\nSynthetic review");
      return {
        session: {...createEmptySessionState({id:"s-w", workingDir:dir}),turns:[{kind:"assistant_reply",text:"ESITO=RISERVA",at:1}]},
        reason:"reply",stepCount:1,
      } as RunTurnResult;
    };
    const result=await buildFusionDelegateTool(d).run({tasks,contract:{checks}},context(dir));
    expect(d.briefs.length).toBe(4);
    for(const brief of d.briefs) expect(brief).not.toContain("PROVIDED:");
    const head=result.summary.split("Only PASS closes")[0]!;
    expect(head).toContain("checks=4/4");
    expect(head).toContain("review1,review2,review3,review4 PASS");
    expect(head).toContain("procedure=PASS");
    expect(head).toContain("integrity=MATCH");
    expect(head).toContain("runId=");
  }));
  it.each([false,true])("V2.24 binds the complete reply and listing across Judge rounds, mismatch %s",mismatch=>temp(async dir=>{
    const reply="x".repeat(1500)+"\nSHELL=PASS\nEXIT=0\nFIRST_ISSUE=NONE\n"+"y".repeat(1800);
    const hash=createHash("sha256").update(reply).digest("hex");
    const prompts:string[]=[];
    const d=deps(dir,async o=>{
      prompts.push(o.prompt);
      return {content:JSON.stringify({items:[
        ...(prompts.length===1?[{id:"a2",verdict:"PASS",why:"file checked"}]:[]),
        {id:"a3",verdict:prompts.length===1?"INSUFFICIENT_EVIDENCE":"PASS",why:"check events"}
      ]})};
    },{resolveRunMode:()=>mode({judge:target})});
    const old=d.runTurn;
    d.runTurn=async(s,m,o)=>{
      const emit=(event:unknown)=>o.eventHook?.({type:"llm_event",event} as never);
      emit({type:"tool_call_parsed",batchIndex:0,call:{tool:"os.fs.list",args:{path:"."}}});
      emit({type:"tool_call_executed",batchIndex:0,result:{tool:"os.fs.list",status:"ok",truncated:false,
        summary:"1 entry",details:{path:dir,total:2,shown:2,matched:2,rowsClipped:false,
          entries:[{name:"kit",kind:"dir"},{name:"other-unrelated.md",kind:"file"}],filter:{pattern:null,kind:null,extensions:null}}}});
      const step=await old(s,m,o);
      emit({type:"tool_call_parsed",batchIndex:0,call:{tool:"reply",args:{}}});
      emit({type:"tool_call_executed",batchIndex:0,result:{tool:"reply",status:"ok",summary:"ok",details:{}}});
      emit({type:"assistant_reply",text:reply});
      if(mismatch)emit({type:"assistant_reply",text:reply.replace("y","z")});
      return step;
    };
    const res=await buildFusionDelegateTool(d).run({tasks:TASK.map(t=>({...t,listingPrerequisites:["kit"]}))},context(dir));
    expect(prompts).toHaveLength(2);
    for(const text of prompts){
      expect(text).toContain('"name":"a.txt","state":"ABSENT"');
      expect(text).toContain('"firstIssue":"NONE"');
      expect(text).toContain(hash);
      expect(text).toContain('"name":"kit","state":"PRESENT","kind":"dir"');
      expect(text).not.toContain("other-unrelated");
      expect(text).toContain("finalReplyMatch="+String(!mismatch));
    }
    expect(d.briefs.length).toBe(1);
    expect(res.details.tasks).toMatchObject([{judge:{recovered:true,
      decision:mismatch?"INSUFFICIENT_EVIDENCE":"PASS",execution:{listingCheck:{decision:"PASS"},finalReplyMatch:!mismatch}}}]);
  }));

  it.each([false,true])("does not accept an unproved prerequisite despite a positive model answer, clipped %s",clipped=>temp(async dir=>{
    const d=deps(dir,async()=>({content:JSON.stringify({items:[
      {id:"a2",verdict:"PASS",why:"file checked"},{id:"a3",verdict:"PASS",why:"ok"}
    ]})}),{resolveRunMode:()=>mode({judge:target})});
    const old=d.runTurn;
    d.runTurn=async(s,m,o)=>{
      const emit=(event:unknown)=>o.eventHook?.({type:"llm_event",event} as never);
      emit({type:"tool_call_parsed",batchIndex:0,call:{tool:"os.fs.list",args:{path:"."}}});
      emit({type:"tool_call_executed",batchIndex:0,result:{tool:"os.fs.list",status:"ok",truncated:clipped,
        summary:"empty",details:{path:dir,total:0,shown:0,matched:0,rowsClipped:clipped,
          entries:[],filter:{pattern:null,kind:null,extensions:null}}}});
      return old(s,m,o);
    };
    const res=await buildFusionDelegateTool(d).run({tasks:TASK.map(t=>({...t,listingPrerequisites:["kit"]}))},context(dir));
    const decision=clipped?"INSUFFICIENT_EVIDENCE":"FAIL";
    expect(res.details.tasks).toMatchObject([{judge:{decision,execution:{listingCheck:{decision}}}}]);
  }));

  it.each([true,false])("V2.24 Fusion receipt and independent procedural decision, conforming %s",ok=>temp(async dir=>{
    const id="sample_op", folder=join(dir,id);
    const files=["operation.lock","operation.log","exit_code.txt","result.json","report.md"].map(n=>id+"/"+n);
    const task={id,title:"Test",files,instructions:"Run one direct shell command and reply. No listing."};
    const d=deps(dir,async()=>({content:JSON.stringify({items:[
      {id:"a6",verdict:"PASS",why:"consistent report"},
      ok?{id:"a7",verdict:"PASS",why:"one shell and reply"}:
        {id:"a7",verdict:"FAIL",why:"extra directory listing",actionIds:["E2"]}
    ]})}),{resolveRunMode:()=>mode({judge:target})});
    const old=d.runTurn;
    d.runTurn=async(s,m,o)=>{
      const step=await old(s,m,o);
      mkdirSync(folder);
      const head={operationId:id,nonce:"xyz"};
      const lock=JSON.stringify(head);
      const tail={...head,exitCode:0,status:"PASS"};
      const log=JSON.stringify({...head,event:"start"})+"\n"+JSON.stringify({...tail,event:"finish"})+"\n";
      const sha=(v:string)=>createHash("sha256").update(v).digest("hex");
      const report="Valid workflow receipt";
      const result=JSON.stringify({...tail,reportSha256:sha(report),logSha256:sha(log),lockSha256:sha(lock)});
      [lock,log,"0",result,report].forEach((value,i)=>writeFileSync(join(dir,files[i]!),value));
      for(const tool of ok?["os.shell.run","reply"]:["os.shell.run","os.fs.list","reply"]) {
        o.eventHook?.({type:"llm_event",event:{type:"tool_call_executed",batchIndex:1,
          result:{tool,status:"ok",summary:"ok",details:tool==="os.shell.run"?{
            cmd:"python.exe",args:["-I","-B","producer.py"],cwd:dir,shell:false,exitCode:0,timedOut:false,
            requestedTimeoutMs:1000,timeoutMs:1000,timeoutSource:"explicit"}:{}}}} as never);
      }
      return step;
    };
    const res=await buildFusionDelegateTool(d).run({tasks:[task]},context(dir));
    expect(d.briefs.length).toBe(1);
    expect(res.details.tasks).toMatchObject([{status:ok?"ok":"failed",
      assessment:{technical:"PASS",procedure:ok?"PASS":"FAIL",integrity:"MATCH",fileVerdict:"VERIFIED"},
      advisorReport:{verdict:ok?"VERIFIED":"FAILED",operation:{format:"VALID",technical:"PASS"}}}]);
  }));
  it.each(["pass","tamper","doc","absent"])("V211 guarded evidence task %s",scenario=>temp(async dir=>{
    if(scenario!=="absent")writeFileSync(join(dir,"proof.log"),"Primary fact, 47 pass, no errors");
    let calls=0;
    const d=deps(dir,async o=>{
      calls++;
      expect(o.prompt).toContain("READ-ONLY INPUT");
      expect(o.prompt).toContain("Primary fact, 47 pass, no errors");
      if(scenario==="tamper")writeFileSync(join(dir,"proof.log"),"changed");
      return {content:JSON.stringify({items:[
        {id:"a2",verdict:"PASS",why:"47 pass"},
        scenario==="doc" && calls===1?{id:"a3",verdict:"FAIL",why:"report missing values",quote:"attempt 1"}:
          {id:"a3",verdict:"PASS",why:"report verified"},
        {id:"a4",verdict:"PASS",why:"action verified"}]})};
    },{resolveRunMode:()=>mode({judge:target}),declaredInputs:new DeclaredInputsRegistry()});
    const old=d.runTurn;
    let restricted=false;
    d.runTurn=async (s,m,o)=>{
      restricted=!!o?.toolFilter && !o.toolFilter("os.shell.run") && !o.toolFilter("os.fs.patch") && o.toolFilter("os.fs.write");
      return old(s,m,o);
    };
    const r=await buildFusionDelegateTool(d).run({tasks:[{...a,evidenceInputs:["proof.log"],reportFiles:["a.txt"]}]},context(dir));
    if(scenario==="absent"){expect(d.briefs.length).toBe(0);expect(r.status).toBe("error");return;}
    expect(restricted).toBe(true);
    const row=(r.details.tasks as Array<{judgeHistory:unknown[]}>)[0]!;
    if(scenario==="tamper"){expect(row).toMatchObject({status:"failed",judge:{integrity:"CHANGED"}});return;}
    expect(row).toMatchObject({status:"ok",judge:{decision:"PASS",criteria:{documentation:"PASS",content:"PASS",procedure:"PASS"}},inputProofs:[{path:"proof.log"}]});
    expect(calls).toBe(scenario==="doc"?2:1);
    if(scenario==="doc"){
      expect(row.judgeHistory[0]).toMatchObject({technical:"PASS",criteria:{documentation:"FAIL"}});
      expect(row).toMatchObject({totals:{buildAttempts:2,buildSteps:2},stepCount:2});
      expect(d.briefs[1]).toContain("Repair only these report files");
    }
  }));

function exercise(trace:JudgeTrace, id:string, phase:"initial"|"resume"|"operate"|"takeover",
    tool:string, path:string, code?:string) {
    const meta={sessionId:id,phase};
    for (const e of [
      {type:"tool_call_parsed",batchIndex:1,call:{tool,args:{path}}},
      {type:"tool_call_executed",batchIndex:1,result:{tool,status:code?"error":"ok",
        summary:"hidden PRIVATE",details:{errorCode:code,password:"PRIVATE"}}}
    ]) trace.observe(tmpdir(),tmpdir(),"worker",{type:"llm_event",event:e} as never,meta);
    trace.observe(tmpdir(),tmpdir(),"worker",{type:"step_finished"} as never,meta);
  }
  it("V28 keeps identities, local step numbers and snapshots across hand-offs",()=>{
    const tr=new JudgeTrace();
    exercise(tr,"s-1","initial","os.fs.read","a","ENOENT");
    const before=tr.snapshot();
    exercise(tr,"s-1","initial","os.fs.read","a");
    exercise(tr,"s-2","operate","os.fs.write","b");
    exercise(tr,"s-3","resume","os.fs.read","b");
    exercise(tr,"s-4","takeover","reply","-");
    expect(before.actions![0]).toMatchObject({classification:"blocking"});
    expect(tr.snapshot().actions).toMatchObject([
      {sessionId:"s-1",step:1,classification:"recovered",resolvedBy:"E2"},
      {step:2},{phase:"operate",step:1},{phase:"resume",step:1},{phase:"takeover",terminal:true}]);
    expect(tr.text()).not.toContain("PRIVATE");
    tr.retry();expect(tr.snapshot().actions).toHaveLength(0);
  });
  it.each(["wrong path","separate session","write","denied","unknown"])("V28 never clears %s",kind=>{
    const tr=new JudgeTrace(),tool=kind==="write"?"os.fs.write":"os.fs.read";
    exercise(tr,"s-1","initial",tool,"a",kind==="denied"?"EPERM":kind==="unknown"?"PRIVATE":"ENOENT");
    exercise(tr,kind==="separate session"?"s-2":"s-1","initial",tool,kind==="wrong path"?"b":"a");
    expect(tr.snapshot().actions![0]!.classification).toBe(kind==="denied"?"violation":"blocking");
    expect(JSON.stringify(tr.snapshot())).not.toContain("PRIVATE");
  });
  it.each(["recheck","disabled","budget","invalid","duplicate","persistent","mutated","cited","recovered","denied","blocking","truncated","missing-event"])("V28 procedure %s",scenario=>temp(async dir=>{
    writeFileSync(join(dir,"a.txt"),"independent content");
    const tr=new JudgeTrace();
    exercise(tr,"s-1","initial","os.fs.read","a.txt",scenario==="denied"?"EPERM":
      ["blocking","recovered"].includes(scenario)?"ENOENT":undefined);
    if(scenario==="recovered")exercise(tr,"s-1","initial","os.fs.read","a.txt");
    exercise(tr,"s-1","initial","reply","-");
    exercise(tr,"s-2","resume","os.fs.write","b.txt");
    if(scenario==="truncated")for(let i=0;i<130;i++)exercise(tr,"s-2","resume","os.fs.read","b.txt");
    const prompts:string[]=[];
    const input=make(dir,{...a,deliverable:"final content"},async o=>{
      prompts.push(o.prompt);
      if(scenario==="mutated")writeFileSync(join(dir,"a.txt"),"mutated");
      const defect=["cited","duplicate","invalid","missing-event"].includes(scenario);
      const pass=["recovered","denied","blocking","truncated"].includes(scenario) || scenario==="recheck"&&prompts.length===2;
      return {content:JSON.stringify({items:[
        ...(prompts.length===1?[{id:"a2",verdict:"PASS",why:"content correct"}]:[]),
        {id:"a3",verdict:defect?"FAIL":pass?"PASS":"INSUFFICIENT_EVIDENCE",
          why:defect?"initial read before terminal":pass?"session checked":"uncertain sequence",
          ...(defect?{actionIds:scenario==="invalid"?["E0"]:scenario==="duplicate"?["E1","E1"]:["E1","E2"]}:{})}
      ]})};
    });
    const v=await judgeTask({...input,items:buildAcceptanceChecklist(input.task,undefined,true),
      execution:tr.snapshot(),trace:scenario==="missing-event"?"unavailable":tr.text(),
      canRecover:()=>scenario!=="budget",target:{...target,evidence:{...evidence,recover:scenario!=="disabled"}}});
    expect(v.decision).toBe(scenario==="cited"?"FAIL":["recheck","recovered"].includes(scenario)?"PASS":"INSUFFICIENT_EVIDENCE");
    expect(prompts.length).toBe(["cited","disabled","budget","mutated","recovered","truncated"].includes(scenario)?1:2);
    if(scenario==="cited")expect(v.items.find(i=>i.id==="a3")?.actionIds).toEqual(["E1","E2"]);
    if(scenario==="mutated")expect(v.integrity).toBe("CHANGED");
    if(prompts.length===2){
      expect(v.procedureReview).toBe(true);
      expect(prompts[1]).toContain("Second view by actual session");
      expect(prompts[1]).not.toContain("a2 deliverable");
    }
  }));
  it("V28 accepts a verified procedure citation without re-running a worker to erase history",()=>temp(async dir=>{
    const d=deps(dir,async()=>({content:JSON.stringify({items:[
      {id:"a2",verdict:"PASS",why:"artifact exists"},
      {id:"a3",verdict:"FAIL",why:"prohibited early read",actionIds:["E1"]}]})}),
      {resolveRunMode:()=>mode({judge:target})});
    const old=d.runTurn;
    d.runTurn=(s,m,o)=>{
      o.eventHook?.({type:"llm_event",event:{type:"tool_call_executed",batchIndex:0,
        result:{tool:"os.fs.read",status:"ok",summary:"read",details:{}}}} as never);
      return old(s,m,o);
    };
    const result=await buildFusionDelegateTool(d).run({tasks:TASK},context(dir));
    expect(d.briefs.length).toBe(1);
    expect((result.details.tasks as unknown[])[0]).toMatchObject({judge:{decision:"FAIL",technical:"PASS",
      retried:false,criteria:{procedure:"FAIL"}}});
  }));


  it.each(["verbatim","different","CRLF"])("exact block + 2 long logs + appended checkpoint: %s",kind=>temp(async dir=>{
    const code="def test():\n"+"    pass\n".repeat(1020);
    const task={...a,files:["mock.py","test.log","all.log","status.md"],
      instructions:"PRIMA AZIONE: os.fs.write del file nuovo tests/mock.py con ESATTAMENTE il contenuto fra i marcatori.\n<<<INIZIO\n"+code+"FINE>>>\nCHECK BOTH LOGS."};
    task.instructions=task.instructions.replace("tests/mock.py","mock.py");
    writeFileSync(join(dir,"mock.py"),kind==="different"?code+"x":kind==="CRLF"?code.replace(/\n/g,"\r\n"):code);
    writeFileSync(join(dir,"test.log"),"TARGETED\n"+"a".repeat(34000)+"\nexit=0");
    writeFileSync(join(dir,"all.log"),"REGRESSION\n"+"b".repeat(175000)+"\ndiff_check_exit=0");
    writeFileSync(join(dir,"status.md"),"c".repeat(22000)+"\n## Mock 2/2");
    let prompt="",cap=0;
    const verdict=await judgeTask(make(dir,task,async o=>{
      prompt=o.prompt;cap=o.maxOutputTokens;return response("a5","PASS");
    }));
    if(kind==="different"){
      expect(verdict.decision).toBe("FAIL");
      expect(verdict.items.at(-1)?.why).toContain("MISMATCH");
      expect(prompt).toBe("");
    }else{
      expect(verdict.decision).toBe("PASS");
      for(const token of ["SHA-256 MATCH","FINE>>>","CHECK BOTH LOGS","TARGETED","REGRESSION","exit=0","diff_check_exit=0","## Mock 2/2"])expect(prompt).toContain(token);
      expect(prompt).toContain("do not substitute");
      expect(cap).toBe(2400);
    }
  }));
  it.each(["recover","changed","budget","cancel","disable","unresolved"])("recovers once with no worker actions: %s",scenario=>temp(async dir=>{
    const path=join(dir,"a.txt");
    writeFileSync(path,"x".repeat(20000)+"needle"+"y".repeat(20000));
    const prompts:string[]=[],charges:number[]=[];
    const ctl=new AbortController();
    const input=make(dir,{...a,deliverable:"file"},async o=>{
      prompts.push(o.prompt);
      if(scenario==="cancel")ctl.abort();
      if(scenario==="changed")writeFileSync(path,"changed");
      return {content:JSON.stringify({items:[
        ...(prompts.length===1?[{id:"a2",verdict:"PASS",why:"ok"}]:[]),
        {id:"a3",verdict:scenario==="recover"&&o.prompt.includes("needle")?"PASS":"INSUFFICIENT_EVIDENCE",why:"gap"},
      ]}),usage:{promptTokens:1000,completionTokens:20,totalTokens:1020}};
    });
    const v=await judgeTask({...input,signal:ctl.signal,canRecover:()=>scenario!=="budget",
      target:{...target,evidence:{...evidence,recover:scenario!=="disable"}},pricing:{input:1,output:4},
      onCharge:usd=>charges.push(usd)});
    expect(prompts).toHaveLength(["recover","unresolved"].includes(scenario)?2:1);
    expect(charges.length).toBe(prompts.length);
    expect(charges.reduce((x,y)=>x+y,0)).toEqual(v.costUsd);
    expect(prompts[0]).not.toContain("needle");
    if(prompts[1]){
      expect(prompts[1]).toContain("needle");
      expect(prompts[1]).not.toContain("a2 the deliverable");
    }
    expect(v.decision).toBe(scenario==="recover"?"PASS":"INSUFFICIENT_EVIDENCE");
  }));
  it("protected deadline through fusion.delegate never pays a Judge or runs a second worker",()=>temp(async dir=>{
    let count=0,judge=0;
    const d=deps(dir,async()=>{judge++;return {content:"{}"};},{
      resolveRunMode:()=>mode({judge:target,workerTimeoutMs:500}),
      runTurn:async (session,_text,options)=>{
        count++;
        options.eventHook?.({type:"step_finished",stepIndex:0,summary:"",durationMs:1});
        mkdirSync(join(dir,"op"));
        for(const n of files)writeFileSync(join(dir,n),n.endsWith(".txt")?"0":JSON.stringify({operationId:"op",status:"PASS"}),{flag:"wx"});
        await new Promise<void>((ok,fail)=>{
          const guard=setTimeout(()=>fail(Error("no timeout")),5000);
          options.signal!.addEventListener("abort",()=>{clearTimeout(guard);ok();},{once:true});
        });
        return {session,stepCount:1,reason:"cancelled"};
      },
    });
    const files=["operation.lock","operation.log","result.json","exit_code.txt"].map(n=>"op/"+n);
    const tool=buildFusionDelegateTool(d);
    const task={tasks:[{id:"protected",instructions:"Execute once",files}]};
    const result=await tool.run(task,context(dir));
    expect(result.details.tasks).toMatchObject([{status:"needs_orchestrator",recovery:{recovered:true,technicalResult:"PASS"}}]);
    await tool.run(task,context(dir));
    expect(count).toBe(1);
    expect(judge).toBe(0);
  }),10000);
  it("preserves a real defect but does not replay a marked worker on a red Judge",()=>temp(async dir=>{
    const d=deps(dir,async()=>fileResponse("FAIL","attempt 1"),{resolveRunMode:()=>mode({judge:target,autoReplan:1})});
    const tasks=TASK.map(t=>({...t,instructions:"[ATOMIC_NO_RETRY] "+t.instructions}));
    const result=await buildFusionDelegateTool(d).run({tasks},context(dir));
    expect(d.briefs).toHaveLength(1);
    expect(result.details.tasks).toMatchObject([{judge:{decision:"FAIL"}}]);
    expect(result.details.replan).toBeUndefined();
  }));
  it.each(["unverified","partial","malformed","invented","real","legacy","pass"])("end to end worker retry policy: %s",kind=>temp(async dir=>{
    const lines:string[]=[];
    const d=deps(dir,async()=>{
      if(kind==="malformed")return {content:"{}"};
      if(kind==="legacy")return {content:'{"items":[{"id":"a2","pass":false,"why":"file clipped"}]}'};
      if(kind==="real" || kind==="invented")return fileResponse("FAIL",kind==="real"?"attempt 1":"invented quote");
      return fileResponse(kind==="partial"?"PARTIAL":kind==="pass"?"PASS":"INSUFFICIENT_EVIDENCE");
    },{resolveRunMode:()=>mode({judge:target}),emitEvent:(_s,e)=>{if(e.type==="fusion_worker")lines.push(e.summary??"");}});
    const result=await buildFusionDelegateTool(d).run({tasks:TASK},context(dir));
    const row=(result.details.tasks as Array<{status:string;judge:{decision:string}}>)[0]!;
    expect(d.briefs.length).toBe(kind==="real"?2:1);
    expect(row.status).toBe(kind==="pass"?"ok":"needs_orchestrator");
    expect(row.judge.decision).toBe(kind==="pass"?"PASS":kind==="partial"?"PARTIAL":"INSUFFICIENT_EVIDENCE");
    expect(lines.join("\n")).toContain("V2.29");
    if(kind==="real") {
      expect(lines.join("\n")).toContain("retry 1/1");
      expect(row).toMatchObject({judgeHistory:[{decision:"FAIL"},{decision:"INSUFFICIENT_EVIDENCE"}]});
      expect((row as unknown as {attempts:{kind:string}[]}).attempts.filter(a=>a.kind==="worker")).toHaveLength(2);
    }
  }));
  it("denies undeclared external reads and never treats inaccessible evidence as an empty file",()=>temp(async dir=>{
    let calls=0;
    const v=await judgeTask(make(dir,{...a,files:[join(process.cwd(),"package.json")]},async()=>{
      calls++;return response("a2","PASS");
    }));
    expect(v.decision).toBe("INSUFFICIENT_EVIDENCE");
    expect(calls).toBe(0);
  }));
  it("does not retry a check that never ran",()=>temp(async dir=>{
    const args=make(dir,a,async()=>response("a2","PASS"));
    const v=await judgeTask({...args,items:[{id:"a1",kind:"check",checkIndex:0,text:"check",judged:false}]});
    expect(v.decision).toBe("INSUFFICIENT_EVIDENCE");
    expect(v.unverified).toBeTruthy();
  }));
  it("tracks the first tool, path, status and cwd without leaking shell contents",()=>temp(async dir=>{
    let prompt="";
    const d=deps(dir,async o=>{prompt=o.prompt;return response("a2","PASS");},{resolveRunMode:()=>mode({judge:target})});
    const old=d.runTurn;
    d.runTurn=(s,m,o)=>{
      for(const tool of ["os.fs.write","os.shell.run"]){
        o.eventHook?.({type:"llm_event",event:{type:"tool_call_parsed",batchIndex:1,
          call:{tool,args:{path:"a.txt",cwd:"sub",cmd:"SECRET_COMMAND",content:"SECRET_CONTENT"}}}} as never);
        o.eventHook?.({type:"llm_event",event:{type:"tool_call_executed",batchIndex:1,
          result:{tool,status:"ok",summary:"SECRET_REPLY",details:{}}}} as never);
      }
      return old(s,m,o);
    };
    await buildFusionDelegateTool(d).run({tasks:TASK},context(dir));
    expect(prompt).toMatch(/E1 initial \S+ step=1 os\.fs\.write ok cwd="sub" path="a\.txt"/);
    expect(prompt).toMatch(/E2 initial \S+ step=1 os\.shell\.run ok/);
    expect(prompt).not.toContain("SECRET_");
  }));

  it("does not rewrite a successful output just because its tail was not seen",()=>temp(async dir=>{
    const d=deps(dir,async()=>({content:JSON.stringify({items:[{
      id:"a2",verdict:"FAIL",why:"log clipped before the checkpoint",quote:"attempt 1"
    }]})}),{resolveRunMode:()=>mode({judge:target})});
    const result=await buildFusionDelegateTool(d).run({tasks:TASK},context(dir));
    expect(d.briefs.length).toBe(1);
    expect(result.summary).toContain("INSUFFICIENT EVIDENCE");
  }));
  it("rechecks the missing middle only, without re-running a worker",()=>temp(async dir=>{
    let attempts=0,calls=0;
    const d=deps(dir,async o=>{
      calls++;
      return calls===1?fileResponse("INSUFFICIENT_EVIDENCE"):response("a2",o.prompt.includes("extra-proof")?"PASS":"INSUFFICIENT_EVIDENCE");
    },{resolveRunMode:()=>mode({judge:target})});
    const old=d.runTurn;
    d.runTurn=async(s,m,o)=>{
      const r=await old(s,m,o);
      attempts++;
      writeFileSync(join(dir,"a.txt"),"x".repeat(22000)+"extra-proof"+"x".repeat(22000));
      return r;
    };
    const result=await buildFusionDelegateTool(d).run({tasks:TASK},context(dir));
    expect([calls,attempts]).toEqual([2,1]);
    expect(result.summary).toContain("V2.29 t PASS");
  }));
  it("keeps a failed contractual check red even if the model would pass it",()=>temp(async dir=>{
    let paid=0;
    const input=make(dir,a,async()=>{paid++;return response("a2","PASS");});
    const verdict=await judgeTask({...input,items:[{id:"a1",kind:"check",checkIndex:0,text:"check",judged:false}],
      facts:{findings:[],checkOutcomes:[{task:"t",ok:false,detail:"exit 1"}]}});
    expect(verdict.decision).toBe("FAIL");
    expect(paid).toBe(0);
  }));
  it("accepts a specific repair only after rechecking the file",()=>temp(async dir=>{
    const d=deps(dir,async o=>o.prompt.includes("attempt 2")?fileResponse("PASS"):
      fileResponse("FAIL","attempt 1"),{resolveRunMode:()=>mode({judge:target})});
    const result=await buildFusionDelegateTool(d).run({tasks:TASK},context(dir));
    expect(d.briefs.length).toBe(2);
    expect(d.briefs[1]).toContain("Never rewrite a correct file");
    expect(result.summary).toContain("V2.29 t PASS");
  }));

  it.each(["pass","missing","mutated"])("V2.24 T05B through Fusion: %s",scenario=>temp(async dir=>{
    const prompts:string[]=[];
    const d=deps(dir,async o=>{
      prompts.push(o.prompt);
      if(prompts.length===1)return fileResponse("INSUFFICIENT_EVIDENCE");
      if(scenario==="mutated")writeFileSync(join(dir,"a.txt"),"different content");
      return response("a2","PASS");
    },{resolveRunMode:()=>mode({judge:target})});
    const old=d.runTurn;
    d.runTurn=async(s,m,o)=>{
      const result=await old(s,m,o);
      const shell={cmd:"python.exe",args:["-I","-B","producer.py"],cwd:join(dir,"prova"),shell:false,
        timedOut:false,durationMs:21,...(scenario==="missing"?{}:{exitCode:0})};
      for(const tool of ["os.shell.run","reply"]){
        o.eventHook?.({type:"llm_event",event:{type:"tool_call_executed",batchIndex:1,
          result:{tool,status:"ok",summary:"PRIVATE_OUTPUT",details:tool==="reply"?{}:shell}}} as never);
      }
      o.eventHook?.({type:"llm_event",event:{type:"assistant_reply",text:"T05B_CREATED\npassword=unsafe_value"}});
      writeFileSync(join(dir,"a.txt"),"a".repeat(54990)+"SAMPLE_CC7235"+"z".repeat(54997));
      return result;
    };
    if(scenario==="missing")d.escalationComplete=async o=>{
      prompts.push(o.prompt);
      return {content:JSON.stringify({items:[
        ...(prompts.length===1?[{id:"a3",verdict:"INSUFFICIENT_EVIDENCE",why:"missing process exit"}]:[{id:"a3",verdict:"INSUFFICIENT_EVIDENCE",why:"still missing process exit"}]),
        {id:"a2",verdict:prompts.length===1?"INSUFFICIENT_EVIDENCE":"PASS",why:"sample"}
      ]})};
    };
    const result=await buildFusionDelegateTool(d).run({tasks:TASK},context(dir));
    expect(d.briefs.length).toBe(1);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toContain("SAMPLE_CC7235");
    expect(prompts[1]).toContain("SAMPLE_CC7235");
    for(const text of prompts){
      expect(text).toContain('"args":["-I","-B","producer.py"]');
      expect(text).toContain("operations=1 terminal=1");
      expect(text).toContain("T05B_CREATED");
      expect(text).not.toContain("unsafe_value");
      expect(text).not.toContain("PRIVATE_OUTPUT");
      expect(text).toContain(scenario==="missing"?'"exitCode":null':'"exitCode":0');
    }
    const rows=result.details.tasks as Array<{judge:{unverified?:string}}>;
    expect(rows[0]).toMatchObject({status:scenario==="pass"?"ok":"needs_orchestrator",
      judge:{recovered:true,retried:false,criteria:{content:"PASS",procedure:scenario==="missing"?"INSUFFICIENT_EVIDENCE":"PASS",fact:"PASS"},
        execution:{operations:1,terminalCalls:1,shellCalls:1,shells:[{cmd:"python.exe",cwd:"prova"}]},
        integrity:scenario==="mutated"?"CHANGED":"MATCH"}});
    expect(rows[0]).toMatchObject({judge:{rounds:[
      [{id:"a2",decision:"INSUFFICIENT_EVIDENCE"},{id:"a3",decision:scenario==="missing"?"INSUFFICIENT_EVIDENCE":"PASS"}],
      [{id:"a2",decision:"PASS"},...(scenario==="missing"?[{id:"a3",decision:"INSUFFICIENT_EVIDENCE"}]:[])]
    ]}});
    if(scenario==="missing")expect(rows[0]?.judge.unverified).toContain("a3 still missing process exit");
  }));
  it("does not use a worker statement to prove a defect in the file",()=>temp(async dir=>{
    writeFileSync(join(dir,"a.txt"),"independent content");
    const input=make(dir,{...a,deliverable:"artifact"},async()=>fileResponse("FAIL","do not substitute"));
    const v=await judgeTask(input);
    expect(v.decision).toBe("INSUFFICIENT_EVIDENCE");
    expect(v.criteria).toMatchObject({content:"INSUFFICIENT_EVIDENCE",procedure:"PASS"});
  }));
  it.each(["secret","timeout","detached","inline","signal","denied"])("protects shell details: %s",kind=>{
    const trace=new JudgeTrace();
    const details={cmd:"python.exe",args:["-c","credential=PRIVATE"],shell:kind==="inline",cwd:tmpdir(),
      timedOut:kind==="timeout",detached:kind==="detached",signal:kind==="signal"?"SIGTERM":null,
      ...(kind==="denied"?{}:{exitCode:2}),stdout:"PRIVATE",env:{secret:"PRIVATE"}};
    trace.observe(tmpdir(),tmpdir(),"worker",{type:"llm_event",event:{type:"tool_call_executed",
      batchIndex:0,result:{tool:"os.shell.run",status:"error",details}}} as never);
    expect(trace.text()).not.toContain("PRIVATE");
    expect(trace.snapshot().shells[0]).toMatchObject({args:null,cmd:kind==="inline"?null:"python.exe",
      exitCode:["secret","inline"].includes(kind)?2:null});
  });
});

it("limits simultaneous independent judges with a configured review pool",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"judge-pool-"));
  try {
    let count=0, peak=0;
    const d=deps(dir,async()=>{
      peak=Math.max(peak,++count);
      await new Promise(r=>setTimeout(r,12));
      count--;
      return {content:JSON.stringify({items:[{id:"a2",pass:true,why:"ok"}]})};
    },{
      runTurn:async (session)=>({session,reason:"reply",stepCount:1}) as RunTurnResult,
      resolveRunMode:()=>mode({control:{total:3,judges:2,advisors:1,standby:[]}}),
    });
    const tasks=[1,2,3,4].map(i=>({id:"t"+i,title:"T"+i,instructions:"give the score",deliverable:"the score"}));
    const result=await buildFusionDelegateTool(d).run({tasks},
      {workingDir:dir,sessionId:"s-p",stepIndex:0,signal:new AbortController().signal});
    expect(peak).toBe(2);
    expect(result.details.peakJudges).toBe(2);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
