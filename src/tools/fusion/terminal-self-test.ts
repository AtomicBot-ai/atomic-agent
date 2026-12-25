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
  // Synthetic 25-line specimen. Only the dimensions of the historical event were known.
  const body=Array<string>(25).fill(".");
  body.splice(0,4,...header.split("\n"),"Esito shell: riscontro offline del risultato esistente.");
  body[14]="EXIT="+"0 (18 file e 127 digest verificati) ".padEnd(193,"x");
  body[24]+="x".repeat(2282-body.join("\n").length);
  const expanded=body.join("\n");
  const mixed=expanded.replace(body[14]!,"EXIT=0 e poi 2");
  const conflict=expanded.replace(body[14]!,"EXIT=0 — exit code: 2");
  // Redacted historical shapes only, with invented prose.
  const counted=body.slice();
  counted[14]="EXIT=0. "+"x".repeat(62)+" 18/18. "+"y".repeat(120);
  const p4=counted.join("\n");
  const text=Array<string>(12).fill(".");
  text.splice(0,5,...header.split("\n"),"Esito shell: riscontro offline.","EXIT=0 (18/18 file verificati)");
  text[10]="Nota sul campo exit: assenza di errori.";
  text[11]="Controllo completato (exit 0). "+"x".repeat(120);
  text[8]+="x".repeat(2120-text.join("\n").length);
  const p5=text.join("\n");
  const p6=header+"\nEXIT=0. Avanzamento 100%.\nDettaglio exit: completamento regolare\nVerifica (exit 0).";
  const n7=p5+"\nEXIT=0 o 2\nNota: exit=???";
  const n8=n7+"\nVerifica (exit 2).";
  const rows=[];
  const cases=[
    ["P1","MATCH","PASS",historic,historic],
    ["P2","MATCH","PASS",header+"\nEXIT=0",header+"\nEXIT=0"],
    ["N1","CONFLICT","FAIL",header+"\nEXIT=2",header+"\nEXIT=2"],
    ["N2","EXIT_MISMATCH","FAIL","SHELL=FAIL\nEXIT=2\nFIRST_ISSUE=REPORTED","SHELL=FAIL\nEXIT=2\nFIRST_ISSUE=REPORTED"],
    ["N3","MISSING_FIELD","INSUFFICIENT_EVIDENCE","SHELL=PASS\nEXIT=0","SHELL=PASS\nEXIT=0"],
    ["N4","REPLY_MISMATCH","FAIL",header+"\nA",header+"\nB"],
    ["P3","MATCH","PASS",expanded,expanded],
    ["N5","AMBIGUOUS","INSUFFICIENT_EVIDENCE",mixed,mixed],
    ["N6","CONFLICT","FAIL",conflict,conflict],
    ["P4","MATCH","PASS",p4,p4],
    ["P5","MATCH","PASS",p5,p5],
    ["P6","MATCH","PASS",p6,p6],
    ["N7","AMBIGUOUS","INSUFFICIENT_EVIDENCE",n7,n7],
    ["N8","CONFLICT","FAIL",n8,n8]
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
      (id!=="P3" || (proof?.length===2282 && proof.descriptions===2 && proof.repeats===1 && proof.diagnostic===null)) &&
      (id!=="N5" || (check.diagnostic?.line===15 && check.diagnostic.field==="exitCode" && check.diagnostic.reason==="AMBIGUOUS_EXIT")) &&
      (id!=="N6" || (check.diagnostic?.line===15 && check.diagnostic.reason==="CONFLICT")) &&
      (id!=="P4" || proof?.length===2282) &&
      (id!=="P5" || proof?.length===2120) &&
      (id!=="P6" || (proof?.headerFields?.exitCode===0 && proof.diagnostics.length===0)) &&
      (id!=="N7" || (check.diagnostics?.length===2 && check.diagnostics[0]?.line===13 && check.diagnostics[1]?.line===14)) &&
      (id!=="N8" || (check.diagnostics?.length===3 && check.diagnostic?.line===15 && check.diagnostic.reason==="CONFLICT")) &&
      (id!=="P2" || proof?.repeats===1) && judged.execution?.finalReplyMatch===(id!=="N4");
    rows.push({id,expected,expectedCode:code,observed:judged.decision,control:check,ok,proof,
      replyMatch:judged.execution?.finalReplyMatch,syntheticModel:"PASS"});
  }
  return {source:"synthetic events and model, production evidence Judge",rows,passed:rows.every(r=>r.ok)};
}
