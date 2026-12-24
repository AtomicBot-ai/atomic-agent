import {describe,expect,it} from "vitest";
import {checkRoot,combinedTools,misplaced,readBudget,validPin} from "./delivery.js";
import {parseDelegateArgs} from "./delegate-args.js";
import type {DelegateTask} from "./delegate-args.js";
import {basename} from "node:path";
const dir=process.cwd();
const task:DelegateTask={id:"batch",title:"test",instructions:"check",files:["src/a.md"],outputRoot:"src"};
describe("V2.11 delivery",()=>{
  it("pins workspace and project",async()=>{
    expect(await checkRoot(dir,{...task,workspaceName:basename(dir)})).toBeUndefined();
    expect(await checkRoot(dir,{...task,workspaceName:"mismatch"})).toContain("OUTPUT_PATH_MISMATCH");
  });
  it("rejects a project with an omitted prefix before dispatch",async()=>{
    expect(await checkRoot(dir,{...task,files:["a.md"]})).toContain("OUTPUT_PATH_MISMATCH");
  });
  it("rejects a missing project",async()=>{
    expect(await checkRoot(dir,{...task,outputRoot:"absent999",files:["absent999/a.md"]})).toContain("OUTPUT_PATH_MISMATCH");
  });
  it.each([".","..","../a","a/b","C:","a\\b","x.", ""," x"])("rejects invalid pin %s",p=>{
    expect(validPin(p)).toBe(false);
    expect(parseDelegateArgs({tasks:[{...task,outputRoot:p}]}).ok).toBe(false);
  });
  it("detects shifted roots in either direction without guessing at file names",()=>{
    const a="outputs/test/a.md", b="sample-project/"+a;
    expect(misplaced(dir,[a],[a],[b])).toContain("OUTPUT_PATH_MISMATCH");
    expect(misplaced(dir,[b],[b],[a])).toContain("OUTPUT_PATH_MISMATCH");
    expect(misplaced(dir,[a],[a,b],[b])).toBeUndefined();
    expect(misplaced(dir,[a],[a],["wrong/a.md"])).toBeUndefined();
    expect(misplaced(dir,[a],[a],["../"+a])).toBeUndefined();
  });
  it("does not mutate the before counts",()=>{
    const x={calls:3,writes:1,errors:1,byTool:{write:1,read:2}};
    expect(combinedTools(x,{calls:2,writes:0,errors:0,byTool:{read:1,reply:1}})).toEqual({calls:5,writes:1,errors:1,byTool:{write:1,read:3,reply:1}});
    expect(x.byTool.read).toBe(2);
  });
  it("keeps explicit overrides and disables",()=>{
    expect(readBudget(24,undefined,true)).toBe(32);
    expect(readBudget(24,40,false)).toBe(24);
    expect(readBudget(24,40,true)).toBe(40);
    expect(readBudget(0,40,true)).toBe(0);
    expect(readBudget(24,0,true)).toBe(0);
    expect(readBudget(50,undefined,true)).toBe(50);
  });
});
