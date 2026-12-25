import {describe,it,expect} from "vitest";
import {tmpdir} from "node:os";
import {JudgeTrace} from "./judge-evidence.js";
import {RESUME_SIGNAL,OUTPUT_SIGNAL,startSignal,committedReply,readArguments,type LegInfo} from "./session-evidence.js";

const instructions="Use CODE_A_PARTIAL for the first session; use CODE_A_COMPLETE after return.";
const meta:LegInfo={phase:"initial",sessionId:"s-w-a",provider:"local-provider",model:"model-a",signal:"output-list",instructions};
const resumed:LegInfo={...meta,sessionId:"s-w-b",phase:"resume",signal:"worker-return"};
function send(t:JudgeTrace,m:LegInfo,event:unknown){
  t.observe(tmpdir(),tmpdir(),"worker",{type:"llm_event",event} as never,m);
}
function action(t:JudgeTrace,m:LegInfo,tool:string,args:Record<string,unknown>,error=false,progressNote=false){
  send(t,m,{type:"tool_call_parsed",batchIndex:0,call:{tool,args}});
  send(t,m,{type:"tool_call_executed",batchIndex:0,result:{tool,status:error?"error":"ok",
    summary:error?"ENOENT":"do not persist",details:{progressNote}}});
}
describe("Session evidence V2.9",()=>{
  it("uses only the actual trailing signal in the corresponding phase",()=>{
    const initial=RESUME_SIGNAL+"\n"+OUTPUT_SIGNAL+'["a"]';
    expect(startSignal("initial",initial,["a"])).toBe("output-list");
    expect(startSignal("initial",initial,["b"])).toBe("none");
    expect(startSignal("resume",initial)).toBe("none");
    expect(startSignal("resume","brief\n"+RESUME_SIGNAL)).toBe("worker-return");
    expect(startSignal("initial","brief\n"+RESUME_SIGNAL,["a"])).toBe("none");
  });
  it("maps committed responses to the correct legs even after a reset of the worker collector",()=>{
    const t=new JudgeTrace();
    for(const [m,text] of [[meta,"CODE_A_PARTIAL"],[resumed,"CODE_A_COMPLETE"]] as const){
      send(t,m,{type:"llm_completed",completion:{modelId:"model-a"}});
      action(t,m,"reply",{text:"not proof"});
      send(t,m,{type:"assistant_reply",text});
    }
    const proof=t.snapshot();
    expect(proof.actions?.map(a=>a.replyProof?.exact)).toEqual(["CODE_A_PARTIAL","CODE_A_COMPLETE"]);
    expect(proof.sessions?.map(s=>s.signalText)).toEqual(["Required output files:",RESUME_SIGNAL]);
    expect(proof.sessions?.[1]).toMatchObject({provider:"local-provider",model:"model-a",observedModels:["model-a"]});
    expect(t.text()).not.toContain("not proof");
    t.retry();
    expect(t.snapshot().sessions).toEqual([]);
    expect(proof.sessions).toHaveLength(2);
  });
  it.each([" CODE_A_PARTIAL","CODE_A_PARTIAL ","CODE_A_PARTIAL\n","CODE_A_PARTIAL. More","OTHER_COMPLETE","CODE_A_PARTIAL\nAPI_KEY=private","abcd","SECRET_OK","TOKEN_DONE"])("withholds unverified status '%s'",text=>{
    expect(committedReply(text,instructions+" SECRET_OK TOKEN_DONE")).toMatchObject({exact:null,length:text.length,withheld:true,sha256:expect.stringMatching(/^[0-9a-f]{64}$/)});
  });
  it("does not promote a progress note, a denied reply, or another session",()=>{
    const t=new JudgeTrace();
    action(t,meta,"reply",{},false,true);
    send(t,meta,{type:"assistant_reply",text:"CODE_A_PARTIAL",progressNote:true});
    action(t,meta,"reply",{},true);
    send(t,meta,{type:"assistant_reply",text:"CODE_A_PARTIAL"});
    action(t,meta,"reply",{});
    send(t,resumed,{type:"assistant_reply",text:"CODE_A_COMPLETE"});
    expect(t.snapshot().actions?.every(a=>a.replyProof===undefined)).toBe(true);
  });
  it("holds the complete bounded read arguments and compares ranges",()=>{
    const t=new JudgeTrace();
    const args={path:"output/one.txt",offset:1,limit:10,lineNumbers:false,maxBytes:100};
    action(t,meta,"os.fs.read",args,true);
    action(t,meta,"os.fs.read",{...args,limit:11});
    expect(t.snapshot().actions?.[0]?.classification).toBe("blocking");
    action(t,meta,"os.fs.read",args);
    expect(t.snapshot().actions?.[0]).toMatchObject({readArgs:args,classification:"recovered",resolvedBy:"E3"});
    expect(t.text()).toContain('readArgs={"path":"output/one.txt"');
  });
  it.each([{authorization:"private"},{offset:0.1},{maxBytes:"private"},{lineNumbers:"false"},{limit:NaN}])("withholds unexpected argument %#",extra=>{
    expect(readArguments({path:"x",...extra},"x")).toBeNull();
  });
  it("does not expose inputs from outside or write bodies",()=>{
    const t=new JudgeTrace();
    action(t,meta,"os.fs.read",{path:"../private"});
    action(t,meta,"os.fs.write",{path:"x",content:"private"});
    expect(t.snapshot().actions?.[0]?.readArgs).toBeNull();
    expect(JSON.stringify(t.snapshot())+t.text()).not.toContain("private");
  });
  it("distinguishes missing and conflicting completion identities",()=>{
    const t=new JudgeTrace();
    for(const modelId of [null,"model-b","model-a","model-b","https://private"])
      send(t,meta,{type:"llm_completed",completion:{modelId}});
    expect(t.snapshot().sessions?.[0]).toMatchObject({model:"model-a",completions:5,observedModels:["model-b","model-a"],missingModelIds:2});
  });
  it("bounds and isolates snapshots",()=>{
    const t=new JudgeTrace();
    for(let i=0;i<20;i++)action(t,{...meta,sessionId:"s-"+i},"os.fs.read",{path:"a"});
    const snap=t.snapshot();
    expect(snap.sessionsOmitted).toBe(true);
    expect(snap.sessions).toHaveLength(16);
    snap.actions![0]!.readArgs!.path="changed";
    expect(t.text()).not.toContain("changed");
  });
});
