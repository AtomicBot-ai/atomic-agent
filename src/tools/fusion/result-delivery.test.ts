import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalGate } from "../../approval/approval-gate.js";
import type { AgentLoopEvent } from "../../agent/agent-contract.js";
import { osFsReadTool } from "../os/fs/fs-read.js";
import { buildOsFsWriteTool } from "../os/fs/fs-write.js";
import { parseDelegateArgs } from "./delegate-args.js";
import { inspectDeclaredFiles } from "./declared-files.js";
import { JudgeTrace } from "./judge-evidence.js";
import { buildAcceptanceChecklist, judgeTask } from "./judge.js";
import { verifyReadPlan } from "./read-plan.js";
import { ResultDelivery } from "./result-delivery.js";
import { ResultProof, resultRule } from "./result-proof.js";

const goal = "Read all of spec.json and actual.json and write PASS if actual_mm differs from nominal_mm by at most tolerance_mm, otherwise FAIL, to result.txt. Reply with the same result.";
let dir: string;
const out = () => join(dir,"result.txt");
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(),"atomic-stage-")); });
afterEach(async () => { await rm(dir,{recursive:true,force:true}); });

async function prepare(actual = "24.979999999", candidate = "PASS", authorized = true, comparison = false) {
  const request = comparison ? "Read all of spec.json and actual.json and write PASS if the files are identical, otherwise FAIL, to result.txt. Reply with the same result." : goal;
  return prepareWithRequest(request, actual, candidate, authorized, comparison);
}
async function prepareWithRequest(goal:string,actual:string,candidate:string,authorized:boolean,comparison:boolean) {
  const parsed = parseDelegateArgs({tasks:[{id:"job",instructions:goal,files:["result.txt"]}]});
  if (!parsed.ok || !verifyReadPlan(parsed.tasks,goal).ok) throw Error(goal);
  const task = parsed.tasks[0]!;
  const proof = new ResultProof(resultRule(task,goal)!,dir);
  const delivery = proof.delivery!;
  const trace = new JudgeTrace(128,task.files,[],proof);
  const signal = new AbortController().signal;
  const ctx = {workingDir:dir,sessionId:"session",signal,stepIndex:0};
  const emit = (event:unknown) => trace.observe(dir,dir,"worker",{type:"llm_event",event} as AgentLoopEvent,
    {sessionId:"session",phase:"initial",instructions:goal});
  const parsedCall = (tool:string,args:unknown) => emit({ type:"tool_call_parsed",batchIndex:0,call:{tool,args} });
  const executed = (result:unknown) => emit({type:"tool_call_executed",batchIndex:0,result});
  for (const [path,body] of [["spec.json",'{"nominal_mm":25,"tolerance_mm":0.02}'],["actual.json",'{"actual_mm":'+actual+'}']] as const) {
    await writeFile(join(dir,path),comparison ? (path==="spec.json"?"14":actual) : body);
    parsedCall("os.fs.read",{path});
    executed(await osFsReadTool.run({path},ctx));
  }
  if(comparison){
    expect(proof.gate.writeReady).toBe(true);
    expect(proof.gate.notice).toContain("os.fs.write");
    expect(proof.gate.notice).toContain("result.txt");
  }
  const previews:unknown[]=[];
  const gate = new ApprovalGate({emit:r=>{
    previews.push(r.preview);
    queueMicrotask(()=>gate.resolve({approvalId:r.approvalId,approved:authorized}));
  }});
  const writer = buildOsFsWriteTool({approvals:gate,approvalRequired:true});
  const args = {path:"result.txt",content:candidate};
  parsedCall("os.fs.write",args);
  const result = await writer.run(args,{...ctx,resultWrite:delivery});
  executed(result);
  const vote = async (reply:string,pass=true) => {
    parsedCall("reply",{text:reply});
    executed({tool:"reply",status:"ok",details:{},summary:"ok"});
    emit({type:"assistant_reply",text:reply});
    const items = buildAcceptanceChecklist(task,undefined,true);
    return judgeTask({task,resultProof:proof,resultRequest:goal,items,contract:undefined,
      facts:{checkOutcomes:[],findings:[]},execution:trace.snapshot(),trace:trace.text(),reply,workingDir:dir,signal,
      target:{providerId:"local",model:"model",evidence:{fileChars:4096,totalChars:8192,instructionChars:2048,maxOutputTokens:512,recover:true}},
      pricing:undefined,complete:async({prompt})=>{
        expect(prompt).toContain("approved staged file");
        if(comparison){
          expect(prompt).not.toContain("identical check MATCH");
          expect(prompt).toContain(reply==="PASS"?"contents are identical":"contents differ");
          expect(prompt).toContain("required literal output is "+reply);
        }else{
        const disposition = reply === "PASS" ? "within" : "outside";
        expect(prompt).toContain(`measurement ${disposition} tolerance. Required literal output: ${reply}.`);
        expect(prompt).not.toContain("tolerance check MATCH");
        }
        expect(await readdir(dir)).not.toContain("result.txt");
        return {format:"schema",content:JSON.stringify({items:items.filter(i=>i.judged).map(i=>({id:i.id,verdict:pass?"PASS":"PARTIAL",why:"review"}))})};
      }});
  };
  return {proof,delivery,result,previews,vote,writer,ctx,trace,emit,parsedCall,executed};
}

describe("approved staged Fusion results",()=>{
  it.each([["14","PASS"],["14.0","FAIL"]])("separates the comparison of %s from task compliance", async(actual,expected)=>{
    const {vote,delivery}=await prepare(actual,expected,true,true);
    const v=await vote(expected);
    expect(v.execution?.resultCheck?.code).toBe("MATCH");
    expect(v.green).toBe(true);
    expect(await delivery.publish(()=>v.green)).toBe(true);
  });
  it.each([["25.02","PASS","PASS"],["25.020000001","PASS","FAIL"],["24.979999999","PASS","FAIL"],["24.98","FAIL","PASS"]])(
    "stages actual %s from proposal %s, publishes %s",async(actual,proposal,expected)=>{
      const {delivery,previews,result,vote}=await prepare(actual,proposal);
      expect(previews).toEqual([expected]);
      expect(result.details.staged).toBe(true);
      expect(delivery.corrected).toBe(proposal!==expected);
      expect(delivery.acceptsReply(expected)).toBe(true);
      expect(delivery.acceptsReply(expected+" extra")).toBe(false);
      expect(await readdir(dir)).not.toContain("result.txt");
      const check=await inspectDeclaredFiles(["result.txt","other"],dir,Date.now(),f=>delivery.bytes(f));
      expect(check.missing).toEqual(["other"]);
      const v=await vote(expected);
      expect(v.execution?.resultCheck?.code).toBe("MATCH");
      expect(v.green).toBe(true);
      expect(await delivery.publish(()=>v.green)).toBe(true);
      expect(await readFile(out(),"utf8")).toBe(expected);
      expect(await delivery.publish(()=>true)).toBe(false);
      expect((await readdir(dir)).some(s=>s.startsWith(".atomic-"))).toBe(false);
    });
  it("holds after a rejected review even when the calculation is correct",async()=>{
    const {vote,delivery}=await prepare();
    const verdict=await vote("FAIL",false);
    expect(verdict.green).toBe(false);
    expect(await delivery.publish(()=>verdict.green)).toBe(false);
    expect(await readdir(dir)).not.toContain("result.txt");
  });
  it("does not turn a wrong reply into proof",async()=>{
    const {vote}=await prepare();
    expect((await vote("PASS")).execution?.resultCheck?.code).toBe("REPLY_MISMATCH");
    expect(await readdir(dir)).not.toContain("result.txt");
  });
  it("protects a file that appears while the judge runs",async()=>{
    const {delivery}=await prepare();
    await writeFile(out(),"other");
    expect(await delivery.publish(()=>true)).toBe(false);
    expect(await readFile(out(),"utf8")).toBe("other");
  });
  it("rejects a changed measurement without publishing",async()=>{
    const {delivery}=await prepare();
    await writeFile(join(dir,"actual.json"),'{"actual_mm":25}');
    expect(await delivery.publish(()=>true)).toBe(false);
    expect(await readdir(dir)).not.toContain("result.txt");
  });
  it("requires permission for the corrected proposal",async()=>{
    await expect(prepare(undefined,"PASS",false)).rejects.toThrow();
    expect(await readdir(dir)).not.toContain("result.txt");
  });
  it("never overwrites a prior result",async()=>{
    await writeFile(out(),"prior");
    await expect(prepare()).rejects.toThrow();
    expect(await readFile(out(),"utf8")).toBe("prior");
  });
  it("holds invalid proposals and unparseable inputs",async()=>{
    await expect(prepare(undefined,"cannot determine")).rejects.toThrow();
    await expect(prepare("1e2")).rejects.toThrow();
    expect(await readdir(dir)).not.toContain("result.txt");
  });
  it("invalidates the prepared value on a retry",async()=>{
    const {proof,delivery}=await prepare();
    proof.reset();
    expect(delivery.bytes("result.txt")).toBeUndefined();
    expect(await delivery.publish(()=>true)).toBe(false);
    expect(()=>delivery.prepare(out(),"PASS")).toThrow();
  });
  it("refuses an alias, append and a different target",async()=>{
    const {proof,writer,ctx,delivery}=await prepare();
    proof.reset();
    expect(()=>delivery.prepare(join(dir,"other.txt"),"FAIL")).toThrow();
    await expect(writer.run({path:"result.txt",mode:"append",content:"FAIL"},{...ctx,resultWrite:delivery})).rejects.toThrow();
    expect(()=>new ResultDelivery(dir,"../x",s=>s,async()=>true).prepare(join(dir,"../x"),"x")).toThrow();
  });
  it("cancels between staging and linking without leaking temp files",async()=>{
    const record = vi.fn(async()=>{});
    const d = new ResultDelivery(dir,"result.txt",s=>s,async()=>true);
    d.hold(out(),"x","x",record);
    let polls=0;
    expect(await d.publish(()=>++polls<3)).toBe(false);
    expect(await readdir(dir)).toEqual([]);
    expect(record).not.toHaveBeenCalled();
  });
});

describe("staged write with a progress reply", () => {
  it("preserves the write but requires a separate verified final reply", async () => {
    const { parsedCall, executed, emit, vote, delivery, proof } = await prepare();
    parsedCall("reply", {text:"PASS"});
    executed({tool:"reply",status:"ok",details:{progressNote:true}});
    emit({type:"assistant_reply",text:"PASS",progressNote:true});
    expect(proof.gate.due).toBe(true);
    expect(delivery.acceptsReply("PASS")).toBe(false);
    const checked = await vote("FAIL");
    expect(checked.green).toBe(true);
    expect(await delivery.publish(()=>checked.green)).toBe(true);
    expect(await readFile(out(),"utf8")).toBe("FAIL");
  });

  it.each(["next-step","repeated","different-session","other-tool"])(
    "does not excuse a %s event after staging", async kind => {
      const { parsedCall, executed, vote, trace } = await prepare();
      if (kind==="next-step") trace.observe(dir,dir,"worker",{type:"step_finished"} as AgentLoopEvent,
        {sessionId:"session",phase:"initial",instructions:goal});
      const note = {tool:"reply",status:"ok",summary:"progress",details:{progressNote:true},truncated:false} as const;
      if (kind==="different-session") trace.observe(dir,dir,"worker",{type:"llm_event",
        event:{type:"tool_call_executed",batchIndex:1,batchSize:2,result:note}},
        {sessionId:"other",phase:"initial",instructions:goal});
      else {
        if (kind==="repeated") executed(note);
        parsedCall("reply",{text:"FAIL"});
        executed(kind==="other-tool" ? {...note,tool:"os.fs.read"} : note);
      }
      expect((await vote("FAIL")).green).toBe(false);
      expect(await readdir(dir)).not.toContain("result.txt");
    },
  );
});
