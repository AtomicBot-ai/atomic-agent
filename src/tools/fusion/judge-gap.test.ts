import { mkdtempSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it,expect } from "vitest";
import { d1Why,replayReview,testJudgeGap } from "./judge-gap-self-test.js";
const folder=()=>mkdtempSync(join(tmpdir(),"judge225-"));
const dir=folder();
writeFileSync(join(dir,"d1-bis.txt"),"PARERE=PROVA\nindependent mock");
it("runs the packaged D1 regression through judgeTask",async()=>{
  expect(await testJudgeGap(folder())).toMatchObject({passed:true});
});
it.each([d1Why,"all read, not truncated","no truncation","no clipping","all pages untruncated","senza troncamento","lettura non troncata","not clipped","truncated: false","all read in full"])("complete %s",async why=>{
  const v=await replayReview(dir,why);
  expect(v.decision).toBe("PASS");
  expect(v.items.find(i=>i.id==="a4")).toMatchObject({rawVerdict:"PASS",decision:"PASS",decisionSource:"MODEL"});
});
it.each(["file truncated","file clipped","file troncato","lettura troncata","risposta troncata","testo troncato","senza troncamento ma non verificabile","without truncation but the reply was clipped","not truncated but insufficient evidence","truncated: true","not truncated; cannot verify the write","[... clipped ...]","troncamento","not only truncated","no truncation; source not shown"])("gap %s",async why=>{
 const v=await replayReview(dir,why);
 expect(v.decision).toBe("INSUFFICIENT_EVIDENCE");
 expect(v.rounds?.[0]?.[1]).toMatchObject({rawVerdict:"PASS",decision:"INSUFFICIENT_EVIDENCE",decisionSource:"EVIDENCE_GAP"});
});
it.each(["short","missing","omitted","clipped","mismatch","conflict","terminal"])("does not override %s",async k=>{
 const v=await replayReview(dir,d1Why,{[k]:true});
 expect(v.decision).not.toBe("PASS");
 expect(v.items.find(i=>i.id==="a4")?.rawVerdict).toBe("PASS");
});
it.each(["PARTIAL","INSUFFICIENT_EVIDENCE","FAIL","bad-token-not-for-logs"])("does not upgrade %s",async raw=>{
 const v=await replayReview(dir,d1Why,{raw});
 expect(v.decision).not.toBe("PASS");
 expect(v.items.find(i=>i.id==="a4")?.rawVerdict).toBe(raw.startsWith("bad")?null:raw);
 expect(JSON.stringify(v)).not.toContain("bad-token-not-for-logs");
});
it("keeps the first decision and the separate retry",async()=>{
 const v=await replayReview(dir,"clipped",{second:d1Why});
 expect(v.rounds).toHaveLength(2);
 expect(v.rounds?.[0]?.[1]).toMatchObject({rawVerdict:"PASS",decision:"INSUFFICIENT_EVIDENCE",decisionSource:"EVIDENCE_GAP"});
 expect(v.rounds?.[1]?.[0]).toMatchObject({rawVerdict:"PASS",decision:"PASS",decisionSource:"MODEL"});
 expect(v.items.find(i=>i.id==="a3")?.rawVerdict).toBe("PASS");
});
