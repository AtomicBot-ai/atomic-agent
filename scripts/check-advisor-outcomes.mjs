// Check the exact projected Windows script, including reload and live card forms.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext, Script } from "node:vm";
import assert from "node:assert/strict";
import { project } from "./advisor-outcomes.mjs";

const dir=process.argv[2];
const load = name => {
  const b=readFileSync(join(dir,name));
  assert.throws(()=>project(name,Buffer.concat([b,Buffer.from(" ")])));
  const text=project(name,b);
  new Script(text);
  if (process.argv[3]) {
    const expected=readFileSync(join(process.argv[3],name),"utf8");
    assert.equal(text.replaceAll("2.28 Stable","2.29 RC OP4").replaceAll("2.28","2.29")
      .replaceAll("v228-stable","v229-rc-op4").replaceAll("atomic-advisor-fusion-228","atomic-advisor-fusion-229")===expected,true);
  }
  return text;
};
const source=load("renderer.js"), sum=load("turn-summary.js");
const body = name => {
  const start = source.indexOf("function "+name+"(");
  assert(start>=0);
  return source.slice(start,source.indexOf("\n}",start)+2);
};
const ctx={toolGuardHeld:()=>false,ic:x=>x};
runInNewContext(["fusionDisposition","fusionLabel","fusionFold","toolState","toolStatus"].map(body).join("\n")+"\n"+sum,ctx);
const card=(prefix,ok=false)=>({name:"fusion.delegate",k:"tool",ok,out:prefix+" example"});
const cases=[
  [card("[Fusion/VETO]"),"veto","Risposta diretta"],
  [card("[Fusion/DENIED]"),"deny","Autorizzazione negata"],
  [{...card("refused"),outcome:"denied"},"deny","Autorizzazione negata"],
  [card("[Fusion/REVIEW]",true),"review","Verifica sospesa"],
  [card("[Fusion/REVIEW]"),"review","Verifica sospesa"],
  [card("failed"),"err","1 failed"],
  [{...card("[Fusion/VETO]"),name:"os.fs.read"},"err","1 failed"],
  [card("[Fusion/VETO]",true),"ok","Used 1 tool"],
  [card("[Fusion/VETO]",null),"run","Used 1 tool"],
  [{...card("[Fusion/VETO]"),outcome:"notrun"},"skip","Used 1 tool"],
  [{...card("[Fusion/VETO]",true),forced:true},"unk","Used 1 tool"],
];
for(const [c,st,label]of cases){
  assert.equal(ctx.toolState(c),st);
  const html=ctx.turnSumHTML(ctx.fusionFold({tools:1,rows:[0],replyId:"t",failed:Number(st==="err")},[c]),false,123,{esc:String,ic:String,dur:String});
  assert(html.includes(label),html);
  assert.equal(html.includes("1 failed"),st==="err");
}
assert(ctx.fusionFold({tools:2,rows:[0,1]},[cases[0][0],cases[4][0]]).fusionLabel.includes("Verifica sospesa"));
assert(ctx.toolStatus("veto").includes("Risposta diretta"));
assert(ctx.toolStatus("review").includes("Verifica sospesa"));
console.log("Windows renderer OK:",cases.length,"scenarios, mixed fold, icons, hashes");
