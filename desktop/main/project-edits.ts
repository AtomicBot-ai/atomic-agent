import {createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,readdir,realpath,rename,rm,stat,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {linkFiles,readBounded} from "./project-import.js";

type Scope={id:string;folder:string};
const digest=(s:string|Buffer)=>createHash("sha256").update(s).digest("hex");
const active=new Set<string>();
function directory(root:string,p:Scope){
  return join(root,"project-checkpoints",digest(JSON.stringify([p.id,p.folder])));
}
export async function recentEdits(root:string,p:Scope){
  const dir=directory(root,p);
  const files=await readdir(dir).catch(()=>[]);
  const rows=[];
  for(const id of files.filter(n=>/^\d{13}-[0-9a-f-]{36}$/.test(n)).sort().reverse().slice(0,40)){
    try {
      const info=JSON.parse(await readFile(join(dir,id,"info.json"),"utf8"));
      rows.push({id,name:String(info.name),after:String(info.after),time:Number(id.slice(0,13))});
    } catch { /* incomplete checkpoint */ }
  }
  return rows;
}
export async function editLinked(root:string,p:Scope,name:string,request:{revision?:string;text?:string;checkpoint?:string}){
  const base=await realpath(p.folder),path=join(base,name);
  if(active.has(path)) throw Error("Another edit is in progress.");
  active.add(path);
  try{
    const [source]=await linkFiles(base,[path]);
    if(!source || source.name!==name) throw Error("Invalid file path.");
    const raw=await readBounded(path,1024*1024,true);
    const revision=digest(raw);
    const dir=directory(root,p);
    const history=(await recentEdits(root,p)).filter(row=>row.name===name);
    const text=raw.toString("utf8");
    if(request.checkpoint!==undefined){
      const row=history.find(h=>h.id===request.checkpoint);
      if(!row) throw Error("Unknown checkpoint.");
      const prior=await readFile(join(dir,row.id,"before"),"utf8");
      return {text,revision,history,prior};
    }
    if(request.text===undefined) return {text,revision,history};
    if(request.revision!==revision) throw Error("File changed on disk. Reopen it before saving.");
    if(typeof request.text!=="string" || request.text.includes("\0") || Buffer.byteLength(request.text)>1024*1024)
      throw Error("Editor accepts UTF-8 text up to 1 MiB.");
    if(request.text===text) return {text,revision,history};
    const id=Date.now()+"-"+randomUUID(),checkpoint=join(dir,id);
    const temp=path+"."+randomUUID()+".tmp";
    const mode=(await stat(path)).mode & 0o777;
    const after=digest(request.text);
    await mkdir(checkpoint,{recursive:true,mode:0o700});
    try{
      await writeFile(join(checkpoint,"before"),raw,{flag:"wx",mode:0o600});
      await writeFile(join(checkpoint,"info.json"),JSON.stringify({name,after}),{flag:"wx",mode:0o600});
      await writeFile(temp,request.text,{flag:"wx",mode});
      if(await realpath(path)!==path || digest(await readBounded(path,1024*1024,true))!==revision)
        throw Error("File changed before commit.");
      await rename(temp,path);
    }catch(e){
      await rm(checkpoint,{recursive:true,force:true});
      throw e;
    }finally{await rm(temp,{force:true});}
    return {text:request.text,revision:after,history:[{id,name,after,time:Number(id.slice(0,13))},...history]};
  }finally{active.delete(path);}
}
export async function forgetEdits(root:string,p:Scope){
  await rm(directory(root,p),{recursive:true,force:true});
}

// Keep only changed linked text. A turn never grants access to an additional path.
export async function checkpointChanges(root:string,p:Scope,before:Array<{name:string;text:string}>,names:Set<string>){
  const base=await realpath(p.folder);
  for(const file of before){
    if(!names.has(file.name)||Buffer.byteLength(file.text)>1024*1024) continue;
    const [current]=await linkFiles(base,[join(base,file.name)]).catch(()=>[]);
    if(!current||current.name!==file.name||current.text===file.text) continue;
    const target=join(directory(root,p),Date.now()+"-"+randomUUID());
    await mkdir(target,{recursive:true,mode:0o700});
    try{
      await writeFile(join(target,"before"),file.text,{flag:"wx",mode:0o600});
      await writeFile(join(target,"info.json"),JSON.stringify({name:file.name,after:digest(current.text)}),{flag:"wx",mode:0o600});
    }catch(e){await rm(target,{recursive:true,force:true});throw e;}
  }
}
