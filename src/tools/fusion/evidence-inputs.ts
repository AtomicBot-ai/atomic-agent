import {createHash} from "node:crypto";
import {judgeFile} from "./advisor-verification.js";

export type InputProof = {path:string; digest:string; bytes:number; unittest?:ReturnType<typeof unittestCounts>};

/** Strict verbose unittest (one run, no errors or expected failures).
 * A failure record can describe a subtest, not another test method. */
export function unittestCounts(raw:string) {
  const text=raw.replace(/\r\n/g,"\n");
  const counts=[...text.matchAll(/^Ran (\d+) tests? in [0-9.]+s\s*$/gm)];
  if(counts.length!==1)return;
  const total=Number(counts[0]![1]);
  const end=text.slice(counts[0]!.index!+counts[0]![0].length).trim();
  const result=/^(OK|FAILED)(?: \((?:failures=(\d+)(?:, )?)?(?:skipped=(\d+))?\))?$/.exec(end);
  if(!result || !total || /^ERROR: /m.test(text))return;
  const entries=Number(result[2]??0), skipped=Number(result[3]??0);
  if((result[1]==="FAILED")!==(entries>0))return;
  const ok=new Set<string>(), skip=new Set<string>(), failed=new Map<string,number>();
  const announced=new Set<string>();
  for(const line of text.slice(0,counts[0]!.index).split("\n")){
    const header=/^FAIL: (\w+) \(([\w.]+)\)(?: .*)?$/.exec(line);
    if(header) {
      const k=header[1]+":"+header[2];
      failed.set(k,(failed.get(k)??0)+1);
    }
    const row=/^(\w+) \(([\w.]+)\).*? \.\.\.\s*(.*)$/.exec(line);
    if(!row) continue;
    const id=row[1]+":"+row[2], outcome=row[3]!;
    if(announced.has(id))return;
    announced.add(id);
    if(outcome==="ok")ok.add(id);
    else if(outcome.startsWith("skipped "))skip.add(id);
    else if(outcome && outcome!=="FAIL")return;
  }
  if(announced.size!==total || skip.size!==skipped ||
    ok.size+skip.size+failed.size!==total ||
    [...failed.keys()].some(k=>!announced.has(k)||ok.has(k)||skip.has(k)) ||
    [...failed.values()].reduce((s,n)=>s+n,0)!==entries) return;
  return {methods:total,passed:ok.size,skipped,failedMethods:failed.size,failureRecords:entries,
    recordsPerMethod:[...failed.values()].sort((a,b)=>a-b).slice(0,32)};
}

export async function pinInputs(dir:string,paths:readonly string[]):Promise<InputProof[]> {
  const proofs:InputProof[]=[];
  let total=0;
  for(const path of paths){
    const bytes=await judgeFile(dir,path);
    if(!bytes?.length || bytes.includes(0) || (total+=bytes.length)>8*1024*1024)
      throw Error("unavailable evidence");
    const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    if(!text.trim())throw Error("empty evidence");
    const unittest=/\.log$/i.test(path)?unittestCounts(text):undefined;
    proofs.push({path,bytes:bytes.length,digest:createHash("sha256").update(bytes).digest("hex"),
      ...(unittest?{unittest}:{})});
  }
  return proofs;
}
