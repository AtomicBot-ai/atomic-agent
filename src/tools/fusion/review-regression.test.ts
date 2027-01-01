import { describe, it, expect } from "vitest";
import { renderWorkerBrief } from "./worker-prompt.js";
import { parseDelegateArgs } from "./delegate-args.js";
import { observeShellFixture } from "./shell-arguments-self-test.js";
import { resolve } from "node:path";

const task = {
  id: "c4", title: "Test coverage",
  instructions: "[ATOMIC_NO_RETRY] E3 subito reply con la sola prima riga del rapporto.",
  files: ["report.md"],
};
const checks = [{ task:task.id, kind:"command" as const, cmd:"python.exe", args:["-I","-S","-B","Visto.py"] }];
const brief = (id?: string) => renderWorkerBrief(task, {
  workingDir: "/repo", contract: { checks, ...(id ? {provides:[{task:id,kind:"file",name:"result.md"}]} : {}) },
});
describe("bounded review contract", () => {
  it("does not mandate a second line for a checks-only reviewer", () => {
    expect(brief()).not.toContain("PROVIDED:");
    expect(brief()).toContain(task.instructions);
  });
  it("does not ask a consumer to report another producer's files", () => {
    expect(brief("c2")).not.toContain("PROVIDED:");
  });
  it("still asks the actual producer for its list", () => {
    expect(brief("c4")).toContain("PROVIDED:");
  });
  it("respects explicitly requested text even for a checks-only review", () => {
    const txt = "PARERE=HOLD\nPROVIDED: file, report.md, report.md";
    const b = renderWorkerBrief({...task, instructions:txt}, {workingDir:"/repo",contract:{checks}});
    expect(b).toContain(txt);
    expect(b.match(/PROVIDED:/g)).toHaveLength(1);
  });
  it.each(["gi\u0000e0 verificata", "bad\ud800", "bad\udfff"])("rejects malformed text before dispatch %#", instructions => {
    const raw=[{...task,instructions}];
    for(const tasks of [raw,JSON.stringify(raw)]) {
      const result=parseDelegateArgs({tasks});
      expect(result.ok).toBe(false);
      if(!result.ok) expect(result.error).toContain("tasks[0]");
    }
  });
  it("rejects malformed arguments in a command check",()=>{
    const contract={checks:[{...checks[0],args:["x\u0000y"]}]};
    for (const raw of [contract,JSON.stringify(contract)]) {
      expect(parseDelegateArgs({tasks:[task],contract:raw}).ok).toBe(false);
    }
  });
  it("keeps literal escapes, accents, tabs, line breaks and paired surrogates",()=>{
    const instructions="già\tvalida\n📝 \\u0000";
    expect(parseDelegateArgs({tasks:[{...task,instructions}]})).toMatchObject({ok:true,tasks:[{instructions}]});
  });
  it("makes absent and filtered shell evidence distinguishable without disclosure",()=>{
    const root=resolve("fixture");
    const exec={shell:false,cwd:root,cmd:"python.exe",exitCode:0,timedOut:false};
    const observed=(d:Record<string,unknown>)=>observeShellFixture(root,{...exec,...d});
    expect(observed({}).shell).toMatchObject({args:null,omissions:{args:"MISSING"}});
    expect(observed({args:null}).shell).toMatchObject({args:null,omissions:{args:"NULL"}});
    expect(observed({args:"-I"}).shell).toMatchObject({args:null,omissions:{args:"INVALID_TYPE"}});
    const result=observed({cmd:"private-command",args:["sensitive-value"]});
    expect(result.shell).toMatchObject({cmd:null,args:null,omissions:{cmd:"FILTERED",args:"FILTERED"}});
    expect(result.text).not.toContain("sensitive-value");
    expect(result.text).not.toContain("private-command");
    expect(observed({shell:true,args:[]}).shell).toMatchObject({omissions:{cmd:"NOT_DIRECT",args:"NOT_DIRECT"}});
    expect(observed({args:["--version"]}).shell).not.toHaveProperty("omissions");
  });
});
