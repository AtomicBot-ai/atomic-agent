import {describe,it,expect} from "vitest";
import {writeFileSync,mkdtempSync,rmSync,statSync,readFileSync,linkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {pinInputs,unittestCounts} from "./evidence-inputs.js";
import {parseDelegateArgs} from "./delegate-args.js";
import {JudgeTrace} from "./judge-evidence.js";
import {DeclaredInputsRegistry} from "../os/fs/fs-declared-inputs.js";
import {buildOsFsWriteTool} from "../os/fs/fs-write.js";
import {buildOsFsEditTool} from "../os/fs/fs-edit.js";
import {osFsReadTool} from "../os/fs/fs-read.js";
import {ApprovalGate} from "../../approval/approval-gate.js";

const temp=async(fn:(dir:string)=>Promise<void>)=>{
  const dir=mkdtempSync(join(tmpdir(),"atomic-v211-"));
  try{await fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
};
const red=[
  "test_a (A.test_a) ... FAIL","test_b (A.test_b) ... ok","test_c (A.test_c) ... FAIL",
  "test_d (A.test_d) ... ","  test_d (A.test_d) (angle=60) ... FAIL","test_e (A.test_e) ... ok",
  ...["a","c","d","d","d"].map(k=>"FAIL: test_"+k+" (A.test_"+k+") (case)"),
  "Ran 5 tests in 0.003s","","FAILED (failures=5)",""
].join("\r\n");
describe("V211 input proofs",()=>{
  it("counts failed methods separately from failure entries",()=>{
    expect(unittestCounts(red)).toEqual({methods:5,passed:2,failedMethods:3,failureRecords:5,skipped:0,recordsPerMethod:[1,1,3]});
    expect(unittestCounts("test_a (A) ... skipped 'offline'\ntest_b (B) ... ok\nRan 2 tests in 0.2s\nOK (skipped=1)")).toMatchObject({passed:1,skipped:1});
  });
  it.each([red+red,red.replace("failures=5","failures=4"),red.slice(70),red.slice(0,-10),"5 test falliti"])("no guess on inconsistent input %#",v=>expect(unittestCounts(v)).toBeUndefined());
  it.each(["../in.log","in.exe","a:b.log","x/.env","a/secret.json","credentials.json","A.txt","a/../file.log","x\\y.txt","CON.txt","settings.json","~test.md"])("blocks %s",p=>{
    expect(parseDelegateArgs({tasks:[{id:"t",instructions:"x",files:["a.txt"],evidenceInputs:[p]}]}).ok).toBe(false);
  });
  it("rejects empty, missing and binary evidence",()=>temp(async d=>{
    writeFileSync(join(d,"r.log"),red);
    expect((await pinInputs(d,["r.log"]))[0]?.unittest?.failedMethods).toBe(3);
    writeFileSync(join(d,"empty.log"),"");
    writeFileSync(join(d,"binary.txt"),Buffer.from([0]));
    for(const name of ["empty.log","binary.txt","missing.log"])await expect(pinInputs(d,[name])).rejects.toThrow();
  }));
  it("rejects a hard link to a proof",()=>temp(async d=>{
    writeFileSync(join(d,"raw.log"),red);
    linkSync(join(d,"raw.log"),join(d,"alias.log"));
    await expect(pinInputs(d,["alias.log"])).rejects.toThrow();
  }));
  it("UTF-8 approval and payload sizes agree with real writes, including appends",()=>temp(async workingDir=>{
    const registry=new DeclaredInputsRegistry();
    const ctx={workingDir,sessionId:"s",stepIndex:0,signal:new AbortController().signal};
    const gate=new ApprovalGate({emit:r=>gate.resolve({approvalId:r.approvalId,approved:true})});
    const options={approvals:gate,approvalRequired:true,declaredInputs:registry};
    const write=buildOsFsWriteTool(options),edit=buildOsFsEditTool(options);
    registry.declare("s",[],[join(workingDir,"report.md")]);
    writeFileSync(join(workingDir,"red.log"),red);
    await expect(write.run({path:"red.log",content:"x",mode:"append"},ctx)).rejects.toThrow(/DENIED/);
    await expect(edit.run({path:"red.log",oldString:"FAIL",newString:"ok"},ctx)).rejects.toThrow(/DENIED/);
    const path="report.md";
    const content=("a\n".repeat(260)+"\u00e8".repeat(187)).padEnd(17469,"x");
    const result=await write.run({path,content},ctx);
    expect(result.summary).toContain("17656 bytes");
    expect(result.details?.bytes).toBe(17656);
    expect(statSync(join(workingDir,path)).size).toBe(17656);
    const tr=new JudgeTrace();
    const read=await osFsReadTool.run({path,offset:255,limit:10},ctx);
    for(const row of [result,read]){
      for(const event of [{type:"tool_call_parsed",batchIndex:1,call:{tool:row.tool,args:{path}}},
        {type:"tool_call_executed",batchIndex:1,result:row}])
        tr.observe(workingDir,workingDir,"worker",{type:"llm_event",event} as never,{sessionId:"s",phase:"initial"});
    }
    expect(tr.snapshot().actions).toMatchObject([{writtenBytes:17656},{readCoverage:{startLine:255,endLine:261,totalLines:261,truncated:false}}]);
    expect(tr.text()).not.toContain(workingDir);
    const a=await write.run({path,content:"\r\n\u{1F680}",mode:"append"},ctx);
    expect(a.details?.bytes).toBe(6);
    expect(statSync(join(workingDir,path)).size).toBe(17662);
    expect(readFileSync(join(workingDir,"red.log"),"utf8")).toBe(red);
    registry.clear("s");
    expect(registry.outputsOf("s")).toBeUndefined();
  }));
  it("retains 59 and 128 events and prioritizes mutations, failures and terminals on overflow",()=>{
    for(const limit of [undefined,48]){
      const trace=new JudgeTrace(limit);
      for(let i=1;i<=150;i++){
        const tool=({17:"os.fs.write",22:"verify.run",25:"reply",26:"os.shell.run"} as Record<number,string>)[i]??"os.fs.read";
        trace.observe(".",".","worker",{type:"llm_event",event:{type:"tool_call_executed",batchIndex:1,
          result:{tool,status:i===21?"error":"ok",details:{}}}} as never);
        if(!limit && (i===59||i===128))expect(trace.snapshot().omitted).toBe(false);
      }
      const snap=trace.snapshot();
      expect(snap.omittedActions).toBe(150-(limit??128));
      expect(snap.actions?.map(a=>a.id)).toEqual(expect.arrayContaining(["E17","E21","E22","E25","E26"]));
    }
  });
});
