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
    pricing:undefined,complete:async()=>{calls++;return {content:JSON.stringify({items:items.filter(i=>i.judged).map(i=>({id:i.id,verdict:"PASS",why:"ok"}))})};}});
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
