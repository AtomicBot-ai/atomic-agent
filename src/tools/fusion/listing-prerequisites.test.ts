import {resolve} from "node:path";
import {describe,expect,it} from "vitest";
import {parseDelegateArgs} from "./delegate-args.js";
import {checkListings} from "./listing-prerequisites.js";
import {listingProof} from "./procedure-proof.js";

const root=resolve("workspace");
const paths=["out/kit","out/final.zip"];
const files=["out/result/log.txt"];
const valid={path:resolve(root,"out"),total:3,matched:3,shown:3,
  filter:{pattern:null,kind:null,extensions:null},
  entries:[{name:"kit",kind:"dir"},{name:"final.zip",kind:"file"},{name:"unrelated",kind:"file"}]};
function parse(listingPrerequisites:unknown){
  return parseDelegateArgs({tasks:[{id:"sample",instructions:"List and check",files,listingPrerequisites}]});
}
function action(details:Record<string,unknown>=valid,clip=false){
  return {id:"E1",tool:"os.fs.list",phase:"initial",sessionId:"initial-id",status:"ok",path:"out",
    listingProof:listingProof(root,"out",files,details,clip,paths)!};
}
function check(...actions:ReturnType<typeof action>[]){
  return checkListings(paths,{actions,omitted:false});
}
describe("listingPrerequisites",()=>{
  it("parses explicit input without changing outputs",()=>{
    expect(parse(paths)).toMatchObject({ok:true,tasks:[{files,listingPrerequisites:paths}]});
    expect(listingProof(root,"out",files,valid,false)).not.toHaveProperty("prerequisites");
    expect(listingProof(root,".",[],valid,false,paths)).toBeUndefined();
  });
  it.each([null,[],[1],[""],["out/kit","out/KIT"],["out/result"],files,["out/result/log.txt/sub"],
    ["x/../y"],["x/./y"],["/abs"],["C:/abs"],["a\\b"],["out/.env"],["z/*.zip"],["prn.zip"],["x/password"],
    ["config.json"],["abc."],["a".repeat(181)],Array.from({length:13},(_,i)=>"f"+i)].map(value=>({value})))(
    "rejects invalid or overlapping declaration %#",({value})=>expect(parse(value).ok).toBe(false));
  it("separates input kind and output absence without disclosing siblings",()=>{
    const a=action();
    expect(a.listingProof).toMatchObject({complete:true,targets:[{name:"result",state:"ABSENT"}],
      prerequisites:[{name:"kit",state:"PRESENT",kind:"dir"},{name:"final.zip",state:"PRESENT",kind:"file"}]});
    expect(JSON.stringify(a)).not.toContain("unrelated");
    expect(check(a)).toEqual({decision:"PASS",code:"MATCH",actionIds:["E1"]});
  });
  it("fails on a proved absence, even if a later listing includes the file",()=>{
    const a=action({...valid,entries:[...valid.entries.slice(0,1),{name:"other",kind:"dir"},valid.entries[2]]});
    expect(check(a,action())).toMatchObject({decision:"FAIL",code:"ABSENT"});
  });
  it("accepts prerequisites for a directory with no declared output",()=>{
    expect(listingProof(root,"out",[],valid,false,paths)?.prerequisites).toHaveLength(2);
  });
  it("never asserts absence on a filtered or incomplete listing",()=>{
    for(const a of [action({...valid,total:4,matched:4}),action(valid,true),
      action({...valid,filter:{...valid.filter,kind:"file"}}),action({...valid,path:root}),
      action({...valid,entries:[...valid.entries.slice(0,2),valid.entries[0]]})]){
      expect(check(a).decision).toBe("INSUFFICIENT_EVIDENCE");
      expect(a.listingProof.targets[0]?.state).toBe("UNKNOWN");
    }
  });
  it("rejects untyped observations and late or omitted actions",()=>{
    const a=action();
    expect(checkListings(paths,{actions:[a],omitted:true}).decision).toBe("INSUFFICIENT_EVIDENCE");
    for(const row of [{...a,phase:"resume"},{...a,status:"error"},{...a,path:"elsewhere"},
      action({...valid,entries:[{name:"kit"},...valid.entries.slice(1)]})])
      expect(check(row).decision).toBe("INSUFFICIENT_EVIDENCE");
    expect(check({...a,tool:"os.shell.run"},a).decision).toBe("INSUFFICIENT_EVIDENCE");
  });
});
