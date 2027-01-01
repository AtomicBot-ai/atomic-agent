import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { judgeTask, buildAcceptanceChecklist } from "./judge.js";
import type { ExecutionEvidence } from "./judge-evidence.js";
import { committedReply } from "./session-evidence.js";

export const d1Why = "E1 read the specified file with exactly the required arguments, returning all 120 lines without truncation. E2 performed the sole write to the required path. E3 immediately returned only PARERE=PROVA, consistent with the verified D1 PROVA result. The single session recorded exactly two operations and one terminal response, with no retries, shell calls or additional actions.";

export async function replayReview(workingDir:string,why:string,options:{
  raw?:string; clipped?:boolean; short?:boolean; missing?:boolean; omitted?:boolean; mismatch?:boolean;
  second?:string; conflict?:boolean; terminal?:boolean
}={}) {
  const path="d1-bis.txt";
  const reply="PARERE=PROVA";
  const task={id:"D1",title:"D1",files:[path],instructions:(options.terminal?"[ATOMIC_SHELL_RECEIPT_V1] ":"")+"Read all of D1.md, write d1-bis.txt and reply only PARERE=PROVA"};
  const contract={checks:[{task:"D1",command:"unused"}]};
  const base={phase:"initial" as const,sessionId:"sim",status:"ok",cwd:".",terminal:false};
  const execution:ExecutionEvidence={operations:2,terminalCalls:1,shellCalls:0,shells:[],omitted:!!options.omitted,
    actions:[
      {...base,id:"E1",step:1,tool:"os.fs.read",path:"D1.md",readCoverage:options.missing?null:{
        startLine:1,endLine:options.short?10:120,totalLines:120,truncated:!!options.clipped,numbered:false,prefixHash:"d3a703424be60396"}},
      {...base,id:"E2",step:2,tool:"os.fs.write",path,writtenBytes:80},
      {...base,id:"E3",step:3,tool:"reply",path:"-",terminal:true,replyProof:committedReply(options.mismatch?"different":reply,task.instructions)}
    ]};
  const target={providerId:"test",model:"offline",evidence:{fileChars:20000,totalChars:80000,instructionChars:20000,maxOutputTokens:2400,recover:!!options.second}};
  let calls=0;
  return judgeTask({task,items:buildAcceptanceChecklist(task,contract,true),facts:{checkOutcomes:[{task:"D1",ok:true,detail:"ok"}],findings:[]},reply,execution,contract,workingDir,target,pricing:undefined,signal:new AbortController().signal,
    complete:async()=>({content:JSON.stringify({items:[
      ...(calls++===0?[{id:"a3",verdict:"PASS",why:"report consistent"}]:[]),
      {id:"a4",verdict:calls===1?(options.raw??"PASS"):"PASS",why:calls===1?why:options.second,...(options.conflict?{pass:false}:{})}
    ]})})});
}

export async function testJudgeGap(dir:string){
  writeFileSync(join(dir,"d1-bis.txt"),"PARERE=PROVA\nSynthetic review only.\n",{flag:"wx"});
  const pos=await replayReview(dir,d1Why);
  const clipped=await replayReview(dir,d1Why,{clipped:true});
  const gap=await replayReview(dir,"Read without truncation but cannot verify the result");
  const explicit=await replayReview(dir,d1Why,{raw:"INSUFFICIENT_EVIDENCE"});
  const retry=await replayReview(dir,"read truncated",{second:d1Why});
  const partial=await replayReview(dir,"lettura completa",{short:true,second:"all read in full"});
  const trace=clipped.items.find(i=>i.id==="a4");
  const checks={
    requiredReads: partial.decision==="INSUFFICIENT_EVIDENCE" && partial.rounds?.length===1 &&
      partial.execution?.readCheck?.nextLine===11,
    d1:pos.decision==="PASS" && pos.criteria?.procedure==="PASS",
    clipped:clipped.decision==="INSUFFICIENT_EVIDENCE",
    otherGap:gap.decision==="INSUFFICIENT_EVIDENCE",
    explicit:explicit.decision==="INSUFFICIENT_EVIDENCE",
    raw:trace?.rawVerdict==="PASS" && trace.decision==="INSUFFICIENT_EVIDENCE" && trace.decisionSource==="READ_COVERAGE",
    rounds:retry.decision==="PASS" && retry.rounds?.length===2 && retry.rounds[0]?.[1]?.rawVerdict==="PASS" && retry.rounds[0]?.[1]?.decision==="INSUFFICIENT_EVIDENCE" && retry.rounds[1]?.[0]?.decision==="PASS"
  };
  return {...checks,passed:Object.values(checks).every(Boolean)};
}
