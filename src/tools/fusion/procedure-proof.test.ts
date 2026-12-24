import {describe,it,expect,afterEach} from "vitest";
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {listingProof,terminalFacts} from "./procedure-proof.js";
import {committedReply} from "./session-evidence.js";
import {osFsListTool} from "../os/fs/fs-list.js";
import {JudgeTrace} from "./judge-evidence.js";
import {snapshot,gate} from "./advisor-verification.js";
import type {WorkerTaskResult} from "./worker-result.js";

const dirs:string[]=[];
const fresh=()=>{const d=mkdtempSync(join(tmpdir(),"proof-"));dirs.push(d);return d;};
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const root=tmpdir(), path="outputs/batch-report";
const output=path+"/batch_002/result.json";
const listing={path:join(root,path),total:1,shown:1,matched:1,entries:[{name:"other"}],
  filter:{pattern:null,kind:null,extensions:null}};
const seen=(diff={},clip=false)=>listingProof(root,path,[output],{...listing,...diff},clip);
describe("V2.13 listing projection",()=>{
  it("only names declared children once",()=>{
    const r=listingProof(root,path,[output,output.replace("result","other"),"unrelated/file",
      path+"/token.txt",path+"/private.txt",path+"/../x"],listing,false);
    expect(r?.targets).toEqual([{name:"batch_002",state:"ABSENT"}]);
    expect(JSON.stringify(r)).not.toContain("other");
  });
  it("recognises the required entry even in a partial page",()=>{
    expect(seen({total:2,matched:2,entries:[{name:"batch_002"}]})?.targets[0]?.state).toBe("PRESENT");
  });
  it.each([{total:2},{total:2,matched:2},{shown:0},{total:undefined},{entries:[]},
    {entries:[{name:"a/b"}]},{entries:[{}]},{entries:null},{filter:{kind:"dir"}},{filter:null},
    {filter:{kind:null,pattern:"*.py",extensions:null}},{path:root},{total:-1},
    {total:2,shown:2,matched:2,entries:[{name:"x"},{name:"x"}]}])("refuses false absence %#",diff=>{
    expect(seen(diff)?.targets[0]?.state).toBe("UNKNOWN");
  });
  it("rejects clipped or out of scope observations",()=>{
    expect(seen({},true)?.complete).toBe(false);
    expect(listingProof(root,"[outside]",[output],listing,false)).toBeUndefined();
    expect(listingProof(root,path,["elsewhere"],listing,false)).toBeUndefined();
  });
  it.each(["full","filtered","limited","clipped","present","error"])("observes fs.list itself, %s",async kind=>{
    const d=fresh();
    mkdirSync(join(d,"prova"));
    writeFileSync(join(d,"prova","not-relevant.txt"),"");
    const count=kind==="clipped"?190:1;
    for(let i=0;i<count;i++)writeFileSync(join(d,"prova","neighbor-name-to-test-the-real-display-limit-"+i+".py"),"");
    if(kind==="present")mkdirSync(join(d,"prova","wanted"));
    const args={path:"prova",...(kind==="filtered"?{kind:"file"}:kind==="limited"?{maxEntries:1}:{})};
    const result=await osFsListTool.run(args,{workingDir:d} as never);
    const trace=new JudgeTrace(128,["prova/wanted/file.md"]);
    const emit=(event:unknown)=>trace.observe(d,d,"worker",{type:"llm_event",event} as never,{phase:"initial",sessionId:"s-w-1"});
    emit({type:"tool_call_parsed",batchIndex:1,call:{tool:"os.fs.list",args}});
    emit({type:"tool_call_executed",batchIndex:1,result:kind==="error"?{...result,status:"error"}:result});
    const p=trace.snapshot().actions?.[0]?.listingProof;
    expect(p?.targets[0]?.state).toBe(kind==="error"?undefined:kind==="full"?"ABSENT":kind==="present"?"PRESENT":"UNKNOWN");
    expect(trace.text()).not.toContain("not-relevant");
  });
});
describe("V2.13 terminal metadata",()=>{
  it("records the E R3 labels from the middle, not the prose",()=>{
    const text="x".repeat(2111)+"\n- **Esito:** completata, **exit 0**\n- **Prima anomalia:** nessuna (nessun errore, nessun warning, nessun ripristino innescato).\n"+ "😀".repeat(1040);
    const proof=committedReply(text,"");
    expect(proof).toMatchObject({length:text.length,exact:null,withheld:true,
      sha256:createHash("sha256").update(text,"utf8").digest("hex"),
      fields:{shell:"PASS",exitCode:0,firstIssue:"NONE",ambiguous:false}});
    expect(JSON.stringify(proof)).not.toContain("nessuna");
  });
  it("preserves marker rules",()=>{
    const m="T08_DONE";
    expect(committedReply(m,m)).toMatchObject({withheld:false,exact:m,fields:null});
    expect(committedReply(m+" ",m).sha256).not.toBe(committedReply(m,m).sha256);
  });
  it.each(["EXIT=0\nEXIT=1","SHELL=FAIL\nEXIT=0","FIRST_ISSUE=NONE but false","EXIT=NaN",
    "SHELL=PASS\nEXIT=2","Prima anomalia: nessuna (invece errore)"])("ambiguous %s",s=>{
    expect(terminalFacts(s).fields).toEqual({shell:null,exitCode:null,firstIssue:null,ambiguous:true});
  });
  it.each(["~~~txt\nEXIT=0\n~~~","> EXIT=0","    EXIT=0","something EXIT=0","x".repeat(131073)])("no proof from examples %#",s=>{
    expect(terminalFacts(s).fields).toBeNull();
  });
  it("records equal repeated declarations without ambiguity",()=>{
    expect(terminalFacts("EXIT=0\nEXIT=0")).toMatchObject({fields:{exitCode:0,ambiguous:false},repeats:1});
  });
  it("only controlled literals for errors",()=>{
    expect(terminalFacts("SHELL=FAIL\r\nEXIT=2\r\nFIRST_ISSUE=REPORTED").fields).toEqual({shell:"FAIL",exitCode:2,firstIssue:"REPORTED",ambiguous:false});
    expect(JSON.stringify(terminalFacts("FIRST_ISSUE=secret-user-text"))).not.toContain("secret-user-text");
  });
});
const row:WorkerTaskResult={id:"t",title:"task",tools:{writes:1,calls:1,errors:0,byTool:{}},status:"ok",stepCount:1,durationMs:3,reply:"done"};
async function scenario(count:number, mode="normal"){
  const d=fresh();
  for(let i=0;i<count;i++)writeFileSync(join(d,"z"+i+".py"),"pass\n");
  const paths=["required.md"];
  const before=await snapshot(d,paths);
  if(mode!=="missing")writeFileSync(join(d,paths[0]!),"ok");
  if(mode==="invalid")writeFileSync(join(d,"z0.py"),"def (");
  if(mode==="changed")writeFileSync(join(d,"z0.py"),"x=1");
  const checked=await snapshot(d,paths);
  if(mode==="late")writeFileSync(join(d,"required.md"),"changed");
  const [r]=await gate(d,[{...row,instructions:"save",files:paths}],[row],before,checked,
    {findings:[],checks:[{ok:mode!=="contract",detail:"test"}]},new AbortController().signal);
  return r!.advisorReport!;
}
describe("V2.13 independent coverage",()=>{
  it.each([0,64,80,512])("declared verification with %d stable sources",async n=>{
    expect(await scenario(n)).toMatchObject({verdict:"VERIFIED",fileVerdict:"VERIFIED",
      scope:{initial:n,atChecks:n,final:n,verdict:"VERIFIED"}});
  });
  it("bounded scan is not an implicit success or a missing declared proof",async()=>{
    expect(await scenario(513)).toMatchObject({verdict:"PARTIAL",fileVerdict:"VERIFIED",
      scope:{final:512,verdict:"PARTIAL",reasons:["neighbour count limit"]}});
  });
  it("oversized scan cannot hide a missing deliverable",async()=>{
    expect(await scenario(513,"missing")).toMatchObject({fileVerdict:"FAILED",verdict:"FAILED"});
  });
  it("unannounced source changes remain visible",async()=>{
    expect(await scenario(80,"changed")).toMatchObject({fileVerdict:"VERIFIED",scope:{verdict:"PARTIAL"},verdict:"PARTIAL"});
    expect(await scenario(80,"invalid")).toMatchObject({fileVerdict:"VERIFIED",scope:{verdict:"FAILED"},verdict:"FAILED"});
  });
  it("detects post-check changes",async()=>{
    expect(await scenario(80,"late")).toMatchObject({fileVerdict:"PARTIAL",verdict:"PARTIAL"});
  });
  it("failing contract stays failed",async()=>{
    expect(await scenario(80,"contract")).toMatchObject({fileVerdict:"VERIFIED",verdict:"FAILED"});
  });
});
