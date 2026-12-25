import { testShellArguments } from "./shell-arguments-self-test.js";
import {testTerminalContract} from "./terminal-self-test.js";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { osFsListTool } from "../os/fs/fs-list.js";
import { gate, snapshot } from "./advisor-verification.js";
import { JudgeTrace } from "./judge-evidence.js";

// Deterministic exercise of the shipped collector. No model or shell is called.
export async function testEvidence(root: string) {
  const dir = join(root, "evidence-218");
  mkdirSync(dir);
  const target = "receipt.md";
  for (let i=0;i<80;i++) writeFileSync(join(dir,"fixture"+i+".py"),"# fixture\n",{flag:"wx"});
  const before = await snapshot(dir,[target]);
  const trace = new JudgeTrace(128,[target],["fixture79.py","missing.zip"]);
  const emit = (event:unknown) => trace.observe(dir,dir,"worker",{type:"llm_event",event} as never,
    {sessionId:"s-w-evidence",phase:"initial"});
  async function listing(maxEntries:number) {
    const args = {path:".",maxEntries};
    const result = await osFsListTool.run(args,{workingDir:dir} as never);
    emit({type:"tool_call_parsed",batchIndex:0,call:{tool:"os.fs.list",args}});
    emit({type:"tool_call_executed",batchIndex:0,result});
  }
  await listing(200);
  await listing(1);
  writeFileSync(join(dir,target),"test\n",{flag:"wx"});
  await listing(200);
  const prefix="x".repeat(1550)+"\nSHELL=PASS\nEXIT=0\nFIRST_ISSUE=NONE\n";
  const reply=prefix.padEnd(3379,"z");
  emit({type:"tool_call_parsed",batchIndex:0,call:{tool:"reply",args:{}}});
  emit({type:"tool_call_executed",batchIndex:0,result:{tool:"reply",status:"ok",details:{}}});
  emit({type:"assistant_reply",text:reply});
  const actions=trace.snapshot().actions??[];
  const proof=actions[3]?.replyProof;
  const states=actions.slice(0,3).map(a=>a.listingProof?.targets[0]?.state);
  const [row]=await gate(dir,[{id:"proof",title:"t",files:[target],instructions:"save receipt"}],
    [{id:"proof",title:"t",status:"ok",stepCount:4,durationMs:0,reply,tools:{writes:0,calls:4,errors:0,byTool:{"os.fs.list":3,reply:1}}}],
    before,undefined,undefined,new AbortController().signal);
  const audit=row?.advisorReport;
  const terminal=await testTerminalContract(root);
  const prerequisites=actions.slice(0,3).map(a=>a.listingProof?.prerequisites);
  const shellArguments = testShellArguments(root);
  const checks={
    shellArguments: shellArguments.passed,
    prerequisites:prerequisites[0]?.[0]?.state==="PRESENT" && prerequisites[0]?.[0]?.kind==="file" &&
      prerequisites[0]?.[1]?.state==="ABSENT" && prerequisites[1]?.[1]?.state==="UNKNOWN",
    terminal:terminal.passed,
    listing:states.join(",")==="ABSENT,UNKNOWN,PRESENT",
    privacy:!trace.text().includes("fixture0.py") && !trace.text().includes("xxxxxx"),
    reply:proof?.sha256===createHash("sha256").update(reply).digest("hex") && proof.length===3379 &&
      proof.withheld && proof.fields?.shell==="PASS" && proof.fields.exitCode===0 && proof.fields.firstIssue==="NONE",
    scope:audit?.scope?.initial===80 && audit.scope.final===80 && audit.scope.verdict==="VERIFIED" &&
      audit.fileVerdict==="VERIFIED" && audit.verdict==="VERIFIED",
  };
  return {version:"2.18",fixture:"synthetic events, real fs.list and gate",checks,states,proof,prerequisites,
    scope:audit?.scope,terminal,shellArguments,passed:Object.values(checks).every(Boolean)};
}
