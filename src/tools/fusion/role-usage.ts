import { randomUUID } from "node:crypto";
import type { CompletionResult, CompletionUsage } from "../../llm/provider/completion-types.js";
import { estimateUsageCostUsd } from "../../llm/provider/usage-cost.js";
import type { WorkerPricing } from "./worker-result.js";
import type { EscalationComplete } from "./escalation.js";

export type FusionUsageRole="Worker"|"Advisor"|"Judge"|"Review";
type Entry = {
  id:string; task:string; role:FusionUsageRole; phase:string;
  provider:string; model:string; elapsedMs:number|null;
  input:number|null; output:number|null; cache:number|null; estimatedUsd:number|null;
  outcome:string; format?:string;
};
function totals(rows:Entry[]) {
  const sum=(field:"input"|"output"|"cache"|"estimatedUsd"|"elapsedMs")=>
    rows.some(r=>r[field]===null)?null:rows.reduce((n,r)=>n+(r[field]??0),0);
  return {calls:rows.length,input:sum("input"),output:sum("output"),cache:sum("cache"),
    elapsedMs:sum("elapsedMs"),estimatedUsd:sum("estimatedUsd"),
    knownUsd:rows.reduce((n,r)=>n+(r.estimatedUsd??0),0),
    knownInput:rows.reduce((n,r)=>n+(r.input??0),0),knownOutput:rows.reduce((n,r)=>n+(r.output??0),0),
    missingUsage:rows.filter(r=>r.input===null||r.output===null).length,unpriced:rows.filter(r=>r.estimatedUsd===null).length};
}

// One ledger per fan-out, independent of the legacy budget accumulators.
// Cache is a subset of input. Missing counters never turn into zero charges.
export class RoleUsage {
  private readonly rows:Entry[]=[];
  private readonly seen=new WeakSet<object>();
  constructor(private readonly sessionId:string) {}
  private record(meta:Omit<Entry,"id"|"input"|"output"|"cache"|"estimatedUsd">,
                 usage:CompletionUsage|undefined,pricing:WorkerPricing|undefined) {
    this.rows.push({...meta,id:randomUUID(),input:usage?.promptTokens??null,output:usage?.completionTokens??null,
      cache:usage?.cachedTokens??null,estimatedUsd:usage && pricing ? estimateUsageCostUsd(usage,pricing) : null});
  }
  observe(event:object, completion:CompletionResult, task:string, role:FusionUsageRole, phase:string,
          provider:string,model:string,pricing:WorkerPricing|undefined) {
    if(this.seen.has(event))return;
    this.seen.add(event);
    const t=completion.timing;
    const time=t?.promptMs+t?.predictedMs;
    this.record({task,role,phase,provider,model:completion.modelId??model,
      elapsedMs:Number.isFinite(time)?time:null,outcome:completion.truncated?"truncated":"completed"},completion.usage,pricing);
  }
  side(complete:EscalationComplete,price?: (provider:string,model:string)=>WorkerPricing|undefined): EscalationComplete {
    return async call=>{
      const start=Date.now();
      let result:Awaited<ReturnType<EscalationComplete>>|undefined;
      try { result=await complete(call); return result; }
      finally {
        const model=result?.modelId??call.model??call.providerId;
        let pricing:WorkerPricing|undefined;
        try {pricing=price?.(call.providerId,model);} catch { /* Leave unpriced. */ }
        this.record({task:call.taskId??"unknown",role:call.judgeFormat?"Judge":"Advisor",
          phase:call.phase??"advice",provider:call.providerId,model,elapsedMs:Date.now()-start,
          outcome:result ? result.invalid??"completed" : call.signal.aborted?"cancelled":"failed",
          ...(result?.format?{format:result.format}:{})},result?.usage,pricing);
      }
    };
  }
  get hasCalls() { return this.rows.length>0; }
  report() {
    const roles = (["Worker","Advisor","Judge","Review"] as const).map(role=>({
      role,...totals(this.rows.filter(row=>row.role===role))
    }));
    return {sessionId:this.sessionId,roles,total:totals(this.rows),calls:[...this.rows]};
  }
}
