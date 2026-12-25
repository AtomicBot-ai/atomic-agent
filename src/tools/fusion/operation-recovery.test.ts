import { describe,it,expect } from "vitest";
import { mkdtempSync,mkdirSync,writeFileSync,rmSync,linkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { required,operationSpec,recoverOperation,readPort,fresh } from "./operation-recovery.js";
import { testRecovery } from "./operation-test.js";

const task={files:required.map(n=>"op/"+n)};
const spec=operationSpec(task);
describe("V2.5 nonrepeatable operation",()=>{
  it("uses the real worker deadline and one read-only leg",async()=>{
    const r=await testRecovery();
    expect(r.checks).toEqual({timer:true,order:true,once:true,denied:true,result:true,stable:true});
    expect(r.negativePassed).toBe(true);
    rmSync(r.workingDir,{recursive:true,force:true});
  },10000);
  it("refuses unsettled tools even with complete artifacts",async()=>{
    const root=mkdtempSync(join(tmpdir(),"AA-open-"));
    const dir=join(root,"op");
    mkdirSync(dir);
    try {
      for(const n of required)writeFileSync(join(dir,n),n==="exit_code.txt"?"0":JSON.stringify({operationId:"op",status:"PASS"}));
      const r=await recoverOperation(root,spec,new AbortController().signal,{unsettled:true});
      expect(r.recovered).toBe(false);
      expect(r.reason).toContain("tool completion");
    } finally {rmSync(root,{recursive:true,force:true});}
  });
  it.each(["../op","bad/../op","C:/dir","/dir",".hidden","bad words","x:"])("rejects directory %s",dir=>{
    expect(()=>operationSpec({files:required.map(n=>dir+"/"+n)})).toThrow();
  });
  it.each(["os.shell.run","os.fs.edit","os.fs.write","mcp","delete","launch","write"])("denies %s",name=>{
    expect(()=>readPort(new Map([["canary",Buffer.from("safe")]]))(name,"canary","bad")).toThrow("RECOVERY_READ_ONLY");
  });
  it.each(["bad id","changed","exit","incomplete","hardlink","malformed","cancel","fail","pass","log"])("verifies %s",async mode=>{
    const root=mkdtempSync(join(tmpdir(),"AA-test-"));
    const dir=join(root,"op");
    mkdirSync(dir);
    try {
      expect(await fresh(root,spec)).toBe(true);
      const put=(n:string,v:string)=>writeFileSync(join(dir,n),v);
      put("operation.lock",JSON.stringify({operationId:mode==="bad id"?"wrong":"op"}));
      expect(await fresh(root,spec)).toBe(false);
      const result=JSON.stringify({operationId:"op",status:mode==="fail"?"FAIL":"PASS"});
      put("operation.log",mode==="log"?JSON.stringify({operationId:"op",status:"FAIL"}):result);
      put("result.json",mode==="malformed"?"{":result);
      if(mode!=="incomplete")put("exit_code.txt",mode==="exit"||mode==="fail"?"2":"0");
      if(mode==="hardlink")linkSync(join(dir,"result.json"),join(root,"other"));
      const abort=new AbortController();
      if(mode==="cancel")abort.abort();
      const r=await recoverOperation(root,spec,abort.signal,{onSnapshot(){
        if(mode==="changed")put("operation.log",result+"\n");
      }});
      expect(r.recovered).toBe(["pass","fail"].includes(mode));
      expect(r.technicalResult).toBe(r.recovered?mode.toUpperCase():null);
      if(mode==="changed")expect(r.reason).toContain("changed");
      if(mode==="incomplete")expect(r.reason).toContain("exit_code.txt");
    } finally {rmSync(root,{recursive:true,force:true});}
  });
});
