import {maskSecrets} from "../../error-reporting/secret-detector.js";
import type {ListingProof} from "./procedure-proof.js";

// Metadata only. No path is opened, pinned, added to scope or treated as an output.
export function validPrerequisites(raw:unknown, files:readonly string[], root?:string):raw is string[] {
  if(!Array.isArray(raw) || !raw.length || raw.length>12)return false;
  const seen=new Set<string>();
  for(const path of raw){
    if(typeof path!=="string" || path.length>180 || (root && !path.startsWith(root+"/")) ||
       path.split("/").some(part=>!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}$/.test(part) || part.endsWith(".") ||
         /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part) ||
         /token|secret|passwd|password|credential|private|api[_-]?key|^(?:auth|config|settings|node_modules|id_rsa)(?:[._-]|$)|\.(pem|key|pfx)$/i.test(part) ||
         maskSecrets(part)!==part) || maskSecrets(path)!==path)return false;
    const key=path.toLowerCase();
    if(seen.has(key) || files.some(f=>{
      const output=f.replace(/\\/g,"/").toLowerCase();
      return output===key || output.startsWith(key+"/") || key.startsWith(output+"/");
    }))return false;
    seen.add(key);
  }
  return true;
}

type Row={id:string;sessionId:string;phase:string;tool:string;status:string;path:string;listingProof?:ListingProof};
export type ListingCheck={
  decision:"PASS"|"FAIL"|"INSUFFICIENT_EVIDENCE";
  code:"MATCH"|"ABSENT"|"INCOMPLETE";
  actionIds:string[];
};

// Only the initial worker's opening listings count. Later probes cannot backfill a precondition.
export function checkListings(paths:readonly string[], execution:{
  actions?:readonly Row[];omitted:boolean;sessionsOmitted?:boolean
}):ListingCheck{
  const actionIds:string[]=[];
  const unknown:ListingCheck={decision:"INSUFFICIENT_EVIDENCE",code:"INCOMPLETE",actionIds};
  if(execution.omitted || execution.sessionsOmitted || !execution.actions?.length || !paths.length)return unknown;
  const sid=execution.actions[0]!.sessionId;
  if(!sid || sid==="unavailable")return unknown;
  const seen=new Set<string>();
  for(const a of execution.actions){
    if(a.tool!=="os.fs.list" || a.phase!=="initial" || a.sessionId!==sid)break;
    if(a.status!=="ok" || !a.listingProof?.complete)continue;
    for(const entry of a.listingProof.prerequisites??[]){
      const path=(a.path==="."?"":a.path+"/")+entry.name;
      if(!paths.includes(path))continue;
      if(!actionIds.includes(a.id))actionIds.push(a.id);
      if(entry.state==="ABSENT")return {decision:"FAIL",code:"ABSENT",actionIds};
      if(entry.state==="PRESENT" && (entry.kind==="file" || entry.kind==="dir"))seen.add(path);
    }
  }
  return paths.every(path=>seen.has(path))?{decision:"PASS",code:"MATCH",actionIds}:unknown;
}
