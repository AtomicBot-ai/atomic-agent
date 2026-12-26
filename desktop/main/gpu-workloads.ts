import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

export type Preview = {prompt:string; seed:number; width:number; height:number; project:string; chat:string};
export type Job = Preview & {id:string; phase:string; cancelled:boolean; done:boolean; error?:string; hash?:string};
export function validatePreview(p:Preview) {
  if (!p || typeof p.prompt !== "string" || !p.prompt.trim() || p.prompt.length>1600 ||
      !Number.isInteger(p.seed) || p.seed<0 || p.seed>4294967295 ||
      ![512,768,1024].includes(p.width) || ![512,768,1024].includes(p.height) ||
      typeof p.project!=="string" || typeof p.chat!=="string" || p.chat.length>512)
    throw Error("Check prompt, seed, chat and dimensions.");
  const {prompt,seed,width,height,project,chat}=p;
  return {prompt,seed,width,height,project,chat};
}

// Electron's single-instance main process owns admission. Do not race an
// uncancellable external tool against an AbortSignal and release its GPU early.
export class GpuQueue {
  private starting=0;
  private jobs:Job[]=[];
  private running=false;
  private recovering=false;
  async recover(task:()=>Promise<void>){
    this.recovering=true;
    try {await task();} finally {this.recovering=false;}
  }
  constructor(private busy:()=>boolean,private execute:(job:Job,check:()=>void)=>Promise<void>) {}
  status(){
    const jobs=this.jobs.filter(j=>!j.done);
    return {phase:this.recovering?"Recovering interrupted preview":jobs[0]?.phase||
      (this.starting||this.busy()?"Desktop workload active":"Idle"),queued:Math.max(0,jobs.length-1)};
  }
  get blocked(){return this.running||this.recovering;}
  enter(){
    if(this.blocked) return null;
    this.starting++;
    return ()=>{this.starting--;};
  }
  list(project:string){return this.jobs.filter(j=>j.project===project);}
  cancel(id:string){
    const j=this.jobs.find(x=>x.id===id&&!x.done);
    if(!j) return;
    j.cancelled=true;
    if(j.phase==="Queued"){ j.done=true; j.phase="Cancelled"; }
    else j.phase="Cancelling safely";
  }
  enqueue(p:Preview){
    if(this.jobs.filter(x=>!x.done).length>=10) throw Error("GPU queue full.");
    const j={...validatePreview(p),id:randomUUID(),phase:"Queued",cancelled:false,done:false};
    this.jobs.push(j);
    this.jobs=this.jobs.slice(-60);
    if(!this.running) void this.drain();
    return j.id;
  }
  private async drain(){
    this.running=true;
    try {
      for(;;){
        const j=this.jobs.find(x=>!x.done);
        if(!j) return;
        const check=()=>{if(j.cancelled) throw Error("Cancelled");};
        try {
          j.phase="Waiting for active turns";
          while(this.recovering||this.starting||this.busy()){ check(); await sleep(250); }
          check();
          await this.execute(j,check);
          j.phase=j.cancelled&&!j.hash?"Cancelled":"Saved";
        } catch(e){
          j.error=String(e);
          j.phase=j.cancelled && j.error==="Error: Cancelled"?"Cancelled":"Failed";
        } finally { j.done=true; }
      }
    } finally { this.running=false; }
  }
}
