import type {ReceiptDiagnostic} from "./receipt-parser.js";
import type {ExecutionEvidence} from "./judge-evidence.js";
import {terminalFacts} from "./procedure-proof.js";

export type TerminalCheck = {
  decision:"PASS"|"FAIL"|"INSUFFICIENT_EVIDENCE";
  code:string;
  diagnostic?:ReceiptDiagnostic;
  diagnostics?:ReceiptDiagnostic[];
  actionIds:string[];
};

// Explicit opt-in for one shell action. Also recognise the existing portable
// task format that requests all three labels and explicitly names os.shell.run.
export function requiresReceipt(instructions:string) {
  return instructions.includes("[ATOMIC_SHELL_RECEIPT_V1]") ||
    (/\bos\.shell\.run\b/.test(instructions) &&
      /\bSHELL=(?:PASS|FAIL)\b/.test(instructions) && /\bEXIT=-?\d+\b/.test(instructions) &&
      /\bFIRST_ISSUE=(?:NONE|REPORTED)\b/.test(instructions));
}

export function checkTerminal(reply:string, ex?:ExecutionEvidence):TerminalCheck {
  const end=ex?.actions?.at(-1);
  const proof=end?.replyProof;
  const ids:string[]=[];
  const diagnostics:ReceiptDiagnostic[]=[];
  let diagnostic:ReceiptDiagnostic|undefined;
  const same=(a?:ReceiptDiagnostic,b?:ReceiptDiagnostic)=>!!a && !!b &&
    a.line===b.line && a.field===b.field && a.reason===b.reason && Object.keys(a).length===3;
  const result=(decision:TerminalCheck["decision"],code:string):TerminalCheck=>({
    decision,code,actionIds:ids,...(diagnostic?{diagnostic,diagnostics:diagnostics.some(d=>same(d,diagnostic))?diagnostics:[...diagnostics,diagnostic]}:{})
  });
  const gap=(code:string)=>result("INSUFFICIENT_EVIDENCE",code);
  const fail=(code:string)=>result("FAIL",code);
  if(!ex || ex.omitted || ex.sessionsOmitted || !end?.terminal || !proof || ex.terminalCalls!==1)
    return gap("NO_TERMINAL_PROOF");
  ids.push(end.id);
  if(end.status!=="ok" || end.tool!=="reply")return fail("INVALID_TERMINAL");
  const actual=terminalFacts(reply);
  if(ex.finalReplyMatch===false || proof.sha256!==actual.sha256 || proof.length!==reply.length)
  {
    diagnostic={line:null,field:"reply",reason:"REPLY_MISMATCH"};
    return fail("REPLY_MISMATCH");
  }
  if(ex.finalReplyMatch!==true)return gap("UNBOUND_REPLY");
  const f=actual.fields;
  const h=actual.headerFields;
  if(!Array.isArray(proof.diagnostics) || proof.diagnostics.length!==actual.diagnostics.length ||
      actual.diagnostics.some((d,i)=>!same(proof.diagnostics[i],d)) ||
      (h===null?proof.headerFields!==null:(!proof.headerFields || proof.headerFields.exitCode!==h.exitCode ||
      proof.headerFields.shell!==h.shell || proof.headerFields.firstIssue!==h.firstIssue || proof.headerFields.ambiguous!==false)))
    return fail("FIELD_PROOF_MISMATCH");
  if(proof.diagnostic?.reason!==actual.diagnostic?.reason || proof.diagnostic?.line!==actual.diagnostic?.line ||
      proof.diagnostic?.field!==actual.diagnostic?.field ||
      proof.layout!==actual.layout || proof.fieldIssue!==actual.fieldIssue ||
      proof.repeats!==actual.repeats || proof.descriptions!==actual.descriptions ||
      proof.fields?.shell!==f?.shell || proof.fields?.exitCode!==f?.exitCode ||
      proof.fields?.firstIssue!==f?.firstIssue || proof.fields?.ambiguous!==f?.ambiguous)
    return fail("FIELD_PROOF_MISMATCH");
  for(const d of actual.diagnostics)diagnostics.push(d);
  diagnostic=actual.diagnostic??undefined;
  if(actual.layout==="oversize")return gap("LIMIT");
  if(actual.fieldIssue==="CONFLICT")return fail("CONFLICT");
  if(actual.fieldIssue==="INCONSISTENT")return fail("EXIT_MISMATCH");
  const [sh]=ex.shells??[];
  const calls=ex.actions?.filter(a=>a.tool==="os.shell.run");
  const call=calls?.[0];
  const bound=call && calls?.length===1 && ex.shellCalls===1 && ex.shells?.length===1 && sh &&
    call.id===sh.actionId && call.sessionId===end.sessionId && call.phase===end.phase &&
    sh.timedOut===false && Number.isSafeInteger(sh.exitCode);
  if(h && bound){
    ids.unshift(call.id);
    if(h.exitCode!==sh.exitCode || h.shell!==(sh.exitCode===0?"PASS":"FAIL"))
      diagnostics.push({line:2,field:"exitCode",reason:"EXIT_MISMATCH"});
    if(h.firstIssue!==(sh.exitCode===0 && !ex.errors?"NONE":"REPORTED"))
      diagnostics.push({line:3,field:"firstIssue",reason:"ISSUE_MISMATCH"});
    const mismatch=diagnostics.find(d=>d.reason==="EXIT_MISMATCH" || d.reason==="ISSUE_MISMATCH");
    if(mismatch){diagnostic=mismatch;return fail(mismatch.reason);}
    if(h.shell==="PASS" && call.status!=="ok")return fail("SHELL_STATUS");
  }
  if(f?.ambiguous)return gap("AMBIGUOUS");
  if(!f || f.shell===null || f.exitCode===null || f.firstIssue===null){
    diagnostic={line:null,field:f?.shell==null?"shell":f.exitCode==null?"exitCode":"firstIssue",reason:"MISSING_FIELD"};
    return gap("MISSING_FIELD");
  }
  if(actual.layout!=="header"){
    diagnostic={line:null,field:"header",reason:"NO_HEADER"};
    return gap("NO_HEADER");
  }
  if(!bound || !h)return gap("NO_SHELL_PROOF");
  return result("PASS","MATCH");
}

/** Recognise only an unconditional, final literal directive. Never infer a
 * value from the worker's own reply or from a document under review. */
export function literalReplyMismatch(instructions:string,reply:string):boolean {
  const match=/(?:^|[.!?\n]\s*)(?:reply (?:only|exactly)(?: with)?|rispondi (?:solo|esattamente)(?: con)?)\s+(?:"([^"\n]{1,256})"|“([^”\n]{1,256})”|([A-Z][A-Z0-9_]*=[A-Z0-9_.-]*[A-Z0-9_-]))[.]?\s*$/i.exec(instructions);
  if(!match)return false;
  const literal=match[1]??match[2]??match[3];
  return literal!==undefined && reply.trim()!==literal;
}
