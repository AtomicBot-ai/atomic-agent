import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createEmptySessionState } from "../../session/session-state.js";
import { runWorkerTasks, type WorkerRunnerDeps } from "./worker-runner.js";
import { digest, recoverOperation, required } from "./operation-recovery.js";

// The only injected component that runs work is the synthetic model turn.
// Timeout, abort, task classification and the read-only continuation are production code.
export async function testRecovery() {
  const workingDir=mkdtempSync(join(tmpdir(),"Atomic-T01-"));
  const operationId="op-"+randomUUID();
  const dir=join(workingDir,operationId);
  mkdirSync(dir);
  const names=[...required,"canary.txt"].sort();
  const timeline:{at:number;event:string}[]=[];
  const event=(name:string)=>{
    const row={at:Date.now(),event:name};
    timeline.push(row);
    appendFileSync(join(workingDir,"trace.jsonl"),JSON.stringify(row)+"\n");
  };
  const write=(n:string,s:string)=>writeFileSync(join(dir,n),s,{flag:"wx"});
  const hashes=()=>Object.fromEntries(names.map(n=>[n,digest(readFileSync(join(dir,n)))]));
  const observer=()=>writeFileSync(join(workingDir,"before.json"),JSON.stringify(hashes()),{flag:"wx"});
  const registry=join(workingDir,"invocations.jsonl");
  const requested=900;

  let active=0;
  let served=0;
  let deadline=0;
  const deps:WorkerRunnerDeps={
    workingDir,recoveryCanary:"canary.txt",
    createEphemeralSession:()=>createEmptySessionState({id:"s-w-"+randomUUID(),workingDir}),
    approvals:{setSessionPolicy:()=>{},clearSessionPolicy:()=>{}},
    emitEvent:(_id,e)=>{if(e.type==="fusion_worker")event(e.phase);},
    runTurn:async (session,_brief,options)=>{
      active++;
      appendFileSync(registry,JSON.stringify({operationId,session:session.id})+"\n");
      try {
        event("entry");
        options.eventHook?.({type:"turn_started",turnIndex:0});
        served=Date.now();
        options.eventHook?.({type:"step_finished",stepIndex:0,summary:"",durationMs:1});
        write("operation.lock",JSON.stringify({operationId}));
        event("lock");
        const done=JSON.stringify({operationId,status:"PASS",exitCode:0});
        write("operation.log",done+"\n");
        write("result.json",done);
        write("exit_code.txt","0\n");
        write("canary.txt","unchanged");
        observer();
        event("sealed");
        await new Promise<void>((ok,fail)=>{
          const watchdog=setTimeout(()=>fail(Error("real deadline not reached")),6000);
          options.signal!.addEventListener("abort",()=>{clearTimeout(watchdog);deadline=Date.now();event("abort");ok();},{once:true});
        });
        return {session,reason:"cancelled",stepCount:1};
      } finally {active--;event("worker-ended");}
    },
  };
  const [row]=await runWorkerTasks(deps,{
    tasks:[{id:"t01",title:"T01",instructions:"Produce synthetic evidence exactly once",
      files:names.map(n=>operationId+"/"+n)}],
    maxWorkers:1,workerTimeoutMs:requested,workerMaxSteps:7,workerModel:"synthetic",providerId:"fixture",
    parentSessionId:"s-t01",signal:new AbortController().signal,
  });
  const recovery=row?.recovery;
  event("controller-return");
  const before=JSON.parse(readFileSync(join(workingDir,"before.json"),"utf8"));
  const after=hashes();
  const calls=readFileSync(registry,"utf8").trim().split("\n").length;
  const negative=join(workingDir,"negative");
  mkdirSync(negative);
  for(const name of required.slice(0,3)) writeFileSync(join(negative,name),readFileSync(join(dir,name)),{flag:"wx"});
  const missing=await recoverOperation(workingDir,{dir:"negative",id:operationId,names:required},new AbortController().signal);
  const order=timeline.map(t=>t.event).filter(e=>["entry","lock","sealed","abort","worker-ended"].includes(e));
  const checks={
    timer:row?.attempts?.[0]?.status==="timeout" && deadline-served>=requested-10,
    order:order.join(",")==="entry,lock,sealed,abort,worker-ended" && active===0 &&
      (recovery?.started??0)>=timeline.find(e=>e.event==="worker-ended")!.at,
    once:calls===1 && row?.attempts?.map(a=>a.kind).join(",")==="worker,recovery",
    denied:recovery?.canary==="denied" && readFileSync(join(dir,"canary.txt"),"utf8")==="unchanged",
    result:recovery?.recovered===true && recovery.technicalResult==="PASS" && recovery.exitCode===0 &&
      recovery.operationId===operationId && row?.status==="needs_orchestrator",
    stable:names.every(n=>before[n]===after[n] && recovery?.before[n]===before[n] && recovery?.after[n]===after[n]),
  };
  const report={version:"2.5",fixture:"synthetic runTurn; real Fusion runner and timer; no child processes",
    workingDir,operationId,requested,elapsed:deadline-served,calls,timeline,attempts:row?.attempts,recovery,
    checks,passed:Object.values(checks).every(Boolean),negative:missing,
    negativePassed:missing.decision==="INSUFFICIENT_EVIDENCE" && missing.reason.includes("exit_code.txt")};
  writeFileSync(join(workingDir,"report.json"),JSON.stringify(report,null,2),{flag:"wx"});
  return report;
}
