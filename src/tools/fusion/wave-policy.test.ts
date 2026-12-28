import {it,expect} from "vitest";
import {deriveListings,receiptOnly,scheduleWave,verdicts} from "./wave-policy.js";
import type {DelegateTask} from "./delegate-args.js";
import type {WorkerTaskResult} from "./worker-result.js";
const instructions="[ATOMIC_SHELL_RECEIPT_V1] [ATOMIC_RECEIPT_ONLY]";
const a="producer_v220_001", b="consumer_v220_001";
const path=(id:string)=>"demo/out/"+id;
const file=(id:string)=>path(id)+"/result.json";
const task=(id:string):DelegateTask=>({id,title:id,instructions,files:[file(id)],listingPrerequisites:["demo/out/kit"]});
const contract={provides:[{task:a,name:file(a),kind:"file" as const}],requires:[{task:b,name:file(a)}]};
it("adds exactly the right prerequisite even on repeated processing",()=>{
  const rows=[task(a),task(b)];
  deriveListings(rows,contract);
  deriveListings(rows,contract);
  expect(rows[1]!.listingPrerequisites).toEqual(["demo/out/kit",path(a)]);
  expect(rows[0]!.listingPrerequisites).toHaveLength(1);
});
it("refuses the stale producer listing before starting",()=>{
  expect(()=>deriveListings([task(a),{...task(b),listingPrerequisites:[path("producer_v218_001")]}],contract)).toThrow(/conflicts/);
});
it("enforces the listing cap",()=>{
  expect(()=>deriveListings([task(a),{...task(b),listingPrerequisites:Array.from({length:12},(_,i)=>path("k"+i))}],contract)).toThrow(/excessive/);
});
it("leaves a regular task and undeclared outputs alone",()=>{
  const rows=[task(a),{...task(b),instructions:"[ATOMIC_RECEIPT_ONLY]"}];
  expect(receiptOnly(rows[1]!)).toBe(false);
  deriveListings(rows,contract);
  expect(rows[1]!.listingPrerequisites).toHaveLength(1);
  rows[1]!.instructions=instructions;
  rows[0]!.files=["demo/misc"];
  deriveListings(rows,contract);
  expect(rows[1]!.listingPrerequisites).toHaveLength(1);
});
it("excludes queue and failed samples without changing source order",()=>{
  const prior=new Map([["q",{id:"q",status:"ok",durationMs:801,queueWaitMs:200} as WorkerTaskResult],
    ["failure",{id:"failure",status:"failed",durationMs:9000} as WorkerTaskResult]]);
  const rows=[task(a),task(b)];
  const plan=scheduleWave(rows,id=>id==="q"||id===b?"local":"cloud",prior,id=>id===b,20);
  expect(plan.map(r=>[r.id,r.typicalMs])).toEqual([[b,601],[a,0]]);
  expect(rows[0]?.id).toBe(a);
});
it("uses local speed, stable ties and explicit estimates",()=>{
  const plan=scheduleWave([task(a),{...task(b),outputTokens:20},task("c")],id=>id,new Map(),()=>true,10);
  expect(plan[0]?.localEstimateMs).toBe(2000);
  expect(plan.map(r=>r.id)).toEqual([b,a,"c"]);
});
it("keeps a successful task separate from failed siblings",()=>{
  const rows=[{id:a,status:"ok",judge:{technical:"PASS",criteria:{procedure:"PASS"},decision:"PASS"},advisorReport:{verdict:"VERIFIED"}},
    {id:b,status:"failed",judge:{technical:"PASS",criteria:{procedure:"FAIL"},decision:"FAIL"},advisorReport:{verdict:"FAILED",fileVerdict:"VERIFIED"}}] as unknown as WorkerTaskResult[];
  expect(verdicts(rows)).toMatchObject([{id:a,procedure:"PASS",disk:"VERIFIED"},{id:b,technical:"PASS",procedure:"FAIL",disk:"FAILED",files:"VERIFIED"}]);
});
