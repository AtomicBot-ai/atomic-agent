import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { GpuQueue, type Job, type Preview } from "./gpu-workloads.js";

const run=promisify(execFile), model="qwen4-35b";
const sha=(data:Buffer|string)=>createHash("sha256").update(data).digest("hex");
const gib=2**30;
async function admin(action:"fleet"|"load"|"unload"){
  const path=action==="fleet"?"fleet":"models/"+model+"/"+action;
  const args=["exec","radiance","curl","-q","--noproxy","*","-fsS","--max-time","610",
    "-X",action==="fleet"?"GET":"POST","http://127.0.0.1:18999/admin/"+path];
  const opts={timeout:615000,env:{PATH:"/usr/bin:/bin",HOME:process.env.HOME}};
  try {
    return JSON.parse((await run("/usr/bin/docker",args,opts)).stdout);
  } catch(e){
    if(!/permission denied|executable file not found|curl.*not found/i.test(String(e))) throw e;
    // Use only an existing sudo ticket. Never prompt, log credentials or expose admin HTTP.
    const sudo=async(argv:string[])=>(await run("/usr/bin/sudo",["-n",...argv],opts)).stdout.trim();
    const pid=await sudo(["/usr/bin/docker","inspect","-f","{{.State.Pid}}","radiance"]);
    if(!/^[1-9]\d+$/.test(pid)) throw Error("Radiance is stopped.");
    return JSON.parse(await sudo(["/usr/bin/nsenter","-t",pid,"-n","/usr/bin/curl",...args.slice(3)]));
  }
}
export function fleetState(f:any){
  const m=f?.models?.find((x:any)=>x.id===model);
  if(f?.version!=="2.9.0" || !m || !f.models.every((x:any)=>Number.isInteger(x.in_flight)&&Number.isInteger(x.waiting)))
    throw Error("Expected Radiance 2.9.0 and qwen4-35b.");
  return f.models.some((x:any)=>x.in_flight!==0||x.waiting!==0)?"busy":m.state;
}
async function vram(){
  const cards:number[]=[];
  for(const card of await readdir("/sys/class/drm")){
    if(!/^card\d+$/.test(card)) continue;
    const read=async(key:string)=>(await readFile(join("/sys/class/drm",card,"device",key),"utf8")).trim();
    if(await read("vendor").catch(()=>"")!=="0x1002") continue;
    const total=Number(await read("mem_info_vram_total"));
    if(total>=15*gib&&total<=17*gib){
      const used=Number(await read("mem_info_vram_used"));
      if(used>=0&&used<=total) cards.push(total-used);
    }
  }
  if(cards.length!==1) throw Error("Cannot identify one 16 GiB AMD GPU.");
  return cards[0]!;
}
export async function withRadiance(job:Job,check:()=>void,generate:()=>Promise<void>,api=admin,free=vram){
  async function wait(ready:(s:string)=>boolean,restore=false){
    const end=Date.now()+610000;
    while(Date.now()<end){
      if(!restore) check();
      const s=fleetState(await api("fleet"));
      if(ready(s)) return s;
      if(s==="failed") throw Error("Radiance model failed.");
      await sleep(750);
    }
    throw Error("Timed out during "+job.phase);
  }
  job.phase="Draining Radiance";
  const state=await wait(s=>s==="resident"||s==="cold");
  check();
  try {
    job.phase="Releasing VRAM";
    if(state!=="cold") await api("unload");
    await wait(s=>s==="cold");
    for(let i=0;!(await free()>=11*gib);i++){
      check();
      if(i>=30) throw Error("Less than 11 GiB free. Close other GPU clients.");
      await sleep(500);
    }
    if(fleetState(await api("fleet"))!=="cold") throw Error("Radiance resumed externally.");
    check();
    await generate();
  } finally {
    job.phase="Restoring Qwen";
    try { await api("load"); await wait(s=>s==="resident",true); }
    catch(e){ throw Error("Qwen restore failed. Check Radiance. "+String(e)); }
  }
}
export function verifyPng(data:Buffer,hash:string,p:Preview){
  if(data.length<45||data.length>12*1024*1024||sha(data)!==hash||
    data.subarray(0,8).toString("hex")!=="89504e470d0a1a0a"||
    data.toString("ascii",12,16)!=="IHDR"||data.readUInt32BE(16)!==p.width||
    data.readUInt32BE(20)!==p.height||data.subarray(-12).toString("hex")!=="0000000049454e44ae426082")
    throw Error("PNG hash, format or resolution mismatch.");
  return data;
}

// The bridge owns the child. Never kill a listener or ask it to shut down.
// On transport loss the child may outlive the MCP call or even Electron.
async function waitForExit(){
  for(;;){
    const stopped=await new Promise<boolean>((resolve,reject)=>{
      const socket=createConnection(8188,"127.0.0.1");
      socket.once("connect",()=>{socket.destroy();resolve(false);});
      socket.once("error",e=>(e as NodeJS.ErrnoException).code==="ECONNREFUSED"?resolve(true):reject(e));
    });
    if(stopped) return;
    await sleep(1000);
  }
}
export function localFlux(root:string,busy:()=>boolean,folder:(id:string)=>string|undefined,decode:(b:Buffer)=>boolean,coordinate=withRadiance,waitExit=waitForExit){
  const marker=join(root,"private-previews",".active");
  function dir(project:string){
    const path=project?folder(project):"";
    if(path===undefined) throw Error("Project unavailable.");
    return join(root,"private-previews",sha(JSON.stringify([project,path])));
  }
  const queue=new GpuQueue(busy,async(j,check)=>{
    const base=dir(j.project);
    const client=new Client({name:"forgeworks-ai",version:"1"});
    async function call(name:string,args:Record<string,unknown>){
      const res=await client.callTool({name,arguments:args},undefined,{timeout:900000});
      const blocks=res.content as any[];
      const text=blocks.find(b=>b.type==="text")?.text;
      if(res.isError) throw Error(String(text||"Bridge refused request").slice(0,400));
      if(name==="comfyui_get_image") return blocks.find(b=>b.type==="image"&&b.mimeType==="image/png")?.data;
      return res.structuredContent??JSON.parse(text);
    }
    try {
      j.phase="Checking FLUX qualification";
      await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:8001/mcp"),{requestInit:{redirect:"error"}}));
      const status=await call("comfyui_flux_status",{});
      if(status.status!=="PASS"||!status.native_qualification||
        status.model?.diffusion_models!=="flux-2-klein-4b-fp8.safetensors"||
        status.model.text_encoders!=="qwen_3_4b.safetensors"||status.model.vae!=="flux2-vae.safetensors")
        throw Error("Private FLUX preview qualification required.");
      check();
      await mkdir(join(root,"private-previews"),{recursive:true,mode:0o700});
      await writeFile(marker,j.id,{mode:0o600,flag:"wx"});
      try {
      await coordinate(j,check,async()=>{
        j.phase="Generating private preview";
        const {prompt,seed,width,height}=j;
        let report;
        try { report=await call("comfyui_flux_generate",{prompt,seed,width,height}); }
        finally { j.phase="Waiting for ComfyUI to stop"; await waitExit(); }
        check();
        if(report.status!=="PASS"||!/^\w{32}$/.test(report.job_id)||!/^([a-f0-9]{64})$/.test(report.image?.sha256))
          throw Error("Invalid generation report.");
        j.phase="Verifying PNG";
        const data=await call("comfyui_get_image",{job_id:report.job_id,expected_sha256:report.image.sha256});
        const png=verifyPng(Buffer.from(data,"base64"),report.image.sha256,j);
        if(!decode(png)) throw Error("PNG decode failed.");
        check();
        await mkdir(base,{recursive:true,mode:0o700});
        const tmp=join(base,"."+j.id);
        await mkdir(tmp,{mode:0o700});
        try {
          await writeFile(join(tmp,"preview.png"),png);
          await writeFile(join(tmp,"info.json"),JSON.stringify({...j,hash:report.image.sha256,source:report.job_id,time:Date.now()}));
          check();
          await rename(tmp,join(base,j.id));
          j.hash=report.image.sha256;
        } finally {await rm(tmp,{recursive:true,force:true});}
      });
      } finally { await rm(marker,{force:true}); }
    } finally {await client.close().catch(()=>{});}
  });
  if(existsSync(marker)) void queue.recover(async()=>{
    await waitExit();
    // No privileged operation at boot. The next chat can cold-start Radiance.
    await rm(marker,{force:true});
  }).catch(e=>console.warn("Private preview recovery failed",String(e)));
  async function image(project:string,id:string){
    if(typeof id!=="string"||!(/^[0-9a-f-]{36}$/.test(id))) throw Error("Invalid preview ID.");
    const path=join(dir(project),id);
    const info=JSON.parse(await readFile(join(path,"info.json"),"utf8"));
    return verifyPng(await readFile(join(path,"preview.png")),info.hash,info);
  }
  async function request(action:string,p:Preview & {id:string}){
    const base=dir(p.project);
    if(action==="start") return queue.enqueue(p);
    if(action==="cancel") return queue.cancel(p.id);
    if(action==="monitor") return {...queue.status(),free:await vram().catch(()=>null)};
    if(action==="jobs") return queue.list(p.project);
    if(action==="history"){
      const ids=await readdir(base).catch(()=>[]);
      const rows=[];
      for(const id of ids.filter(n=>/^[0-9a-f-]{36}$/.test(n))){
        try {rows.push({...JSON.parse(await readFile(join(base,id,"info.json"),"utf8")),id});} catch { /* damaged metadata */ }
      }
      return rows.sort((a,b)=>b.time-a.time);
    }
    if(action==="image") return "data:image/png;base64,"+(await image(p.project,p.id)).toString("base64");
    throw Error("Invalid preview request.");
  }
  return {queue,request,image};
}
