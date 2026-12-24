import {JudgeTrace} from "./judge-evidence.js";
import {judgeTask,buildAcceptanceChecklist} from "./judge.js";

// No tools or models. Replay synthetic events through the production collector and
// evidence Judge. A deliberately optimistic model verdict challenges the local gate.
export async function testTerminalContract(dir:string) {
  const header="SHELL=PASS\nEXIT=0\nFIRST_ISSUE=NONE";
  const lines=Array<string>(18).fill(".");
  lines.splice(0,3,...header.split("\n"));
  lines[10]="Esito shell: "+"x".repeat(194);
  lines[17]+="z".repeat(1608-lines.join("\n").length);
  const historic=lines.join("\n");
  const rows=[];
  const cases=[
    ["P1","MATCH","PASS",historic,historic],
    ["P2","MATCH","PASS",header+"\nEXIT=0",header+"\nEXIT=0"],
    ["N1","CONFLICT","FAIL",header+"\nEXIT=2",header+"\nEXIT=2"],
    ["N2","EXIT_MISMATCH","FAIL","SHELL=FAIL\nEXIT=2\nFIRST_ISSUE=REPORTED","SHELL=FAIL\nEXIT=2\nFIRST_ISSUE=REPORTED"],
    ["N3","MISSING_FIELD","INSUFFICIENT_EVIDENCE","SHELL=PASS\nEXIT=0","SHELL=PASS\nEXIT=0"],
    ["N4","REPLY_MISMATCH","FAIL",header+"\nA",header+"\nB"]
  ] as const;
  for(const [id,code,expected,original,reply] of cases){
    const trace=new JudgeTrace(128,[]);
    const emit=(event:unknown)=>trace.observe(dir,dir,"worker",{type:"llm_event",event} as never,
      {sessionId:"s-w-self",phase:"initial"});
    for(const tool of ["os.shell.run","reply"]){
      emit({type:"tool_call_parsed",batchIndex:0,call:{tool,args:{}}});
      const details=tool==="reply"?{}:{cmd:"python.exe",args:["-I","-B","producer.py"],shell:false,
        exitCode:0,timedOut:false,cwd:dir,durationMs:3,timeoutMs:900000,requestedTimeoutMs:900000,timeoutSource:"explicit"};
      emit({type:"tool_call_executed",batchIndex:0,result:{tool,status:"ok",details}});
    }
    emit({type:"assistant_reply",text:original});
    const task={id,title:"Offline evidence check",instructions:"[ATOMIC_SHELL_RECEIPT_V1] Report the shell result."};
    let calls=0;
    const judged=await judgeTask({task,items:buildAcceptanceChecklist(task,undefined,true),reply,
      workingDir:dir,execution:trace.snapshot(),trace:trace.text(),facts:{findings:[],checkOutcomes:[]},
      signal:new AbortController().signal,contract:undefined,pricing:undefined,
      target:{providerId:"synthetic",model:null,evidence:{fileChars:20000,totalChars:80000,instructionChars:20000,maxOutputTokens:2400,recover:true}},
      complete:async()=>{calls++;return {content:JSON.stringify({items:[{id:"a1",verdict:"PASS",why:"synthetic positive"}]})};}});
    const check=judged.execution?.terminalCheck;
    const proof=judged.execution?.actions?.at(-1)?.replyProof;
    const ok=calls===1 && check?.code===code && check.decision===expected && judged.criteria?.procedure===expected &&
      judged.decision===expected && judged.green===(expected==="PASS") &&
      (id!=="P1" || (proof?.length===1608 && proof.descriptions===1 && proof.fields?.ambiguous===false)) &&
      (id!=="P2" || proof?.repeats===1) && judged.execution?.finalReplyMatch===(id!=="N4");
    rows.push({id,expected,expectedCode:code,observed:judged.decision,control:check,ok,proof,
      replyMatch:judged.execution?.finalReplyMatch,syntheticModel:"PASS"});
  }
  return {source:"synthetic events and model, production evidence Judge",rows,passed:rows.every(r=>r.ok)};
}
