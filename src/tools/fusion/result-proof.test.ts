import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDelegateArgs } from "./delegate-args.js";
import { verifyReadPlan } from "./read-plan.js";
import { JudgeTrace } from "./judge-evidence.js";
import { buildAcceptanceChecklist, judgeTask } from "./judge.js";
import { ResultProof, resultRule } from "./result-proof.js";
import { osFsReadTool } from "../os/fs/fs-read.js";
import type { AgentLoopEvent } from "../../agent/agent-contract.js";

let dir:string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"proof-"));});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));
const cases = [
  ["Read inp.md and write the code it contains to answer.txt. Reply with the same code.",{"inp.md":"Code: PINE"},"PINE"],
  ["Leggi integralmente x.txt e y.txt e scrivi in answer.txt i due codici uniti senza spazi. Rispondi con lo stesso risultato.",{"x.txt":"Z2","y.txt":"M1"},"Z2M1"],
  ["Read only lines 2 through 4 of nums.txt and write their sum as digits to answer.txt. Reply with that number.",{"nums.txt":"9999\n-11\n13\n7\n9999"},"9"],
  ["Write only PROVA to answer.txt and reply PROVA. No reading is needed.",{},"PROVA"],
  ["Read lines 1-2 of a.txt and write their sum to answer.txt. Reply with that number.",{"a.txt":"9007199254740993\n2"},"9007199254740995"],
  ["Read all of parts.csv and write the sum of column length_mm to answer.txt. Reply with that number.", {"parts.csv": "id,length_mm\nA,10.15\nB,3.8\nC,-0.05"}, "13.9"],
  ["Leggi integralmente misure.md e scrivi la somma della colonna massa_g in answer.txt. Rispondi con quel numero.", {"misure.md": "|pezzo|massa_g|\n|---|---:|\n|A|2.15|\n|B|1.37|"}, "3.52"],
  ["Read all of part.json and write the numeric value of width_mm to answer.txt. Reply with that number.", {"part.json": "{\"height_mm\":55,\"width_mm\":24.125}"}, "24.125"],
  ["Read all of spec.json and actual.json and write PASS if actual_mm differs from nominal_mm by at most tolerance_mm, otherwise FAIL, to answer.txt. Reply with the same result.", {"spec.json": "{\"nominal_mm\":25,\"tolerance_mm\":0.02}", "actual.json": "{\"actual_mm\":25.02}"}, "PASS"],
  ["Read all of spec.json and actual.json and write PASS if actual_mm differs from nominal_mm by at most tolerance_mm, otherwise FAIL, to answer.txt. Reply with the same result.", {"spec.json": "{\"nominal_mm\":25,\"tolerance_mm\":0.02}", "actual.json": "{\"actual_mm\":24.979999999}"}, "FAIL"],
  ["Read all of a.json and b.json and write PASS if their contents match exactly character for character, otherwise FAIL, to answer.txt. Reply with the same result.",{"a.json":"{\"k\":1}","b.json":"{\"k\":1.0}"},"FAIL"],
  ["Leggi integralmente a.txt e b.txt e scrivi PASS se i file sono identici, altrimenti FAIL, in answer.txt. Rispondi con lo stesso risultato.",{"a.txt":"14 mm","b.txt":"14 mm"},"PASS"],
] as const;
const taskFor=(goal:string)=>{
  const parsed=parseDelegateArgs({tasks:[{id:"job",instructions:"Produce the answer.",files:["answer.txt"]}]});
  if(!parsed.ok || !verifyReadPlan(parsed.tasks,goal).ok) throw Error(goal);
  return parsed.tasks[0]!;
};
async function run(goal:string, files:Record<string,string>, text:string, reply:string, mode="normal") {
  const task=taskFor(goal);
  const proof=new ResultProof(resultRule(task,goal)!);
  const trace=new JudgeTrace(128,task.files,[],proof);
  const signal=new AbortController().signal;
  const emit=(event:unknown)=>trace.observe(dir,dir,"worker",{type:"llm_event",event} as AgentLoopEvent,
    {sessionId:"session",phase:"initial",instructions:goal});
  for (const {path,startLine,endLine} of task.requiredReads??[]) {
    writeFileSync(join(dir,path),files[path]!);
    const args={path,...(startLine?{offset:startLine,limit:endLine!-startLine+1}:{})};
    const result=await osFsReadTool.run(args,{sessionId:"session",stepIndex:1,signal,workingDir:dir});
    emit({type:"tool_call_parsed",batchIndex:0,call:{tool:"os.fs.read",args}});
    emit({type:"tool_call_executed",batchIndex:0,result});
    if (mode==="duplicate") {
      emit({type:"tool_call_parsed",batchIndex:0,call:{tool:"os.fs.read",args}});
      emit({type:"tool_call_executed",batchIndex:0,result});
    }
  }
  writeFileSync(join(dir,"answer.txt"),mode==="changed"?"tampered":text);
  for(const [tool,args] of [["os.fs.write",{path:"answer.txt",content:text}],["reply",{text:reply}]] as const) {
    emit({type:"tool_call_parsed",batchIndex:0,call:{tool,args}});
    emit({type:"tool_call_executed",batchIndex:0,result:{tool,status:"ok",details:{bytes:text.length},summary:"ok"}});
  }
  if(mode!=="missing")emit({type:"assistant_reply",text:reply});
  const items=buildAcceptanceChecklist(task,undefined,true);
  let calls=0;
  const verdict=await judgeTask({task,resultProof:proof,resultRequest:goal,items,contract:undefined,
    facts:{checkOutcomes:[],findings:[]},execution:trace.snapshot(),trace:trace.text(),reply,workingDir:dir,signal,
    target:{providerId:"local",model:"model",evidence:{fileChars:4096,totalChars:8192,instructionChars:2048,maxOutputTokens:512,recover:true}},
    pricing:undefined,canRecover:()=>mode!=="budget",complete:async({prompt})=>{
      calls++;
      const votes=items.filter(i=>i.judged).map(i=>({id:i.id,verdict:"PASS",why:"ok"}));
      if (mode==="format" && calls===2) expect(prompt).not.toContain("private-model-text");
      if (calls===1 || mode==="twice") {
        if (mode==="conflict") return {format:"schema",content:JSON.stringify({items:[votes[0],votes[0]]})};
        if (mode==="partial") return {format:"schema",content:JSON.stringify({items:[{...votes[0],verdict:"FAIL"}]})};
        if (mode==="incomplete") return {format:"schema",content:JSON.stringify({items:[votes[0]]})};
        if (mode==="mutate") writeFileSync(join(dir,"answer.txt"),"replacement");
        if (["mutate","format","twice","budget"].includes(mode))return {format:"schema",content:"private-model-text{"};
        if (mode==="refused") return {format:"schema",invalid:"refused",content:""};
      }
      return {format:"schema",content:JSON.stringify({items:votes})};
    }});
  return {verdict,calls,due:proof.gate.due};
}
for(const [goal,files,value] of cases){
  it("binds the write, output and reply for "+goal,async()=>{
    const r=await run(goal,files,value,value);
    expect(r.verdict.execution?.resultCheck?.code).toBe("MATCH");
    expect(r.verdict.green).toBe(true);
    expect(r.due).toBe(true);
    expect(r.calls).toBe(1);
  });
  it("blocks a wrong result despite a permissive Judge for "+goal,async()=>{
    const r=await run(goal,files,value+"X",value+"X");
    expect(r.verdict.execution?.resultCheck?.code).toBe("FILE_MISMATCH");
    expect(r.verdict.green).toBe(false);
    expect(r.calls).toBe(0);
    expect(r.due).toBe(false);
  });
}
it("credits identical repeated source reads",async()=>{
  const [goal,files,value]=cases[1];
  expect((await run(goal,files,value,value,"duplicate")).verdict.green).toBe(true);
});
it.each(["changed","missing","different"])("holds a %s artifact or reply",async mode=>{
  const [goal,files,value]=cases[0];
  const r=await run(goal,files,value,mode==="different"?"different":value,mode);
  expect(r.verdict.green).toBe(false);
  expect(r.calls).toBe(0);
});
it("does not interpret arbitrary prose, a different output or conditional examples",()=>{
  const [goal]=cases[0];
  for(const text of ["If authorized, "+goal,goal+" Unless empty.",goal.replace("answer","elsewhere")])
    expect(resultRule(taskFor(goal),text)).toBeUndefined();
});
it("stops a repeated identical read and clears the latch on retry",()=>{
  const task=taskFor(cases[0][0]);
  const proof=new ResultProof(resultRule(task,cases[0][0])!);
  const read={tool:"os.fs.read",id:"E1",step:1,phase:"initial",sessionId:"s",terminal:false,path:"inp.md",cwd:".",status:"ok"} as const;
  proof.observe(read,"");
  proof.observe(read,"");
  expect(proof.gate.due).toBe(false);
  proof.observe(read,"");
  expect(proof.gate.due).toBe(true);
  proof.reset();
  expect(proof.gate.due).toBe(false);
});

it("stops a read and incorrect write cycle without turning it into success",()=>{
  const task=taskFor(cases[0][0]);
  const proof=new ResultProof(resultRule(task,cases[0][0])!);
  const event={step:1,phase:"initial",sessionId:"s",terminal:false,cwd:".",status:"ok"} as const;
  for(let n=0;n<2;n++){
    proof.observe({...event,id:"R"+n,path:"inp.md",tool:"os.fs.read"},"");
    proof.observe({...event,id:"W"+n,path:"answer.txt",tool:"os.fs.write"},"","wrong");
  }
  expect(proof.gate.due).toBe(true);
  expect(proof.check(undefined,"wrong","wrong").code).toBe("UNPROVEN");
});

it.each(["format","incomplete"])("requests one structured review on %s and records the first issue",async mode=>{
  const [goal,files,value]=cases[0];
  const r=await run(goal,files,value,value,mode);
  expect(r.calls).toBe(2);
  expect(r.verdict).toMatchObject({green:true,recovered:true,formatIssue:mode==="format"?"syntax":"incomplete"});
  expect(r.verdict.rounds).toHaveLength(2);
  expect(JSON.stringify(r.verdict)).not.toContain("private-model-text");
});
it.each(["conflict","partial","budget","mutate","twice","refused"])("does not grant a pass on %s",async mode=>{
  const [goal,files,value]=cases[0];
  const r=await run(goal,files,value,value,mode);
  expect(r.calls).toBe(mode==="twice"?2:1);
  expect(r.verdict.green).toBe(false);
  if(mode==="mutate")expect(r.verdict.integrity).toBe("CHANGED");
});
it.each([
  "id,length_mm,length_mm\nA,1,2", "id,length_mm\nA,1,3", "id,length_mm\nA,1e2",
  "id,length_mm\nA,3.1234567899", "id,length_mm\nA,NaN", "id,length_mm\nA,\"1\"",
])("declines ambiguous measurements %s",async text=>{
  const goal="Read all of parts.csv and write the sum of column length_mm to answer.txt. Reply with that number.";
  const r=await run(goal,{"parts.csv":text},"1","1");
  expect(r.verdict.execution?.resultCheck?.code).toBe("UNPROVEN");
  expect(r.calls).toBe(0);
});
it.each(['{"width_mm":3,"width_mm":5}','{"width_mm":05}','{"width_mm":"5"}','{"width_mm":null}'])("declines non-canonical numeric objects %s",async text=>{
  const r=await run("Read all of part.json and write the numeric value of width_mm to answer.txt. Reply with that number.",{"part.json":text},"5","5");
  expect(r.verdict.green).toBe(false);
  expect(r.calls).toBe(0);
});

it("teaches the code format without putting the answer in the notice",()=>{
  const [goal] = cases[0];
  const proof = new ResultProof(resultRule(taskFor(goal),goal)!);
  const event={step:1,phase:"initial",sessionId:"s",terminal:false,cwd:".",status:"ok"} as const;
  const coverage = {truncated:false,startLine:1,endLine:1,totalLines:1,numbered:false};
  const action = { ...event, id:"r",path:"inp.md",tool:"os.fs.read", readCoverage:coverage };
  proof.observe(action as Parameters<ResultProof["observe"]>[0],"Codice: RISERVATO");
  expect(proof.gate.notice).toContain("senza etichetta");
  expect(proof.gate.notice).not.toContain("RISERVATO");
  proof.reset();
  expect(proof.gate.notice).toBeUndefined();
});
