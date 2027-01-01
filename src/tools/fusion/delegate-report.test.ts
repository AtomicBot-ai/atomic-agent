import { describe,it,expect } from "vitest";
import { delegateReport } from "./delegate-report.js";
import type { WorkerTaskResult } from "./worker-result.js";
import { testReview } from "./review-self-test.js";

function sample(n:number, last="FAIL", limit=32000) {
  const rows = Array.from({length:n}, (_,i)=>{
    const procedure = i===n-1 ? last : "PASS";
    const failed=procedure!=="PASS";
    return {
      id:"rev042_"+(i+1), status:failed?"failed":"ok", reply:"should never be included",
      judge:{technical:"PASS",criteria:{procedure},decision:procedure},
      advisorReport:{verdict:failed?"FAILED":"VERIFIED",integrity:"MATCH",fileVerdict:"VERIFIED",scope:{verdict:"VERIFIED"}},
    } as unknown as WorkerTaskResult;
  });
  return delegateReport(rows,{
    runId:"fr-test", outcome:last==="PASS"?"all_ok":"partial", requested:4,limit:4,peak:4,cloud:3,local:1,
    wallMs:1023,queueMs:400,slowestMs:369,buildChanges:0,reviewChanges:1,
    contract:{findings:[],checks:rows.map(r=>({task:r.id,ok:true,detail:"private"}))},
  },r=>r.judge?.decision,()=> "PASS",limit);
}
describe("Fusion supervisor view",()=>{
  it("includes every task, including U4",()=>{
    const r=sample(4,"PASS");
    expect(r.text).toContain("rev042_1,rev042_2,rev042_3,rev042_4 PASS");
    for(const text of [r.text,r.event])
      for(const field of ["runId=fr-test","outcome=all_ok","peakCloudWorkers=3","peakLocalWorkers=1","checks=4/4","wallMs=1023"])
        expect(text).toContain(field);
    expect(r.text).toContain("procedure=PASS");
    expect(r.text).toContain("integrity=MATCH");
  });
  it("distinguishes a technical pass, a failed procedure and four successful checks",()=>{
    const r=sample(4);
    expect(r.text).toContain("rev042_4 FAIL [status=failed technical=PASS procedure=FAIL judge=FAIL");
    expect(r.text).toContain("checks=4/4");
    expect(r.event).toContain("review=rev042_4");
    expect(r.text).not.toMatch(/private|should never/);
  });
  it("lists the last task first and signals incomplete coverage for a small budget",()=>{
    const r=sample(16,"INSUFFICIENT_EVIDENCE",600);
    expect(r.text).toContain("rev042_16 INSUFFICIENT_EVIDENCE");
    expect(r.text).toContain("INCOMPLETE");
  });
  it("passes the executable's offline review checks",()=>{
    expect(testReview(process.cwd())).toMatchObject({passed:true});
  });
});
