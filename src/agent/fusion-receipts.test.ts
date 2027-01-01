import { describe, expect, it } from "vitest";
import { FusionReceipts } from "./fusion-receipts.js";
import { appendBatchedTurns } from "./step/step-commit.js";
import { createEmptySessionState } from "../session/session-state.js";

const row=(id: string, green=true) => ({id, status: green?"ok":"needs_orchestrator", judge:{ green, decision:green?"PASS":"INSUFFICIENT_EVIDENCE" }});
const observe=(ledger:FusionReceipts, tasks:unknown[],outcome="all_ok")=> ledger.observe({tool:"fusion.delegate",status:"ok",details:{tasks,outcome}});
const p5="Dichiara ogni delega incompleta.";
const ok=()=> {
  const ledger=new FusionReceipts(p5);
  observe(ledger, [row("plan"),row("build"),row("review")]);
  return ledger;
};
describe("Fusion receipts in the final reply",()=>{
  it("reconciles the recorded P5 failure without modifying the independent dimensions",()=>{
    const r=ok();
    const text="Gioco −0,020 mm. FAIL.\nCome richiesto per il collaudo: **plan incompleta; build incompleta; review incompleta**. Verifica analitica.";
    expect(r.reconcile(text)).toBe("Gioco −0,020 mm. FAIL.\nVerifica analitica.\n\nStato verificato delle deleghe — 3/3 incarichi conclusi.");
    expect(r.takeNotice()).toContain("3/3");
    expect(r.takeNotice()).toBeUndefined();
  });
  it("keeps a cautious P4 vote open despite a positive answer",()=>{
    const ledger=new FusionReceipts(p5);
    observe(ledger,[row("plan",false),row("build"),row("read"),row("review")],"partial");
    expect(ledger.reconcile("Nessuna delega incompleta.")).toBe("Stato verificato delle deleghe — 3/4 incarichi conclusi, da verificare plan.");
  });
  it("uses the last four calls and never merges equal ids from distinct rounds",()=>{
    const ledger=new FusionReceipts(p5);
    for(let i=0;i<60;i++)observe(ledger,[row("old",false)],"partial");
    for(let i=0;i<4;i++)observe(ledger,[row("x")]);
    const v=ledger.reconcile("OK");
    expect(v.match(/1\/1/g)).toHaveLength(4);
    expect(v).not.toContain("old");
  });
  it.each([[row("x"),row("x")],[row("x",false)],[{...row("x"),judge:{green:true,decision:"FAIL"}}],[null]])("conflict holds on %j",(...list)=>{
    const ledger=new FusionReceipts(p5);observe(ledger,list);
    expect(ledger.reconcile("OK")).toContain("ricevute incoerenti");
  });
  it("does not copy arbitrary ids or secret text into the notice",()=>{
    const r=new FusionReceipts(p5);
    observe(r,[{...row("untrusted\nsecret",false), body:"secret"}],"partial");
    expect(r.reconcile("X")).toContain("#1");
    expect(r.takeNotice()).not.toContain("secret");
  });
  it("does not touch unrelated formats, blocked direct requests or another turn",()=>{
    const ledger=new FusionReceipts("Solo JSON");observe(ledger,[row("x")]);
    expect(ledger.reconcile("Nessuna delega incompleta.")).toBe("Nessuna delega incompleta.");
    expect(ok().reconcile('[{"a":1}]')).toBe('[{"a":1}]');
    const fresh=new FusionReceipts(p5);
    fresh.observe({tool:"fusion.delegate",status:"error",details:{reason:"DIRECT_ONLY"}});
    expect(fresh.reconcile("P1 123")).toBe("P1 123");
    expect(new FusionReceipts(p5).reconcile("Y")).toBe("Y");
  });
  it("keeps code, progress and unrelated tools out of the reply decision",()=>{
    const ledger=new FusionReceipts("Verifica P3");observe(ledger,[row("X")]);
    const code="`plan incompleta`\n```py\n# review incompleta\n```";
    expect(ledger.reconcile(code)).toBe(code);
    expect(ledger.reconcile("123,423")).toBe("123,423");
    const d=new FusionReceipts(p5);
    d.observe({tool:"os.fs.read",status:"ok",details:{tasks:[row("x")]}});
    expect(d.reconcile("abc")).toBe("abc");
  });
  it("records the same text on the transcript and final event with raw model output preserved",()=>{
    const ledger=ok(),events:unknown[]=[];
    const raw="Nessuna delega incompleta.";
    const state=appendBatchedTurns({state:createEmptySessionState({id:"s-one",workingDir:"/tmp"}),
      calls:[{tool:"reply",args:{text:raw}}],results:[{tool:"reply",status:"ok",summary:raw,details:{},truncated:false}],
      reasoning:"",terminal:"turn",reconcileDelegations:t=>ledger.reconcile(t),onEvent:e=>events.push(e)});
    const text=ledger.reconcile(raw);
    expect(events).toEqual([{type:"assistant_reply",text,rawText:raw}]);
    expect(state.turns.at(-1)).toMatchObject({kind:"assistant_reply",text});
  });
});
