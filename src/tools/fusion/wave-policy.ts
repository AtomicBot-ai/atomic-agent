import type { DelegateTask } from "./delegate-args.js";
import type { DelegateContract } from "./contract.js";
import type { WorkerTaskResult } from "./worker-result.js";
import { estimatedOutputTokens } from "./worker-fit.js";
import { validPrerequisites } from "./listing-prerequisites.js";

export function receiptOnly(t: Pick<DelegateTask,"instructions">): boolean {
  return t.instructions.includes("[ATOMIC_SHELL_RECEIPT_V1]") &&
    t.instructions.includes("[ATOMIC_RECEIPT_ONLY]");
}

const parent = (p:string) => p.slice(0, p.lastIndexOf("/"));
const leaf = (p:string) => p.slice(p.lastIndexOf("/")+1);

// For one-directory-per-task protocols the listing proves directory presence.
// Files and contents are still checked separately. Do not infer access rights.
export function deriveListings(tasks: DelegateTask[], contract?: DelegateContract): void {
  if (!contract?.requires?.length) return;
  const byId = new Map(tasks.map(t => [t.id,t]));
  for (const t of tasks) {
    if (!receiptOnly(t) || !t.files?.length) continue;
    const here = parent(t.files[0]!);
    if (!here.includes("/") || leaf(here)!==t.id || !t.files.every(f=>parent(f)===here)) continue;
    const required = new Set<string>();
    for (const r of contract.requires) {
      if (r.task!==t.id) continue;
      for (const p of contract.provides ?? []) {
        if (p.kind!=="file" || p.name!==r.name || p.task===t.id) continue;
        const path = parent(p.name);
        if (path===parent(here)+"/"+p.task && byId.get(p.task)?.files?.includes(p.name)) {
          required.add(path);
        }
      }
    }
    if (!required.size) continue;
    const declared=t.listingPrerequisites ?? [];
    for (const p of declared) {
      const key = (v:string) => v.replace(/_v[0-9]+_[0-9]+$/i,"").toLowerCase();
      if (!required.has(p) && [...required].some(v=>key(p)===key(v))) {
        throw new Error(t.id+": listing conflicts with contract producer. Supply only static entries.");
      }
    }
    const paths=[...new Set([...declared,...required])];
    if (!validPrerequisites(paths,t.files,t.outputRoot)) {
      throw new Error(t.id+": unsafe or excessive derived listing prerequisites");
    }
    t.listingPrerequisites=paths;
  }
}

// Estimates are per delegation and include tool time but exclude queue delay.
// No pin, wave membership, dependency, cloud entitlement or permit is changed.
export function scheduleWave(tasks: readonly DelegateTask[], route:(id:string)=>string,
    past: ReadonlyMap<string,WorkerTaskResult>, local:(id:string)=>boolean, tps:number|null) {
  const samples=new Map<string,number[]>();
  for (const r of past.values()) {
    const ms=r.durationMs-(r.queueWaitMs??0);
    if (r.status!=="ok" || !(ms>0)) continue;
    const k=route(r.id);
    const list=samples.get(k)??[];
    list.push(ms);
    samples.set(k,list);
  }
  const timed=tasks.map(t=>{
    const history=(samples.get(route(t.id))??[]).sort((a,b)=>a-b);
    const typical=history[Math.floor(history.length/2)]??0;
    const tokens=estimatedOutputTokens(t)??0;
    const estimate=local(t.id) && tps && Number.isFinite(tps) && tps>0 ? Math.ceil(tokens*1000/tps) : 0;
    return {id:t.id,typicalMs:typical,localEstimateMs:estimate,tokens};
  });
  // Long jobs first. Equal scores retain the caller's order.
  timed.sort((a,b)=> Math.max(b.typicalMs,b.localEstimateMs)-Math.max(a.typicalMs,a.localEstimateMs) || b.tokens-a.tokens);
  return timed;
}

export function verdicts(rows: readonly WorkerTaskResult[]) {
  return rows.map(row=>({
    id:row.id,status:row.status,technical:row.judge?.technical??"NOT_ASSESSED",
    procedure:row.judge?.criteria?.procedure??"NOT_ASSESSED",
    judge:row.judge?.decision??"NOT_ASSESSED",disk:row.advisorReport?.verdict??"NOT_ASSESSED",
    files:row.advisorReport?.fileVerdict??"NOT_ASSESSED"
  }));
}
