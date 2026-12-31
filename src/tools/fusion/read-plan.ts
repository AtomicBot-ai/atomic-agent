import { isAbsolute, relative } from "node:path";
import { validRequiredReads, type RequiredRead } from "./required-reads.js";
import type { DelegateTask } from "./delegate-args.js";

type Plan = { ok: true; repairs: string[] } | { ok: false; error: string };
const key = (s:string) => process.platform === "win32" ? s.toLowerCase() : s;
const numbers: Record<string,number> = {one:1, two:2, three:3, four:4, five:5, ten:10,
  una:1, due:2, tre:3, quattro:4, cinque:5, dieci:10};
const numberOf = (s:string) => numbers[s.toLowerCase()] ?? Number(s);

// Only extract explicit instructions. Never resolve a path, add a read root or
// turn a reference in the output clause into a permission.
export function readObligations(source:string, workspace?:string, assignments?:Map<string,Set<string>>): RequiredRead[] | undefined {
  const out:RequiredRead[]=[];
  const commands = /(?<!\.)\b(read|leggi|legge|lettura di|leggere|consultare|consulta|consult|esamina|examine)\b/gi;
  for (const match of source.matchAll(commands)) {
    const prefix=source.slice(Math.max(0,match.index-65),match.index);
    if (/\b(?:not|never|don't|non|senza|without|no need to|already|già|nessuna(?:\s+scrittura\s+(?:o|né))?|no writing or|non scrivere (?:o|né)|senza scrivere (?:o|né)|do not write or)\s*$/i.test(prefix)) continue;
    const owner=/\b(explore|build|plan|review|utility)(?:\s+assegna\s+la)?\s*$/i.exec(prefix)?.[1]?.toLowerCase();
    const tail=source.slice(match.index+match[0].length).replace(/\bos\.fs\.read\b/gi," ").replace(/\bPASS\s+(?:o|or)\s+FAIL\b/gi," ");
    // A closed ban on other files is not a choice between inputs. Keep any
    // unrecognised continuation so real alternatives still fail closed.
    const clause=tail.split(/(?:[;\n!?]|\.(?=\s|$)|\b(?:then|poi|write|scrivi|create|crea|produce|genera|save|salva|without|senza|read|leggi|legge|lettura di|decide|restituisci|riporta)\b)/i,1)[0]!
      .replace(/,\s*nessuna scrittura,\s*shell o accesso ad altri file\s*$/i,"");
    if (/\b(?:or|oppure|o|except|tranne|instead|anziché)\b/i.test(clause)) return;
    if (/["`][^"`]*\s+[^"`]*["`]/.test(clause.replace(/(["`])[^"`\s]+\1/g,""))) return;
    let offset=0;
    for (const file of clause.matchAll(/(?:^|[\s,("'`])([^\s,;"'`()]+\.[a-z0-9_-]+)(?=$|[\s,)"'`:])/gi)) {
      const part=clause.slice(offset,file.index);
      let path=file[1]!;
      if (/^[+-]?\d+\.\d+$/.test(path)) continue;
      if (workspace && isAbsolute(path)) {
        if (path.split(/[\\/]/).some(s=>s===".." || s===".")) return;
        path=relative(workspace,path).replaceAll("\\","/");
        if(!path || path.startsWith("../") || isAbsolute(path)) return;
      }
      if(owner && assignments) {
        const roles=assignments.get(key(path))??new Set<string>();
        roles.add(owner);
        assignments.set(key(path),roles);
      }
      const range=/\b(?:lines?|righe)\s+(\d+)\s*(?:through|to|a|[-–])\s*(\d+)/i.exec(part);
      const first=/\b(?:first|prime)\s+(\w+)\s+(?:lines?|righe)\b/i.exec(part);
      if (range) out.push({path,startLine:+range[1]!,endLine:+range[2]!});
      else if(first) out.push({path,startLine:1,endLine:numberOf(first[1]!)});
      else if (/\b(?:lines?|righe|riga|last|ultime|pages?|pagine|bytes?)\b/i.test(part)) return;
      else out.push({path});
      offset=file.index+file[0].length;
    }
    const rest=clause.slice(offset);
    if (/\b(?:lines?|righe|riga|pages?|pagine|bytes?)\b/i.test(rest) ||
        (!offset && /\b(?:allegat\w*|attachments?|document\w*|specification|specifica|file|both|entrambi)\b/i.test(clause))) return;
  }
  return out;
}

// Resolve obligations against the original request independently of the model's
// proposed list. Do not silently assign a shared input to an arbitrary task.
export function verifyReadPlan(tasks:DelegateTask[], request?:string, inferBrief=true, workspace?:string):Plan {
  const failure:Plan={ok:false,error:"Unresolved required read. Specify an unambiguous workspace file, range and owning task."};
  const assignments=new Map<string,Set<string>>();
  const source=readObligations(request ?? "",workspace,assignments);
  if (!source) return failure;
  const planned = tasks.map(t => inferBrief ? readObligations(t.instructions,workspace) : []);
  if (planned.some(p=>!p)) return failure;
  // A negative user instruction cannot be overruled by a proposed read.
  if(request && /\b(?:do not read|without reading|no reading|non leggere|senza leggere|nessuna(?: scrittura (?:o|né))? lettura)\b/i.test(request)
     && tasks.some((task,i)=>task.requiredReads?.length || planned[i]?.length)) return failure;
  const authoritative=tasks.map(()=>new Map<string,RequiredRead>());
  for(const item of source) {
    let owners=tasks.map((t,i)=>({t,i})).filter(({t,i})=>tasks.length===1 ||
      planned[i]!.some(r=>key(r.path)===key(item.path)) ||
      t.requiredReads?.some(r=>key(r.path)===key(item.path)));
    const roles=assignments.get(key(item.path));
    if(roles){
      const assigned=tasks.map((t,i)=>({t,i})).filter(({t})=>roles.has(t.role??t.profile??""));
      if(assigned.length!==roles.size || new Set(assigned.map(({t})=>t.role??t.profile)).size!==roles.size ||
         owners.some(({i})=>!assigned.some(a=>a.i===i)))return failure;
      owners=assigned;
    }
    if (!owners.length) return failure;
    for(const {i} of owners) {
      const old=authoritative[i]!.get(key(item.path));
      if(old && JSON.stringify(old)!==JSON.stringify(item)) return failure;
      authoritative[i]!.set(key(item.path),item);
    }
  }
  const repairs:string[]=[];
  const finalized:RequiredRead[][]=[];
  for(const [i,t] of tasks.entries()){
    const needs=new Map<string,RequiredRead>();
    for(const item of [...t.requiredReads??[], ...planned[i]!, ...authoritative[i]!.values()])
      needs.set(key(item.path),item);
    const list=[...needs.values()];
    if(list.length && !validRequiredReads(list,t.files??[],t.outputRoot)) return failure;
    finalized.push(list);
    if(JSON.stringify(t.requiredReads??[])!==JSON.stringify(list)) repairs.push(t.id);
  }
  for(const [i,t] of tasks.entries()) if(finalized[i]!.length) t.requiredReads=finalized[i]!;
  return {ok:true,repairs};
}
