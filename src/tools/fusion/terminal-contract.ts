import type {ExecutionEvidence} from "./judge-evidence.js";
import {terminalFacts} from "./procedure-proof.js";

export type TerminalCheck = {
  decision:"PASS"|"FAIL"|"INSUFFICIENT_EVIDENCE";
  code:string;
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
  const result=(decision:TerminalCheck["decision"],code:string):TerminalCheck=>({decision,code,actionIds:ids});
  const gap=(code:string)=>result("INSUFFICIENT_EVIDENCE",code);
  const fail=(code:string)=>result("FAIL",code);
  if(!ex || ex.omitted || ex.sessionsOmitted || !end?.terminal || !proof || ex.terminalCalls!==1)
    return gap("NO_TERMINAL_PROOF");
  ids.push(end.id);
  if(end.status!=="ok" || end.tool!=="reply")return fail("INVALID_TERMINAL");
  const actual=terminalFacts(reply);
  if(ex.finalReplyMatch===false || proof.sha256!==actual.sha256 || proof.length!==reply.length)
    return fail("REPLY_MISMATCH");
  if(ex.finalReplyMatch!==true)return gap("UNBOUND_REPLY");
  const f=actual.fields;
  if(proof.layout!==actual.layout || proof.fieldIssue!==actual.fieldIssue ||
      proof.repeats!==actual.repeats || proof.descriptions!==actual.descriptions ||
      proof.fields?.shell!==f?.shell || proof.fields?.exitCode!==f?.exitCode ||
      proof.fields?.firstIssue!==f?.firstIssue || proof.fields?.ambiguous!==f?.ambiguous)
    return fail("FIELD_PROOF_MISMATCH");
  if(actual.layout==="oversize")return gap("LIMIT");
  if(actual.fieldIssue==="CONFLICT")return fail("CONFLICT");
  if(actual.fieldIssue==="INCONSISTENT")return fail("EXIT_MISMATCH");
  if(f?.ambiguous)return gap("AMBIGUOUS");
  if(!f || f.shell===null || f.exitCode===null || f.firstIssue===null)return gap("MISSING_FIELD");
  if(actual.layout!=="header")return gap("NO_HEADER");
  const [sh]=ex.shells;
  const calls=ex.actions?.filter(a=>a.tool==="os.shell.run");
  const call=calls?.[0];
  if(!call || calls?.length!==1 || ex.shellCalls!==1 || ex.shells.length!==1 || !sh ||
     call.id!==sh.actionId || call.sessionId!==end.sessionId || call.phase!==end.phase ||
     sh.timedOut!==false || !Number.isSafeInteger(sh.exitCode))return gap("NO_SHELL_PROOF");
  ids.unshift(call.id);
  if(f.exitCode!==sh.exitCode || f.shell!==(sh.exitCode===0?"PASS":"FAIL"))return fail("EXIT_MISMATCH");
  if(f.shell==="PASS" && call.status!=="ok")return fail("SHELL_STATUS");
  if(f.firstIssue!==(sh.exitCode===0 && !ex.errors?"NONE":"REPORTED"))return fail("ISSUE_MISMATCH");
  return result("PASS","MATCH");
}
