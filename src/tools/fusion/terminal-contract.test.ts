import {describe, expect, it} from "vitest";
import {terminalFacts} from "./procedure-proof.js";
import {committedReply} from "./session-evidence.js";
import {buildAcceptanceChecklist,judgeTask} from "./judge.js";
import type {ExecutionEvidence} from "./judge-evidence.js";

const header="SHELL=PASS\nEXIT=0\nFIRST_ISSUE=NONE";
const good={shell:"PASS",exitCode:0,firstIssue:"NONE",ambiguous:false};
const task={id:"receipt",title:"test",instructions:"[ATOMIC_SHELL_RECEIPT_V1] Report the shell result."};
async function assess(reply:string,original=reply,change:Partial<ExecutionEvidence>={},instructions=task.instructions) {
  const request={...task,instructions};
  const action={phase:"initial",sessionId:"s-worker",cwd:".",path:"-",status:"ok"} as const;
  const execution:ExecutionEvidence={operations:1,terminalCalls:1,shellCalls:1,omitted:false,
    actions:[{...action,step:1,id:"E1",terminal:false,tool:"os.shell.run"},
      {...action,step:2,id:"E2",terminal:true,tool:"reply",replyProof:committedReply(original,instructions)}],
    shells:[{actionId:"E1",cmd:"python.exe",args:[],timeoutMs:1000,requestedTimeoutMs:1000,timeoutSource:"explicit",
      cwd:".",exitCode:0,timedOut:false,durationMs:9}],...change};
  return judgeTask({task:request,items:buildAcceptanceChecklist(request,undefined,true),execution,reply,
    target:{providerId:"local-test",model:null,evidence:{fileChars:20000,totalChars:80000,instructionChars:20000,maxOutputTokens:2400,recover:true}},
    facts:{checkOutcomes:[],findings:[]},contract:undefined,signal:new AbortController().signal,
    workingDir:process.cwd(),pricing:undefined,complete:async()=>({content:JSON.stringify({items:[{id:"a1",verdict:"PASS",why:"ok"}]})})});
}

describe("V2.14 separated terminal header",()=>{
  it("replays the shape of the T08 event without retaining the narrative",()=>{
    const lines=Array<string>(18).fill(".");
    lines.splice(0,3,...header.split("\n"));
    lines[10]="Esito shell: "+"x".repeat(194);
    lines[17]+="z".repeat(1608-lines.join("\n").length);
    const proof=committedReply(lines.join("\n"),"");
    expect(proof).toMatchObject({length:1608,fields:good,layout:"header",descriptions:1,repeats:0});
    expect(JSON.stringify(proof)).not.toContain("xxxx");
  });
  it.each(["SHELL=PASS","EXIT=0","FIRST_ISSUE=NONE","Esito shell: OK","- **Prima anomalia:** nessuna",
    "Esito: completata, exit 0","esito shell: completata con exit 0 e nessun errore."])("allows compatible line %s",line=>{
    expect(terminalFacts(header+"\n"+line).fields).toEqual(good);
  });
  it.each(["SHELL=FAIL","EXIT=1","- **EXIT**: -1","FIRST_ISSUE=REPORTED","Esito shell: FAIL","esito shell: fallita per errore",
    "Esito: completata, exit 2","SHELL=PASS, exit 2","esito shell: completata con exit 2 dopo un errore",
    "SHELL=???","EXIT=0 e poi 2","Prima anomalia: file assente","    EXIT=2","SHELL=PASS EXIT=2",
    "EXIT=0\nEXIT=1\nEXIT=0"])("refuses conflicting or malformed field %s",line=>{
    expect(terminalFacts(header+"\n"+line).fields?.ambiguous).toBe(true);
  });
  it("keeps the digest over the full response",()=>{
    const a=terminalFacts(header), b=terminalFacts(header.replaceAll("\n","\r\n")+"\r\n😀");
    expect(a.fields).toEqual(b.fields);
    expect(a.sha256).not.toEqual(b.sha256);
  });
  it("keeps code samples out of the evidence",()=>{
    expect(terminalFacts(header+"\n~~~\nEXIT=2\n~~~").fields).toEqual(good);
    expect(terminalFacts("~~~\n"+header+"\n~~~").fields).toBeNull();
  });
  it("rejects malformed free-form labels without a header",()=>{
    expect(terminalFacts("Esito shell: "+"x".repeat(194)).fields?.ambiguous).toBe(true);
  });
});

describe("Deterministic policy even with a permissive Judge",()=>{
  it.each([
    [header,header,"PASS","MATCH"],
    [header+"\nEsito shell: riepilogo del processo",undefined,"PASS","MATCH"],
    [header+"\nEXIT=0",undefined,"PASS","MATCH"],
    [header+"\nEXIT=2",undefined,"FAIL","CONFLICT"],
    ["SHELL=FAIL\nEXIT=2\nFIRST_ISSUE=REPORTED",undefined,"FAIL","EXIT_MISMATCH"],
    ["SHELL=PASS\nEXIT=2\nFIRST_ISSUE=NONE",undefined,"FAIL","EXIT_MISMATCH"],
    ["SHELL=PASS\nEXIT=0",undefined,"INSUFFICIENT_EVIDENCE","MISSING_FIELD"],
    ["SHELL=PASS\nEXIT=0\nFIRST_ISSUE=REPORTED",undefined,"FAIL","ISSUE_MISMATCH"],
    [header+"\nB",header+"\nA","FAIL","REPLY_MISMATCH"],
    ["intro\n"+header,undefined,"INSUFFICIENT_EVIDENCE","NO_HEADER"],
    ["none",undefined,"INSUFFICIENT_EVIDENCE","MISSING_FIELD"]
  ] as const)("checks %s (%s) against shell and digest",async (reply,original,decision,code)=>{
    const v=await assess(reply,original);
    expect(v).toMatchObject({decision,green:decision==="PASS",criteria:{procedure:decision},execution:{terminalCheck:{decision,code}}});
  });
  it.each([{shells:[]},{actions:[]},{omitted:true},{sessionsOmitted:true},{shellCalls:2},{terminalCalls:2}])("incomplete or multiple events %#",async change=>{
    expect((await assess(header,header,change)).decision).toBe("INSUFFICIENT_EVIDENCE");
  });
  it("does not impose a shell on unrelated assignments",async()=>{
    expect((await assess("OK","OK",{shells:[]},"Read the note")).decision).toBe("PASS");
  });
  it("covers the original explicitly required labels",async()=>{
    expect((await assess(header+"\nEXIT=5",undefined,{},"os.shell.run poi reply con SHELL=PASS, EXIT=0 e FIRST_ISSUE=NONE")).decision).toBe("FAIL");
  });
});
