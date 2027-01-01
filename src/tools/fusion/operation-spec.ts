export const required = ["operation.lock","operation.log","result.json","exit_code.txt"];
type Task = { files?: readonly string[] };
export type Spec = { dir:string; id:string; names:string[] };
export function protectedTask(t:Task) {
  return t.files?.some(n=>/(^|[\\/])operation\.lock[ .]*$/i.test(n)) ?? false;
}

export function operationSpec(task:Task):Spec {
  const paths = (task.files ?? []).map(n=>n.replaceAll("\\","/"));
  const lock=paths.find(n=>n.endsWith("/operation.lock"));
  const dir=lock?.slice(0,-"/operation.lock".length) ?? "";
  const parts=dir.split("/");
  const names=paths.map(n=>n.slice(dir.length+1));
  if(!dir || parts.some(p=>!/^[a-zA-Z0-9_-]{1,100}$/.test(p)) ||
    names.length>12 || new Set(names.map(n=>n.toLowerCase())).size!==names.length ||
    paths.some((n,i)=>n!==dir+"/"+names[i] || !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}$/.test(names[i]!) || names[i]!.endsWith(".")) ||
    required.some(n=>!names.includes(n))) throw Error("Declare operation.lock, operation.log, result.json and exit_code.txt in one fresh relative operation folder");
  return {dir,id:parts.at(-1)!,names:names.sort()};
}
