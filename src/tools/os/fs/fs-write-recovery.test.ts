import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalGate } from "../../../approval/approval-gate.js";
import { ToolRegistry } from "../../tool-registry.js";
import { OperationJournal } from "../../operation-journal.js";
import { osFsReadTool } from "./fs-read.js";
import { buildOsFsWriteTool } from "./fs-write.js";

let dir:string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),"recover-"));});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));
it.each(["ready","denied","changed","append","missing reader","different owner","replaced","read denied"])("rechecks a real write, %s",async(mode)=>{
  let writes=0, allow=true;
  const gate:ApprovalGate=new ApprovalGate({emit:r=>queueMicrotask(()=>gate.resolve({approvalId:r.approvalId,approved:allow}))});
  const journal=new OperationJournal(dir);
  const open=()=>{
    const registry=new ToolRegistry({journal});
    const tool=buildOsFsWriteTool({approvals:gate,approvalRequired:true});
    registry.register({...tool,run:(args,ctx)=>{writes++;return tool.run(args,ctx);}});
    if(mode!=="missing reader")registry.register(mode==="read denied"?{...osFsReadTool,run:async()=>{throw Error("denied");}}:osFsReadTool);
    return registry;
  };
  const ctx={workingDir:dir,sessionId:"s",turnId:"initial",stepIndex:1,journalEffect:true,signal:new AbortController().signal};
  const args={path:"output.txt",content:"ready",mode:mode==="append"?"append":"replace"};
  const file=join(dir,args.path);
  if(mode==="replaced")writeFileSync(file,"old");
  const initial=await open().invoke("os.fs.write",args,ctx);
  expect(initial.status).toBe("ok");
  if(mode==="changed")writeFileSync(file,"other");
  allow=mode!=="denied";
  const registry=open();
  const next=registry.invoke("os.fs.write",args,{...ctx,sessionId:mode==="different owner"?"s2":"s",turnId:"retry"});
  if(mode==="ready"){
    const response=await next;
    expect(response.details.recovered).toBe(true);
    expect(response.summary).toBe(initial.summary);
    registry.acknowledge([response]);
  } else await expect(next).rejects.toThrow("Do not repeat");
  expect(journal.outstanding()).toHaveLength(mode==="ready"?0:1);
  expect(writes).toBe(1);
  expect(readFileSync(file,"utf8")).toBe(mode==="changed"?"other":"ready");
});
