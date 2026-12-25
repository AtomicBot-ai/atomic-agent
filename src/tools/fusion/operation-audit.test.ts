import {describe,it,expect} from "vitest";
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {gate,snapshot} from "./advisor-verification.js";
import {JudgeTrace} from "./judge-evidence.js";
import type {WorkerTaskResult} from "./worker-result.js";
import {renderShellExit} from "../os/shell/shell-result.js";

const cmd=".\\.venv-solidworks\\Scripts\\python.exe";
const args=["-I","-B","outputs/batch-report/kit-checks/verify.py","--prova-b"];
const root=tmpdir(), cwd=join(root,"sample-project");
function record(extra:Record<string,unknown>={}){
 const t=new JudgeTrace();
 t.observe(root,root,"worker",{type:"llm_event",event:{type:"tool_call_executed",batchIndex:1,
  result:{tool:"os.shell.run",status:"ok",details:{cmd,args,shell:false,cwd,exitCode:0,timedOut:false,
   timeoutMs:900000,timeoutSource:"explicit",requestedTimeoutMs:900000,...extra}}}} as never);
 return t.snapshot();
}
describe("Portable 2.12 shell receipts",()=>{
 it("binds the safe argv and the two timeouts to the same action",()=>{
  expect(record().shells[0]).toMatchObject({cmd,args,cwd:"sample-project",actionId:"E1",exitCode:0,
   timeoutMs:900000,requestedTimeoutMs:900000,timeoutSource:"explicit",timedOut:false});
 });
 it("carries explicit/default policy through real shell completion",()=>{
  const facts={cmd,args,rawArgs:args,cwd,shell:false,commandLine:"test",guard:{action:"allow"},
    timeout:{timeoutMs:20000,source:"default"},requestedTimeoutMs:0};
  const x=renderShellExit(facts as never,{exitCode:0,signal:null,durationMs:3} as never,{stdout:"",stderr:""} as never);
  expect(x.details).toMatchObject({timeoutMs:20000,timeoutSource:"default",requestedTimeoutMs:0});
  expect(record(x.details).shells[0]).toMatchObject({timeoutMs:20000,timeoutSource:"default",requestedTimeoutMs:0});
 });
 it.each(["../private.py","C:\\temp\\secret.py","outputs/../secret.py","outputs/key=secret.py",
 "outputs/api_token.py","outputs/.hidden/name.py","outputs/secret//script.py","outputs/name.py\n","outputs/../../script.py",
 "outputs/private.pem","outputs/script.py?secret","outputs/pw&do.py"])("withholds unsafe %s",file=>{
  expect(record({args:["-I","-B",file,"--prova-b"]}).shells[0]?.args).toBeNull();
 });
 it.each([{args:[...args,"pass=SECRET"]},{args:["-c","SECRET"]},{cmd:"C:\\SECRET\\python.exe"},
   {shell:true},{cwd:join(root,"..","SECRET")},{args:["-I","-B",args[2],"--SECRET"]}])("no secret via %o",o=>{
  const x=record({...o,stdout:"SECRET",env:{p:"SECRET"}});
  expect(JSON.stringify(x.shells)).not.toContain("SECRET");
  expect(x.shells[0]?.args).toBeNull();
 });
 it("does not infer execution from missing metadata",()=>{
  expect(record({timeoutMs:undefined,requestedTimeoutMs:undefined,timeoutSource:undefined,timedOut:undefined}).shells[0])
   .toMatchObject({timeoutMs:null,requestedTimeoutMs:null,timeoutSource:null,exitCode:null});
 });
});
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
async function sample(mode:string) {
 const dir=mkdtempSync(join(tmpdir(),"evidence-"));
 try {
 const id="batch_001", key={operationId:id,nonce:"abc123"};
 const status=mode==="negative"?"FAIL":"PASS", code=mode==="negative"?2:0;
 const log=JSON.stringify({...key,event:"start"})+"\n"+JSON.stringify({...key,event:"finish",exitCode:code,status})+"\n";
 const data:Record<string,string>={"operation.lock":JSON.stringify(key),"operation.log":log,"exit_code.txt":code+"\n","note.md":"sample"};
 const result={...key,status,exitCode:code,logSha256:hash(log),lockSha256:hash(data["operation.lock"]!),reportSha256:hash("sample")};
 data["result.json"]=JSON.stringify(result);
 if(mode==="nonce")data["result.json"]=JSON.stringify({...result,nonce:"different"});
 if(mode==="id")data["result.json"]=JSON.stringify({...result,operationId:"else"});
 if(mode==="log")data["operation.log"]=log+"broken";
 if(mode==="lock")data["operation.lock"]="token";
 if(mode==="code")data["exit_code.txt"]="1";
 if(mode==="wrong report")data["note.md"]="different";
 if(mode==="wrong log")data["operation.log"]=log+"\n";
 if(mode==="partial")data["result.json"]=JSON.stringify({...key,status,exitCode:0});
 if(mode==="no nonce")data["result.json"]=JSON.stringify({...result,nonce:undefined});
 if(mode==="bad end") {
   const tampered=log.replace('"finish"','"other"');
   data["operation.log"]=tampered;
   data["result.json"]=JSON.stringify({...result,logSha256:hash(tampered)});
 }
 const files=Object.keys(data).map(n=>id+"/"+n);
 const task={id,title:"job",instructions:"job",files};
 const initial=await snapshot(dir,files);
 mkdirSync(join(dir,id));
 const evidenceFiles=Object.entries(data).map(([name,value])=>{
   const path=id+"/"+name;
   if(mode!=="missing" || name!=="operation.lock")writeFileSync(join(dir,path),value);
   return {path,digest:hash(value)};
 });
 if(mode==="modified")evidenceFiles[1]!.digest=hash("other");
 if(mode==="incomplete")evidenceFiles.pop();
 const procedure=mode==="procedure"?"FAIL":"PASS";
 const execution=record({exitCode:mode==="bad shell"?2:code});
 if(mode==="omitted")execution.omitted=true;
 const row={...task,status:mode==="procedure"?"failed":"ok",tools:{writes:0,calls:2,errors:0,byTool:{"os.shell.run":1,reply:1}},
  judge:{decision:procedure,green:procedure==="PASS",technical:"PASS",criteria:{procedure},execution,
    evidenceFiles,integrity:"MATCH"}} as unknown as WorkerTaskResult;
 if(mode==="no judge")delete row.judge;
 const rows=await gate(dir,[task],[row],initial,undefined,undefined,new AbortController().signal);
 return rows[0]!;
 }finally{rmSync(dir,{recursive:true,force:true});}
}
describe("2.12 protected audit",()=>{
 it("verifies new operation bytes without counting an authorized contract command",async()=>{
  expect(await sample("ok")).toMatchObject({status:"ok",advisorReport:{verdict:"VERIFIED",integrity:"MATCH",
   checks:0,operation:{format:"VALID",technical:"PASS",exitCode:0,records:2}}});
 });
 it("separates a7 failure from byte integrity and evidence validation",async()=>{
  expect(await sample("procedure")).toMatchObject({status:"failed",advisorReport:{verdict:"FAILED",integrity:"MATCH",
    operation:{format:"VALID",technical:"PASS"}}});
 });
 it("records coherent technical failure without promoting the task",async()=>{
  expect(await sample("negative")).toMatchObject({status:"failed",advisorReport:{verdict:"FAILED",integrity:"MATCH",
    operation:{format:"VALID",technical:"FAIL",exitCode:2}}});
 });
 it.each(["id","nonce","code","wrong log","wrong report","bad end","lock","log","no nonce"])("rejects malformed or contradictory %s",async m=>{
  expect(await sample(m)).toMatchObject({status:"failed",advisorReport:{verdict:"FAILED",operation:{format:"INVALID"}}});
 });
 it.each(["partial","missing","modified","incomplete","bad shell","no judge","omitted"])("never promotes %s",async m=>{
  const x=await sample(m);
  expect(x.status).not.toBe("ok");
  if(m==="modified")expect(x.advisorReport?.integrity).toBe("CHANGED");
  if(m==="incomplete")expect(x.advisorReport?.integrity).toBe("UNVERIFIED");
 });
});
