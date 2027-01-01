import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdtempSync, writeFileSync, rmSync, mkdirSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditFiles, gate, snapshot } from "./advisor-verification.js";
import type { WorkerTaskResult } from "./worker-result.js";

const signal = new AbortController().signal;
const dirs: string[] = [];
function folder() {
  const d = mkdtempSync(join(tmpdir(),"gate22-"));
  dirs.push(d);
  return d;
}
afterEach(()=>{for (const d of dirs.splice(0)) rmSync(d,{recursive:true,force:true});});
const row: WorkerTaskResult = {
  id:"a",title:"A",reply:"done",tools:{writes:1,calls:1,errors:0,byTool:{}},
  stepCount:2,durationMs:3,status:"ok",
};
describe("V2.2 disk and recovery checks",()=>{
  it("requires review on unscoped shell results",async()=>{
    const dir=folder();
    const [r]=await gate(dir,[{...row,instructions:"task"}],
      [{...row,tools:{...row.tools,writes:0,byTool:{"os.shell.run":1}}}],
      await snapshot(dir,[]),undefined,undefined,signal);
    expect(r?.advisorReport?.verdict).toBe("PARTIAL");
    expect(r?.status).toBe("needs_orchestrator");
  });
  it("compiles Python without importing the module or writing cache",async()=>{
    const d=folder();
    const paths=["ok.py","broken.py"];
    const before=await snapshot(d,paths);
    writeFileSync(join(d,"ok.py"),"raise Exception('do not run this code')\n");
    writeFileSync(join(d,"broken.py"),"x=1\ndef nope(:\n");
    const result=await auditFiles(d,paths,before,signal);
    expect(result.files.map(f=>f.problem)).toEqual([undefined,"syntax line 2"]);
    expect(existsSync(join(d,"__pycache__"))).toBe(false);
  });
  it("keeps an existing unrelated source out of the report",async()=>{
    const d=folder();
    writeFileSync(join(d,"old.json"),"invalid");
    const before=await snapshot(d,["ok.json"]);
    writeFileSync(join(d,"ok.json"),"{}");
    const result=await auditFiles(d,["ok.json"],before,signal);
    expect(result.files.map(f=>f.name)).toEqual(["ok.json"]);
  });
  it("uses separate directories and task-specific tests",async()=>{
    const d=folder();
    const names=["a/a.json","b/b.json"];
    const tasks=names.map((p,i)=>({id:i?"b":"a",title:p,instructions:p,files:[p]}));
    const before=await snapshot(d,names);
    for(const n of names){mkdirSync(join(d,n[0]!));writeFileSync(join(d,n),"{}");}
    const result=await gate(d,tasks,[row,{...row,id:"b"}],before,await snapshot(d,names),
      {findings:[],checks:[{task:"a",ok:true,detail:"passed"}]},signal);
    expect(result.map(r=>r.advisorReport?.verdict)).toEqual(["VERIFIED","PARTIAL"]);
    expect(result[0]?.advisorReport?.files).toHaveLength(1);
  });
  it.each(["../outside.py",".env","**/*.py",".git/config","keys/secrets.json"])("does not inspect %s",async(name)=>{
    const d=folder();
    const before=await snapshot(d,[name]);
    expect(before.incomplete).toBe(true);
    expect(before.files.size).toBe(0);
  });
  it("rejects links to a file outside the scope",async()=>{
    const d=folder(),src=join(folder(),"real.json");
    writeFileSync(src,"{}");
    linkSync(src,join(d,"link.json"));
    expect((await snapshot(d,["link.json"])).files.get("link.json")).toBe("unchecked");
  });
  it.each(["timeout","needs_orchestrator","max_steps","failed"] as const)("never promotes %s or rolls back in-place work",async(status)=>{
    const d=folder(),paths=["ok.json"];
    const before=await snapshot(d,paths);
    writeFileSync(join(d,"ok.json"),"{}");
    const [r]=await gate(d,[{...row,instructions:"task",files:paths}],[{...row,status}],before,await snapshot(d,paths),
      {findings:[],checks:[{ok:true,detail:"passed"}]},signal);
    expect(r?.status).toBe(status);
    expect(r?.advisorReport?.verdict).toBe(status==="failed"?"FAILED":"PARTIAL");
    expect(existsSync(join(d,"ok.json"))).toBe(true);
  });
});
