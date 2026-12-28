import { parseDelegateArgs } from "./delegate-args.js";
import { renderWorkerBrief } from "./worker-prompt.js";
import { observeShellFixture } from "./shell-arguments-self-test.js";
import { delegateReport } from "./delegate-report.js";
import type { WorkerTaskResult } from "./worker-result.js";

export function testReview(root:string) {
  const task = { id:"C4", title:"Review", instructions:"E3 reply only ESITO=RISERVA", files:["report.md"] };
  const brief = renderWorkerBrief(task, { workingDir:root, contract:{
    checks:[{task:"C4",kind:"command",cmd:"python.exe",args:["-I","-S","-B","Visto.py"]}],
  }});
  const producer = renderWorkerBrief(task, {workingDir:root, contract:{
    provides:[{kind:"file",task:"C4",name:"report.md"}],
  }});
  const rows:WorkerTaskResult[] = Array.from({length:16},(_,i)=>({
    id:"test"+(i+1), title:"demo", reply:"", status:i===15?"failed":"ok",
    stepCount:3, durationMs:10, tools:{calls:2,writes:1,errors:0,byTool:{}},
  }));
  const r = delegateReport(rows, {
    runId:"fr-offline", outcome:"partial", requested:4,limit:4,peak:4,cloud:3,local:1,
    wallMs:100,queueMs:30,slowestMs:25,buildChanges:0,reviewChanges:0,
    contract:{findings:[],checks:rows.map(t=>({task:t.id,ok:true,detail:""}))},
  }, t=>t.status==="ok"?"PASS":"FAIL", ()=>"n.d.", 4000);
  const event = {shell:false,cwd:root,cmd:"python.exe",exitCode:0,timedOut:false};
  const missing = observeShellFixture(root,event).shell;
  const filtered = observeShellFixture(root,{...event,args:["internal-phrase"]});
  const cases = {
    checkOnly:brief.includes(task.instructions) && !brief.includes("PROVIDED:"),
    producer:producer.includes("PROVIDED:"),
    allTasks:rows.every(t=>r.text.split(/[, \n]/).includes(t.id)) &&
      r.text.includes("test16 FAIL") && r.event.includes("review=test16") &&
      r.text.includes("runId=fr-offline") && r.text.includes("checks=16/16"),
    malformed:!parseDelegateArgs({tasks:[{...task,instructions:"gi\u0000e0"}]}).ok &&
      parseDelegateArgs({tasks:[{...task,instructions:"già"}]}).ok,
    omissions:missing?.omissions?.args==="MISSING" && filtered.shell?.omissions?.args==="FILTERED" &&
      filtered.shell?.args===null && !filtered.text.includes("internal-phrase"),
  };
  return {...cases, passed:Object.values(cases).every(Boolean)};
}
