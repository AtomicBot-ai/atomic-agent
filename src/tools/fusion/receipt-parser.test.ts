import {describe,expect,it} from "vitest";
import {terminalFacts} from "./procedure-proof.js";
import {checkTerminal} from "./terminal-contract.js";
import {committedReply} from "./session-evidence.js";
import type {ExecutionEvidence} from "./judge-evidence.js";

const header="SHELL=PASS\nEXIT=0\nFIRST_ISSUE=NONE";
const inspect=(line:string)=>terminalFacts(header+"\n"+line);
const ok={shell:"PASS",exitCode:0,firstIssue:"NONE",ambiguous:false};
describe("V2.16 receipt and subsequent explanations",()=>{
  it("recreates the shape of the T09 evidence with synthetic text",()=>{
    const lines=Array<string>(25).fill(".");
    lines.splice(0,4,...header.split("\n"),"Esito shell: riscontro offline del risultato esistente.");
    lines[14]="- **EXIT** = "+"0 (verificati 18 file e 127 digest) ".padEnd(193,"x");
    lines[24]+="a".repeat(2282-lines.join("\n").length);
    const r=committedReply(lines.join("\n"),"");
    expect(r).toMatchObject({length:2282,layout:"header",fields:ok,fieldIssue:null,diagnostic:null,repeats:1,descriptions:2});
    expect(JSON.stringify(r)).not.toContain("verificati");
  });
  it.each(["EXIT=0 (nessuna eccezione)","exit_code: 0, codice del processo verificato.",
    "- **Exit code:** 0 — 18 file controllati e 127 digest verificati","EXIT=0 | 10 modificati e 8 nuovi",
    "EXIT=0. Archivio demo verificato.","codice di uscita: 0 (18/18 file)","EXIT=0 - controllato su 2 copie",
    "EXIT=0; concluso con successo","EXIT=0 con exit code 0 e nessun errore",
    "EXIT=0 | SHELL=PASS | FIRST_ISSUE=NONE","EXIT=0 (V1.2 e SHA-256 verificati)","EXIT=0 (PASS)","EXIT=0 (0 errori)",
    "Esito shell: prova di 18 file con EXIT=0","~~~\nEXIT=2\n~~~","Testo descrittivo privo di etichette"])("valid %s",line=>{
      expect(inspect(line)).toMatchObject({fields:ok,diagnostic:null});
  });
  it.each(["EXIT=0 e poi 2","EXIT=0 oppure 1","EXIT=0 / 2","EXIT=0 (o 2)","EXIT=0.5",
    "EXIT=0x2","EXIT=0,2","EXIT=0 2","EXIT=0 e 1","EXIT=0 oppure due","EXIT=0 ?",
    "EXIT=00 incerto","EXIT=0 (2)","EXIT=0 -1","EXIT=0 | 2","EXIT=0: 2","EXIT=0 o forse 2",
    "EXIT=0, 2","EXIT=0..2","EXIT=0; exit=???","EXIT=0 or 1","EXIT=0 (0/2)",
    "EXIT=0, non confermato","EXIT=0?","EXIT=0 | forse","EXIT=0 - senza conferma","EXIT=0 (alternativa 1)",
    "EXIT=0 o due","EXIT=0 e poi uno","Nota: EXIT=0 oppure 1","Esito shell: confermo exit code 0 o 2",
    "EXIT=0 | 0.1","EXIT=0\n- **EXIT**: errore","EXIT=0,5 secondi","EXIT=0 ±1"])("rejects ambiguous %s",line=>{
      expect(inspect(line)).toMatchObject({fieldIssue:"INVALID",fields:{ambiguous:true},diagnostic:{field:"exitCode"}});
  });
  it.each(["EXIT=2 (errore)","EXIT=0 e poi exit 2","EXIT=0 | EXIT=1","EXIT=0 | FIRST_ISSUE=REPORTED",
    "EXIT=0 | SHELL=FAIL","Esito shell: operazione FAIL","Nota: EXIT=2","- **Exit code:** -1 dopo il controllo",
    "EXIT=0 (codice di uscita: 1)","EXIT=0 (FAIL)","EXIT=0 (primo controllo), exit_code=2",
    "EXIT=0 (misura), prima anomalia: presente","EXIT=0 | esito shell: fallita","Esito shell: calcolo con EXIT=1",
    "EXIT=0 oppure EXIT=1","EXIT=0 (esito: FAIL)","EXIT=0. Codice di uscita = 1"])("refuses contradictions %s",line=>{
      expect(inspect(line)).toMatchObject({fieldIssue:"CONFLICT",fields:{ambiguous:true},diagnostic:{line:4,reason:"CONFLICT"}});
  });
  it("never retains the free-text payload in diagnostics",()=>{
    const r=inspect("nota\r\nEXIT=0 e poi 2 confidential-info");
    expect(r).toMatchObject({diagnostic:{line:5,field:"exitCode",reason:"AMBIGUOUS_EXIT"}});
    expect(JSON.stringify(r)).not.toContain("confidential");
  });
  it("does not satisfy missing fields with prose",()=>{
    expect(terminalFacts("SHELL=PASS\nFIRST_ISSUE=NONE\nEXIT=0 spiegazione").fields?.ambiguous).toBe(true);
  });
  it("cannot backfill a missing header with a late field",()=>{
    expect(terminalFacts("SHELL=PASS\nEXIT=0\nNote\nFIRST_ISSUE=NONE").layout).not.toBe("header");
  });
  it("binds the diagnostic to the reply",()=>{
    const reply=header+"\nEXIT=0 e poi 1";
    const proof=committedReply(reply,"");
    const ex={terminalCalls:1,finalReplyMatch:true,actions:[{terminal:true,tool:"reply",status:"ok",id:"E3",replyProof:proof}]} as unknown as ExecutionEvidence;
    expect(checkTerminal(reply,ex)).toMatchObject({decision:"INSUFFICIENT_EVIDENCE",code:"AMBIGUOUS",diagnostic:{line:4,field:"exitCode",reason:"AMBIGUOUS_EXIT"}});
    Object.assign(proof,{diagnostic:{line:999,field:"exitCode",reason:"AMBIGUOUS_EXIT"}});
    expect(checkTerminal(reply,ex)).toMatchObject({decision:"FAIL",code:"FIELD_PROOF_MISMATCH"});
  });
});
