import {terminalFacts} from "./procedure-proof.js";
import { maskSecrets } from "../../error-reporting/secret-detector.js";

export const RESUME_SIGNAL = "You are the original worker again. Verify the intervention and complete only remaining work.";
export const OUTPUT_SIGNAL = "Required output files: ";
export type Phase = "initial"|"resume"|"operate"|"takeover";
export type LegInfo = {
  sessionId:string; phase:Phase;
  provider?:string; model?:string; signal?: "output-list"|"worker-return"|"none";
  instructions?:string;
};
type Session = {
  sessionId:string; phase:Phase; provider:string|null; model:string|null;
  signal:NonNullable<LegInfo["signal"]>; signalText:string|null;
  completions:number; missingModelIds:number; observedModels:string[]; modelsOmitted:boolean;
};

function identifier(value:unknown):string|null {
  return typeof value==="string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(value) &&
    !value.includes("://") && maskSecrets(value)===value ? value : null;
}

// Signal attribution comes from the actual message passed to runTurn, never from a model claim.
export function startSignal(phase:Phase, message:string, files?:readonly string[]):LegInfo["signal"] {
  if(phase==="resume" && message.endsWith("\n"+RESUME_SIGNAL))return "worker-return";
  if(phase==="initial" && files?.length && message.endsWith("\n"+OUTPUT_SIGNAL+JSON.stringify(files)))return "output-list";
  return "none";
}

export class SessionEvidence {
  private sessions=new Map<string,Session>();
  private omitted=false;
  reset(){this.sessions.clear();this.omitted=false;}
  observe(info:LegInfo,completion?:{modelId?:unknown}){
    if(info.sessionId==="unavailable" || !info.provider && !info.model && !info.signal)return;
    const key=info.phase+"/"+info.sessionId;
    let s=this.sessions.get(key);
    if(!s){
      if(this.sessions.size>=16){this.omitted=true;return;}
      const signal=info.signal??"none";
      s={sessionId:info.sessionId,phase:info.phase,provider:identifier(info.provider),model:identifier(info.model),
        signal,signalText:signal==="worker-return"?RESUME_SIGNAL:signal==="output-list"?OUTPUT_SIGNAL.trim():null,
        completions:0,missingModelIds:0,observedModels:[],modelsOmitted:false};
      this.sessions.set(key,s);
    }
    if(!completion)return;
    s.completions++;
    const observed=identifier(completion.modelId);
    if(!observed)s.missingModelIds++;
    else if(!s.observedModels.includes(observed)){
      if(s.observedModels.length<4)s.observedModels.push(observed);
      else s.modelsOmitted=true;
    }
  }
  snapshot(){
    return {sessions:[...this.sessions.values()].map(s=>({...s,observedModels:s.observedModels.slice()})),
      sessionsOmitted:this.omitted};
  }
}

// Only exact, short status literals already in the task are eligible for additional storage.
// Never retain arbitrary intermediate prose, raw completion payloads, or a truncated prefix.
export function committedReply(text:string, instructions:string){
  const recognized=/^[A-Z][A-Z0-9]{0,19}(?:_[A-Z0-9]{1,12}){0,2}_(?:PARTIAL|COMPLETE|DONE|READY|CREATED|HAND_BACK|STOP|OK|PASS|FAIL)$/.test(text)
    && text.length<=48 && maskSecrets(text)===text && !/(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY)/.test(text)
    && new RegExp("(?:^|[^A-Za-z0-9_])"+text+"(?![A-Za-z0-9_])").test(instructions);
  return {...terminalFacts(text),length:text.length,exact:recognized?text:null,withheld:!recognized};
}

// Reuse the already sanitised relative path. An unsafe or unknown argument withholds the
// whole set rather than making a ranged/extended read appear to be a path-only read.
export function readArguments(arg:Record<string,unknown>,path:string){
  if(path==="-" || path==="[outside]" || path!==arg.path ||
    !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(path) ||
    path.split("/").some(part=>part==="."||part===".."))return null;
  const args:Record<string,number|string|boolean>={path};
  for(const [key,value] of Object.entries(arg)){
    if(key==="path")continue;
    if(key==="lineNumbers" && typeof value==="boolean")args[key]=value;
    else if(["offset","limit","maxBytes"].includes(key) && typeof value==="number" && Number.isSafeInteger(value))args[key]=value;
    else return null;
  }
  return args;
}
