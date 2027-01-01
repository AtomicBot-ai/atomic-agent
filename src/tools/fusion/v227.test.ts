import { literalReplyMismatch } from "./terminal-contract.js";
import { describe,expect,it } from "vitest";
import { readObligations,verifyReadPlan } from "./read-plan.js";
import { parseDelegateArgs } from "./delegate-args.js";
import { judgeFormat,validVotes } from "./judge-format.js";
import { RoleUsage } from "./role-usage.js";
import type { CompletionResult } from "../../llm/provider/completion-types.js";

const plan=(instructions="Prepare out.txt",id="A")=>{
  const result=parseDelegateArgs({tasks:[{id,instructions,files:["out.txt"]}]});
  if(!result.ok)throw Error(result.error);
  return result.tasks[0]!;
};
describe("Independent input obligations",()=>{
  it.each([
    ["Leggi integralmente a.md e b.md, poi scrivi out.txt.",[{path:"a.md"},{path:"b.md"}]],
    ["Read all of a.md and the first four lines of data.txt. Write out.txt.",[{path:"a.md"},{path:"data.txt",startLine:1,endLine:4}]],
    ["Read only lines 2 through 5 inclusive of data.txt and write out.txt.",[{path:"data.txt",startLine:2,endLine:5}]],
    ["Leggi soltanto le prime dieci righe di prove.log e scrivi out.txt.",[{path:"prove.log",startLine:1,endLine:10}]],
    ["Leggi le righe 3–8 di s.csv e scrivi out.txt.",[{path:"s.csv",startLine:3,endLine:8}]],
    ["Read notes.md, then read source.md and write out.txt",[{path:"notes.md"},{path:"source.md"}]],
    ["Do not read sample.md. Write out.txt.",[]],
    ["Scrivi solo OK in out.txt, senza leggere file.",[]],
    ["Write out.txt. No reading is needed.",[]]
  ] as const)("rebuilds missing inputs for %s",(request,wanted)=>{
    const task=plan();
    expect(verifyReadPlan([task],request).ok).toBe(true);
    expect(task.requiredReads??[]).toEqual(wanted);
    expect(verifyReadPlan([task],request)).toEqual({ok:true,repairs:[]});
  });
  it("restores a whole file when the planner declared a subset",()=>{
    const t=plan("Read only lines 1-3 of a.txt");
    t.requiredReads=[{path:"a.txt",startLine:1,endLine:3}];
    expect(verifyReadPlan([t],"Leggi integralmente a.txt")).toEqual({ok:true,repairs:["A"]});
    expect(t.requiredReads).toEqual([{path:"a.txt"}]);
  });
  it.each(["Read a.md or b.md", "Read the attached file","Read ../x.md","Read out.txt","Read lines 5-2 of a.txt","Read the last two lines of file.txt"])("refuses ambiguous or unsafe %s",request=>{
    expect(verifyReadPlan([plan()],request).ok).toBe(false);
  });
  it("refuses to assign a missing shared owner by position",()=>{
    const tasks=[plan("Read a.md","a"),plan("Prepare output","b")];
    expect(verifyReadPlan(tasks,"Read a.md and b.md").ok).toBe(false);
    expect(tasks.every(t=>!t.requiredReads)).toBe(true);
  });
  it("accepts an empty optional array only for an explicit no-read brief and rechecks the request",()=>{
    const result=parseDelegateArgs({tasks:[{id:"A",instructions:"Create out.txt. No reading is needed.",files:["out.txt"],requiredReads:[]}]});
    if(!result.ok)throw Error(result.error);
    expect(result.tasks[0]?.requiredReads).toBeUndefined();
    expect(verifyReadPlan(result.tasks,"Read terms.txt and write out.txt.")).toEqual({ok:true,repairs:["A"]});
    expect(result.tasks[0]?.requiredReads).toEqual([{path:"terms.txt"}]);
  });
  it("does not grant a read to an output reference",()=>{
    expect(readObligations("Write out.txt with the answer")).toEqual([]);
  });
});

describe("Judge wire",()=>{
  const yes={id:"a1",verdict:"PASS",why:"verified"};
  it.each([[yes,yes],[{...yes,id:"ax"}],[{...yes,why:" "}],[{...yes,verdict:"OK"}],[{...yes,pass:true}],[]])("does not accept invalid items %#",(...args)=>{
    expect(validVotes(args,["a1"],true)).toBe(false);
  });
  it("keeps all four verdicts and validates nullable strict output",()=>{
    const f=judgeFormat([{id:"a1"}],true);
    expect(f.responseFormat.strict).toBe(true);
    for(const verdict of ["PASS","FAIL","PARTIAL","INSUFFICIENT_EVIDENCE"]){
      expect(f.grammar).toContain(verdict);
      expect(validVotes([{...yes,verdict,quote:null,actionIds:null}],["a1"],true)).toBe(true);
    }
    expect(validVotes([yes,yes],["a1","a2"],true)).toBe(false);
    expect(validVotes([{id:"a1",pass:false,why:"missing"}],["a1"],false)).toBe(true);
  });
});

describe("Fusion metering",()=>{
  const usage={promptTokens:100,completionTokens:20,totalTokens:120,cachedTokens:50};
  const price={input:2,cacheRead:1,output:4};
  const request={providerId:"local",prompt:"hi",maxOutputTokens:5,signal:new AbortController().signal};
  it("reconciles roles, deduplicates events, does not add cache twice",async()=>{
    const ledger=new RoleUsage("s");
    const c={usage,modelId:"m",timing:{promptMs:4,predictedMs:6}} as CompletionResult;
    const event={};
    for(let i=0;i<2;i++)ledger.observe(event,c,"A","Worker","initial","p","m",price);
    ledger.observe({},c,"A","Review","initial","p","m",price);
    const call=ledger.side(async()=>({content:"",usage}),()=>price);
    await call(request);
    await call({...request,phase:"review",judgeFormat:judgeFormat([{id:"a"}],true)});
    const {roles,total,calls}=ledger.report();
    expect(roles.map(r=>r.calls)).toEqual([1,1,1,1]);
    expect(total).toMatchObject({calls:4,input:400,output:80,cache:200,missingUsage:0});
    expect(total.estimatedUsd).toBeCloseTo(4*230/1e6);
    expect(new Set(calls.map(c=>c.id)).size).toBe(4);
  });
  it("preserves failed attempts with unknown usage",async()=>{
    const ledger=new RoleUsage("s");
    await expect(ledger.side(async()=>{throw Error("offline")})(request)).rejects.toThrow("offline");
    expect(ledger.report().total).toMatchObject({calls:1,input:null,cache:null,estimatedUsd:null,missingUsage:1});
  });
});

it("checks explicit terminal literals independently of the Judge",()=>{
  expect(literalReplyMismatch('Reply exactly with "three words here".',"other")).toBe(true);
  expect(literalReplyMismatch("Rispondi solo VALORE=3.","VALORE=4")).toBe(true);
  expect(literalReplyMismatch("Reply only STATUS=READY.","STATUS=READY")).toBe(false);
  expect(literalReplyMismatch("If successful reply only STATUS=READY.","STATUS=FAILED")).toBe(false);
  expect(literalReplyMismatch("Reply only with the total.","12")).toBe(false);
});
