import {describe,expect,it} from "vitest";
import {terminalFacts} from "./receipt-parser.js";
import {committedReply} from "./session-evidence.js";
import {checkTerminal} from "./terminal-contract.js";
import type {ExecutionEvidence} from "./judge-evidence.js";

const header="SHELL=PASS\nEXIT=0\nFIRST_ISSUE=NONE";
const parse=(s:string)=>terminalFacts(header+"\n"+s);
const ok={shell:"PASS",exitCode:0,firstIssue:"NONE",ambiguous:false};
function execution(text:string){
  const sid={phase:"initial",sessionId:"s",status:"ok"};
  return {terminalCalls:1,shellCalls:1,finalReplyMatch:true,
    shells:[{actionId:"E2",exitCode:0,timedOut:false}],
    actions:[{...sid,id:"E2",tool:"os.shell.run"},
      {...sid,id:"E3",terminal:true,tool:"reply",replyProof:committedReply(text,"")}]} as unknown as ExecutionEvidence;
}
describe("V2.17 authoritative shell header",()=>{
  it.each(["EXIT=0 (18/18 file verificati)","EXIT=0. Riscontro completato 18/18.",
    "EXIT=0. Verifiche 100%.","EXIT=0. Commit controllato (file 18).",
    "Controllo completato (exit 0).","Esito shell: completamento regolare (exit 0).",
    "Dettaglio exit: completamento regolare","Nota sul campo exit: assenza di errori.",
    "Controllo: exit=0).", "Verifica eseguita [exit 0].","Risultato (exit 0). Controllati 18/18.",
    "EXIT=0. Tutti i 18/18 file sono verificati.","EXIT=0 (riscontro delle impronte 127/127).",
    "Esito shell: riscontro eseguito. Codice di uscita: 0.","EXIT=0. Durata 2.5 s.",
    "EXIT=0. Avanzamento 100% (18/18)."])("narrative %s",line=>{
    expect(parse(line)).toMatchObject({fields:ok,headerFields:ok,diagnostic:null,diagnostics:[]});
    const reply=header+"\n"+line;
    expect(checkTerminal(reply,execution(reply))).toMatchObject({decision:"PASS",code:"MATCH"});
  });
  it.each(["Nota: exit 0 oppure 2","EXIT=0. Oppure 2","EXIT=0.5","EXIT=0, 2","EXIT=0 o 1",
    "EXIT=0 (0/2)","EXIT=0 (2)","EXIT=0 (forse 1)","EXIT=0. Codice alternativo 2","EXIT=0 / 2",
    "Dettaglio exit: forse 2","Dettaglio exit: due","Dettaglio exit: errore","Nota: exit=abc",
    "exit: errore", "Nota: exit: ???","EXIT=0 e poi 2","EXIT=0 o forse 2","Nota: exit 0 o 2",
    "EXIT=0. Tentativo con exit 0 oppure 2","EXIT=0 (18/18) oppure 2",
    "Nota: exit: risultato 2","EXIT=0. Possibile altro codice 1"])("uncertain %s",line=>{
    const reply=header+"\n"+line;
    expect(checkTerminal(reply,execution(reply))).toMatchObject({decision:"INSUFFICIENT_EVIDENCE",code:"AMBIGUOUS"});
  });
  it.each(["Dettaglio exit: completamento regolare (exit 2).","Verifica (exit 2).","EXIT=0. Confermo exit_code: 3.",
    "Nota: EXIT=2","EXIT=0 (18/18). Esito shell: FAIL","EXIT=0. FIRST_ISSUE=REPORTED",
    "Nota: codice di uscita: -1","Exit: 2","EXIT=0. Riscontro (exit 2).","SHELL=FAIL"])("conflict %s",line=>{
    const reply=header+"\n"+line;
    expect(checkTerminal(reply,execution(reply))).toMatchObject({decision:"FAIL",code:"CONFLICT"});
  });
  it("collects all distinct issues in order, even after a conflict",()=>{
    const reply=header+"\r\nEXIT=abc sensitive\r\nEXIT=0 oppure 1\r\nEXIT=2\r\nFIRST_ISSUE=REPORTED\r\nSHELL=??";
    const ex=execution(reply);
    const p=ex.actions!.at(-1)!.replyProof!;
    const expected=[
      {line:4,field:"exitCode",reason:"INVALID_VALUE"},{line:5,field:"exitCode",reason:"AMBIGUOUS_EXIT"},
      {line:6,field:"exitCode",reason:"CONFLICT"},{line:7,field:"firstIssue",reason:"CONFLICT"},
      {line:8,field:"shell",reason:"INVALID_VALUE"}];
    expect(p).toMatchObject({headerFields:ok,diagnostics:expected,diagnostic:expected[2]});
    expect(checkTerminal(reply,ex)).toMatchObject({decision:"FAIL",diagnostics:expected,diagnostic:expected[2]});
    expect(JSON.stringify(p)).not.toContain("sensitive");
    Object.assign(p,{diagnostics:expected.slice(1)});
    expect(checkTerminal(reply,ex).code).toBe("FIELD_PROOF_MISMATCH");
  });
  it("checks the header even when its description is ambiguous",()=>{
    const r="SHELL=FAIL\nEXIT=2\nFIRST_ISSUE=REPORTED\nEXIT=2 o 1";
    expect(checkTerminal(r,execution(r))).toMatchObject({decision:"FAIL",code:"EXIT_MISMATCH"});
  });
  it("rejects replaced header evidence",()=>{
    const ex=execution(header);
    Object.assign(ex.actions!.at(-1)!.replyProof!,{headerFields:{...ok,exitCode:1}});
    expect(checkTerminal(header,ex).code).toBe("FIELD_PROOF_MISMATCH");
  });
  it("does not grant authority to late narrative",()=>{
    const text="SHELL=PASS\nNote\nFIRST_ISSUE=NONE\nEXIT=0";
    expect(terminalFacts(text).headerFields).toBeNull();
    expect(checkTerminal(text,execution(text)).decision).not.toBe("PASS");
  });
});
