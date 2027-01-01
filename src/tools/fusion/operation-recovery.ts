import { createHash, randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { judgeFile } from "./advisor-verification.js";

import type { Spec } from "./operation-spec.js";
export { required, protectedTask, operationSpec, type Spec } from "./operation-spec.js";
export const digest=(data:Buffer)=>createHash("sha256").update(data).digest("hex");
async function capture(root:string,spec:Spec) {
  const hashes:Record<string,string> = Object.create(null);
  const bytes=new Map<string,Buffer>();
  let folder=resolve(root);
  for(const p of spec.dir.split("/")) {
    folder=resolve(folder,p);
    try {
      const st=await lstat(folder);
      if(!st.isDirectory() || st.isSymbolicLink()) throw Error("redirected folder");
    } catch(e) { if((e as NodeJS.ErrnoException).code==="ENOENT") break; throw e; }
  }
  for(const n of spec.names) {
    try {
      const b=await judgeFile(root,spec.dir+"/"+n);
      if(!b || b.length>4194304) throw Error("unsafe evidence");
      bytes.set(n,b);
      hashes[n]=digest(b);
    } catch(e) {
      if((e as NodeJS.ErrnoException).code!=="ENOENT") throw e;
    }
  }
  return {hashes,bytes};
}
export async function fresh(root:string,spec:Spec) {
  try {return (await capture(root,spec)).bytes.size===0;} catch {return false;}
}

// No agent context, filesystem, commands or tools are passed into the recovery leg.
export function readPort(bytes:ReadonlyMap<string,Buffer>) {
  return (method:string,name:string,_payload?:string)=>{
    if(method!=="read" || !bytes.has(name)) throw Error("RECOVERY_READ_ONLY");
    return bytes.get(name)!.toString("utf8").replace(/^\uFEFF/,"").trim();
  };
}
export type Recovery = {
  id:string; operationId:string; path:string; readOnly:true; firstStatus:"timeout";
  retry:1; recovered:boolean; technicalResult:"PASS"|"FAIL"|null; exitCode:number|null;
  decision:"RECOVERED"|"INSUFFICIENT_EVIDENCE"|"VERIFICATION_FAILED"; reason:string;
  before:Record<string,string>; after:Record<string,string>; started:number; ended:number;
  canary?:"denied";
};
export async function recoverOperation(root:string,spec:Spec,signal:AbortSignal,
  control?:{unsettled?:boolean;probe?:string; onSnapshot?:()=>void}):Promise<Recovery> {
  const row:Recovery={id:randomUUID(),operationId:spec.id,path:spec.dir,readOnly:true,firstStatus:"timeout",
    retry:1,recovered:false,technicalResult:null,exitCode:null,decision:"INSUFFICIENT_EVIDENCE",reason:"incomplete evidence",
    before:{},after:{},started:Date.now(),ended:0};
  try {
    signal.throwIfAborted();
    const snapshot=await capture(root,spec);
    row.before=snapshot.hashes;
    control?.onSnapshot?.();
    const dispatch=readPort(snapshot.bytes);
    const missing=spec.names.filter(n=>!snapshot.bytes.has(n));
    if(control?.probe && snapshot.bytes.has(control.probe)) {
      try { dispatch("write",control.probe,"changed"); }
      catch(e) { if((e as Error).message==="RECOVERY_READ_ONLY") row.canary="denied"; }
    }
    const fail=(why:string)=>{row.decision="VERIFICATION_FAILED";row.reason=why;};
    if(control?.unsettled) row.reason="tool completion unconfirmed, review process state";
    else if(missing.length) row.reason="missing: "+missing.join(", ");
    else {
      try {
        const lock=JSON.parse(dispatch("read","operation.lock"));
        const log=dispatch("read","operation.log").split(/\r?\n/).map(line=>JSON.parse(line));
        const result=JSON.parse(dispatch("read","result.json"));
        const raw=dispatch("read","exit_code.txt");
        const code=Number(raw);
        if(lock?.operationId!==spec.id || result?.operationId!==spec.id || log.some(e=>e?.operationId!==spec.id))
          fail("operationId mismatch in lock, result or log");
        else if(!/^(0|[1-9]\d{0,8})$/.test(raw) || result.status!==(code===0?"PASS":"FAIL") ||
          log.at(-1)?.status!==result.status || (result.exitCode!==undefined && result.exitCode!==code))
          fail("expected consistent final log status, result.status and exit_code.txt");
        else {
          row.technicalResult=result.status;
          row.exitCode=code;
          row.decision="RECOVERED";
          row.reason="consistent artifacts, no operation replay";
        }
      } catch {row.reason="malformed lock, JSONL log or result.json";}
    }
    signal.throwIfAborted();
    row.after=(await capture(root,spec)).hashes;
    if(JSON.stringify(row.before)!==JSON.stringify(row.after)) fail("evidence changed during recovery");
    row.recovered=row.decision==="RECOVERED";
  } catch {
    row.decision="INSUFFICIENT_EVIDENCE";
    row.reason=signal.aborted?"cancelled":"unsafe, oversize or unreadable evidence";
  }
  if(!row.recovered){row.exitCode=null;row.technicalResult=null;}
  row.ended=Date.now();
  return row;
}
