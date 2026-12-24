import {basename, isAbsolute, relative, resolve, sep} from "node:path";
import {lstat, realpath} from "node:fs/promises";
import type {DelegateTask} from "./delegate-args.js";
import type {WorkerToolStats} from "./worker-result.js";

export const MISMATCH="OUTPUT_PATH_MISMATCH";
export function validPin(value:unknown):value is string {
  return typeof value==="string" && value.length>0 && value.length<=200 &&
    value.trim()===value && !/[\\/:*?"<>|\x00-\x1f]/.test(value) && !value.endsWith(".");
}
function same(a:string,b:string) {
  return process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
}
// Pins are assertions. Never search the disk for a missing file, or rebase a task.
export async function checkRoot(dir:string, task:DelegateTask):Promise<string|undefined>{
  if(task.workspaceName!==undefined && !same(task.workspaceName,basename(resolve(dir))))
    return MISMATCH+" expected workspace "+task.workspaceName+", active "+basename(resolve(dir));
  if(!task.outputRoot)return;
  const root=task.outputRoot;
  if(!task.files?.length || task.files.some(p=>!p.startsWith(root+"/") ||
    p.split("/").some(part=>!validPin(part))))return MISMATCH+" files must be relative to the workspace under "+root+"/";
  try{
    const child=resolve(dir,root);
    const st=await lstat(child);
    if(!st.isDirectory()||st.isSymbolicLink()||!same(relative(await realpath(dir),await realpath(child)),root))
      return MISMATCH+" unsafe project directory "+root;
  }catch{return MISMATCH+" unavailable project directory "+root;}
}
export function misplaced(dir:string,missing:string[],declared:string[],written:string[]){
  const norm=(f:string)=>relative(resolve(dir),resolve(dir,f)).split(sep).join("/");
  const all=declared.map(norm);
  for(const name of missing){
    const target=norm(name);
    if(!target) continue;
    for(const f of written){
      const path=norm(f);
      if(!path||path===".."||path.startsWith("../")||isAbsolute(path)||all.some(p=>same(p,path)))continue;
      if(same(path.slice(-target.length-1),"/"+target)||same(target.slice(-path.length-1),"/"+path))
        return MISMATCH+" declared "+target+" but wrote "+path;
    }
  }
}
export function combinedTools(a:WorkerToolStats,b:WorkerToolStats):WorkerToolStats{
  const byTool:Record<string,number>=Object.create(null);
  for(const t of [a,b]) for(const [k,n] of Object.entries(t.byTool)) byTool[k]=(byTool[k]??0)+n;
  return {calls:a.calls+b.calls,writes:a.writes+b.writes,errors:a.errors+b.errors,byTool};
}
export function readBudget(first:number, resume:number|undefined, resumed:boolean){
  if(!resumed || !first)return first;
  return resume??Math.max(32,first);
}
