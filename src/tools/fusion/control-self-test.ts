import { acceptsStandby, quotaReason, ReviewPool, tryStandby } from "./standby.js";
import type { WorkerTaskResult } from "./worker-result.js";

/** Only synthetic calls. Never use a subscription, a server, or a worker tool. */
export async function testControl() {
  const task = {id:"T13", title:"T13", role:"build" as const, instructions:"offline"};
  const leg = (providerId:string) => ({providerId,model:"fixture",isWorkerLeg:providerId==="qwen"});
  const row = (provider:string, fail=true):WorkerTaskResult => ({
    ...task, status:fail?"failed":"ok", stepCount:fail?0:1, reply:fail?"":"ok", durationMs:1,
    tools:{calls:0,errors:0,writes:0,byTool:{}},
    ...(fail ? {quotaBeforeWork:quotaReason("HTTP 429")} : {}),
    attempts:[{id:provider,kind:"worker",provider,model:"fixture",status:fail?"failed":"ok",steps:0,durationMs:1}],
  });
  const path=["claude"];
  const options = {
    task, primary:leg("claude"), initial:row("claude"),
    alternatives:[leg("chatgpt"),leg("qwen")], depleted:new Map(), timeout:60000,
    stop:()=>false, notify:()=>{},
    run:async (target:ReturnType<typeof leg>)=>{
      path.push(target.providerId);
      return row(target.providerId,target.providerId!=="qwen");
    },
  };
  const last=await tryStandby(options);
  const started=row("claude");started.tools.calls=1;
  await tryStandby({...options,initial:started});
  const judge=new ReviewPool(2,"review:selfJudge");
  const advisor=new ReviewPool(1,"review:selfAdvisor");
  await Promise.all([judge,advisor].flatMap(pool=>[1,2,3,4].map(()=>
    pool.use(new AbortController().signal,()=>new Promise<void>(r=>setTimeout(r,3))))));
  const guard = !acceptsStandby(task,true) && !acceptsStandby({...task,model:"claude"},false)
    && !quotaReason("HTTP 401") && !quotaReason("timeout") && !quotaReason("daily cloud limit reached");
  return {path,guard,judges:judge.peak,advisors:advisor.peak,
    passed:guard && last.status==="ok" && last.attempts?.length===3 &&
      path.join(",")==="claude,chatgpt,qwen" && judge.peak===2 && advisor.peak===1};
}
