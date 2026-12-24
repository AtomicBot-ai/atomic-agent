import {createHash} from "node:crypto";
import {operationSpec} from "./operation-spec.js";

export type OperationAudit = {
  format:"VALID"|"INVALID"|"INCOMPLETE";
  technical:"PASS"|"FAIL"|null;
  exitCode:number|null;
  records:number;
  reason?:string;
};
type Item = {name:string;hash?:string;state:string};
const hash=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
function parseObject(s:string):Record<string,unknown> {
  const x:unknown=JSON.parse(s);
  if(!x || Array.isArray(x) || typeof x!=="object")throw Error("object expected");
  return x as Record<string,unknown>;
}
export function textRecord(bytes:Buffer):string {
  const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
  if(!text.trim() || text.includes("\0"))throw Error("invalid text");
  return text;
}

// No interpreter, worker, model or project module. A receipt can document a
// failed operation just as accurately as a successful one.
export async function inspectOperation(task:{files?:readonly string[]},files:Item[],
    read:(name:string)=>Promise<Buffer|undefined>,signal:AbortSignal):Promise<OperationAudit> {
  let records=0;
  const miss=(reason:string,format:"INVALID"|"INCOMPLETE"="INVALID"):OperationAudit=>
    ({format,reason,records,technical:null,exitCode:null});
  let spec;
  try { spec=operationSpec(task); } catch {return miss("invalid operation scope");}
  const reports=spec.names.filter(n=>n.endsWith(".md"));
  const supported=reports.length<=1 && spec.names.length===4+reports.length;
  const blobs=new Map<string,Buffer>();
  let total=0;
  for(const name of spec.names){
    const path=spec.dir+"/"+name;
    const entry=files.find(f=>f.name===path);
    if(signal.aborted || !entry?.hash)return miss("operation file unavailable","INCOMPLETE");
    const bytes=await read(path).catch(()=>undefined);
    if(!bytes || (total+=bytes.length)>16*1024*1024)return miss("operation unreadable or oversized","INCOMPLETE");
    if(hash(bytes)!==entry.hash)return miss("operation changed at audit");
    blobs.set(name,bytes);
  }
  const readText=(name:string)=>textRecord(blobs.get(name)!);
  try {
    const lock=parseObject(readText("operation.lock"));
    const result=parseObject(readText("result.json"));
    const raw=readText("exit_code.txt").trim();
    if(!/^(?:0|[1-9]\d{0,8})$/.test(raw))return miss("invalid exit marker");
    const code=Number(raw);
    const status=code===0?"PASS":"FAIL";
    if(lock.operationId!==spec.id || result.operationId!==spec.id)return miss("operation id mismatch");
    if(lock.nonce!==result.nonce || (lock.nonce!==undefined &&
       (typeof lock.nonce!=="string" || !lock.nonce.trim())))return miss("nonce mismatch");
    if(result.status!==status || (result.exitCode!==undefined && result.exitCode!==code))
      return miss("inconsistent result");
    const lines=readText("operation.log").trim().split(/\r?\n/);
    if(lines.length>50000)return miss("log record limit","INCOMPLETE");
    let last:Record<string,unknown>={};
    for(const line of lines){
      last=parseObject(line);
      if(last.operationId!==spec.id || last.nonce!==lock.nonce)return miss("log identity mismatch");
      if((records>0 && last.event==="start") || (last.event==="finish" && records!==lines.length-1))
        return miss("repeated operation");
      records++;
    }
    if(last.status!==status || (last.exitCode!==undefined && last.exitCode!==code) ||
       (last.event!==undefined && last.event!=="finish"))return miss("inconsistent final event");
    for(const [name,key] of [["operation.lock","lockSha256"],["operation.log","logSha256"],[reports[0],"reportSha256"]] as const){
      if(result[key]!==undefined && (!name || result[key]!==hash(blobs.get(name)!)))return miss("inconsistent "+key);
    }
    // Only the hash-bound protocol can substitute for the incompatible
    // contract.checks path. Legacy timeout recovery remains independent.
    if(!supported || files.length!==spec.names.length || files.some(f=>f.state!=="new") ||
       lock.nonce===undefined || !result.lockSha256 || !result.logSha256 || (reports.length && !result.reportSha256) ||
       result.exitCode!==code || last.exitCode!==code || last.event!=="finish" || records<2 ||
       parseObject(lines[0]!).event!=="start")return miss("unbound or incomplete operation","INCOMPLETE");
    for(const [name,bytes] of blobs){
      if(signal.aborted)return miss("cancelled","INCOMPLETE");
      const current=await read(spec.dir+"/"+name).catch(()=>undefined);
      if(!current || !bytes.equals(current))return miss("operation changed at audit");
    }
    return {format:"VALID",technical:status,exitCode:code,records};
  } catch {return miss("invalid operation JSON, JSONL or UTF-8");}
}
