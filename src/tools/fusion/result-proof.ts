import { ResultDelivery } from "./result-delivery.js";
import { hashReadContent } from "../os/fs/fs-read-coverage.js";
import { judgeFile } from "./advisor-verification.js";
import { createHash } from "node:crypto";
import type { DelegateTask } from "./delegate-args.js";
import type { ExecutionEvidence } from "./judge-evidence.js";
import type { RequiredRead } from "./required-reads.js";

import { technicalRule, technicalValue, withinTolerance, type TechnicalKind } from "./technical-result.js";

type Kind = TechnicalKind | "literal" | "code" | "join" | "sum";
type Rule = { kind: Kind; output: string; inputs: RequiredRead[]; literal?: string; field?: string };
type Action = NonNullable<ExecutionEvidence["actions"]>[number];
export type ResultCheck = { kind: Kind; code: "MATCH" | "UNPROVEN" | "FILE_MISMATCH" | "REPLY_MISMATCH" };
export type ResultGate = { mode: "result"; due: boolean; writeReady?:boolean; notice?: string; resultWrite?: ResultDelivery };
export const resultHash = (s: string) => createHash("sha256").update(s).digest("hex");

// An entire, unconditional request must match. Never treat a fragment, example,
// conditional, or one worker's output in a multi-task plan as the whole job.
export function resultRule(task: DelegateTask, request?: string): Rule | undefined {
  const text = (request?.trim() || task.instructions.trim());
  if (text.length > 1024 || task.files?.length !== 1 || task.outputRoot ||
      task.evidenceInputs?.length || task.reportFiles?.length || task.listingPrerequisites?.length) return;
  const output = task.files[0]!;
  const reads = task.requiredReads ?? [];
  function bind(kind: Kind, target: string, inputs: RequiredRead[], literal?: string): Rule | undefined {
    if (target !== output || inputs.length !== reads.length ||
        !inputs.every(r => reads.some(x => r.path === x.path && r.startLine === x.startLine && r.endLine === x.endLine))) return;
    return { kind, output, inputs, ...(literal === undefined ? {} : { literal }) };
  }
  const technical = technicalRule(text);
  if (technical) {
    const rule = bind(technical.kind,technical.output,technical.paths.map(path=>({path})));
    if (rule && technical.field) rule.field = technical.field;
    return rule;
  }
  const code = /^(?:read|leggi) (?:all of |integralmente )?([\w./-]+) (?:and write the code (?:it contains )?to |e scrivi il codice (?:contenuto )?in )([\w./-]+)\. (?:reply with the same code|rispondi con lo stesso codice)\.?$/i.exec(text);
  if (code) return bind("code", code[2]!, [{path:code[1]!}]);
  const join = /^(?:read|leggi) (?:all of |integralmente )?([\w./-]+) (?:and|e) ([\w./-]+) (?:e scrivi in ([\w./-]+) i due codici uniti senza spazi|and write (?:the )?(?:two )?codes (?:joined|concatenated) without spaces to ([\w./-]+))\. (?:rispondi con lo stesso risultato|reply with the same result)\.?$/i.exec(text);
  if (join && join[1] !== join[2]) return bind("join", (join[3] ?? join[4])!, [{path:join[1]!},{path:join[2]!}]);
  const sum = /^(?:read (?:only )?lines|leggi (?:solo )?le righe) (\d+)(?: through | to | a |[-–])(\d+) (?:of|di) ([\w./-]+) (?:and write their sum (?:as digits )?to|e scrivi la (?:loro )?somma (?:in cifre )?in) ([\w./-]+)\. (?:reply with that number|rispondi con quel numero)\.?$/i.exec(text);
  if (sum) return bind("sum", sum[4]!, [{path:sum[3]!,startLine:Number(sum[1]),endLine:Number(sum[2])}]);
  const literal = /^(?:write only|scrivi solo) ([\w=+-]{1,128}) (?:to|in) ([\w./-]+) (?:and reply|e rispondi) ([\w=+-]{1,128})\.?(?: No reading is needed\.| Senza leggere file\.)?$/i.exec(text);
  if (literal && literal[1] === literal[3]) return bind("literal", literal[2]!, [], literal[1]);
  return;
}

// Transient, per attempt. Only consume completed authorized reads. Do not copy
// source contents, derived values or their digests into the persisted trace.
// Require the original byte sequence, including line terminators. A masked,
// shortened, or otherwise ambiguous tool rendering cannot certify equality.
function completeTextDigest(lines:string[],prefix:string) {
  const versions=new Set([lines.join("\n"),lines.join("\r\n")]);
  const matches=[...versions].filter(text=>hashReadContent(Buffer.from(text))===prefix);
  return matches.length===1?resultHash(matches[0]!):undefined;
}

export class ResultProof {
  readonly gate: ResultGate = { mode:"result", due:false };
  private readonly values = new Map<string,{action:Action;value:string}>();
  private readonly history: string[] = [];
  private written: string | undefined;
  constructor(private readonly rule: Rule, root?: string, stateDir?: string) {
    if (root) this.gate.resultWrite = new ResultDelivery(root, rule.output, proposal => {
      const expected = this.value();
      if (!expected || proposal === expected) return expected;
      // Only a syntactically valid numeric or binary proposal may be
      // corrected. Never turn free text, an empty reply or refusal into work.
      if ((rule.kind === "tolerance" || rule.kind === "identical") && /^(PASS|FAIL)$/.test(proposal)) return expected;
      if (["column","field","sum"].includes(rule.kind) &&
          /^[+-]?\d{1,40}(?:\.\d{1,9})?$/.test(proposal)) return expected;
      return;
    }, async () => {
      for (const path of rule.inputs.map(i => i.path)) {
        const c = this.values.get(path)?.action.readCoverage;
        const bytes = await judgeFile(root,path);
        if (!c || !bytes || hashReadContent(bytes) !== c.prefixHash) return false;
        if(rule.kind==="identical" && this.values.get(path)?.value!==createHash("sha256").update(bytes).digest("hex"))return false;
      }
      return true;
    }, stateDir);
  }
  get delivery() { return this.gate.resultWrite; }

  // Give the worker a format constraint, never the derived answer. The
  // notice is outside the stable prefix and changes only between steps.
  private formatHint(): string {
    switch (this.rule.kind) {
      case "code": return "Extract the code alone. Strip the Code: or Codice: label. Scrivi solo il codice, senza etichetta né spiegazioni.";
      case "field":
      case "column": return "Use the requested field only. Output a plain decimal with a dot and no units or trailing fractional zeros.";
      case "identical": return "Compare complete files, including whitespace. Write only PASS or FAIL.";
      case "tolerance": return "Compare the absolute difference to the inclusive tolerance. Write only PASS or FAIL, even for an out-of-tolerance part.";
      default: return "";
    }
  }
  reset() {
    this.delivery?.reset();
    this.values.clear();
    this.written = undefined;
    this.history.length = 0;
    this.gate.due = false;
    delete this.gate.notice;
    delete this.gate.writeReady;
  }
  observe(a: Action, visible: string, writeHash?: string) {
    if (a.terminal) return;
    delete this.gate.writeReady;
    if (this.gate.due) {
      this.written = undefined;
      return;
    }
    const c = a.readCoverage;
    const source = this.rule.inputs.find(r => r.path === a.path);
    const write = a.tool === "os.fs.write" && a.path === this.rule.output;
    if (a.status !== "ok") { this.history.length = 0; return; }
    if (source && a.tool === "os.fs.read") {
      this.values.delete(source.path);
      if (c && !c.truncated && c.startLine === (source.startLine ?? 1) &&
          c.endLine === (source.endLine ?? c.totalLines) && visible.length <= 4096) {
        const lines = visible.split(/\r?\n/);
        if (lines.length === c.endLine - c.startLine + 1 &&
            (!c.numbered || lines.every((s,i) => s.startsWith(String(i+c.startLine).padStart(6," ")+"|")))) {
          const content = lines.map(s => c.numbered ? s.slice(7) : s);
          const kind = this.rule.kind;
          const value = kind === "identical"
            ? completeTextDigest(content,c.prefixHash)
            : kind === "column" || kind === "field" || kind === "tolerance"
            ? technicalValue(kind,source.path,content,this.rule.field,source === this.rule.inputs[0])
            : kind === "sum"
            ? (content.every(s => /^[+-]?\d{1,40}$/.test(s)) ? content.reduce((v,s)=>v+BigInt(s),0n).toString() : undefined)
            : content.length === 1 ? /^(?:(?:code|codice)\s*[:=]\s*)?([a-z0-9_-]{1,128})$/i.exec(content[0]!)?.[1] : undefined;
          if (value !== undefined) this.values.set(source.path, {action:a,value});
        }
      }
    } else if (write) {
      const staged = this.delivery?.approvedFor(writeHash, resultHash);
      this.written = this.delivery?.pending ? (staged ? resultHash(staged) : undefined) : writeHash;
    } else {
      this.values.clear();
      this.written = undefined;
      this.history.length = 0;
      return;
    }
    const fingerprint = JSON.stringify([a.tool,a.path,c,writeHash]);
    this.history.push(fingerprint);
    if (this.history.length > 4) this.history.shift();
    const [a0,a1,a2,a3] = this.history;
    const repeated = this.history.length >= 3 && this.history.slice(-3).every(x=>x===fingerprint);
    const cycle = this.history.length === 4 && a0===a2 && a1===a3;
    const expected = this.expected();
    const hint = this.formatHint();
    if (write && expected && this.written === expected) {
      this.gate.due = true;
      this.gate.notice = this.delivery?.pending
        ? "Result staged. Reply now with only this exact value: " + this.value()
        : "Output saved. Reply now with just the saved value.";
    } else if (repeated || cycle) {
      this.gate.due = true;
      this.gate.notice = "Repeated action without progress. Reply with the blocker. Do not claim completion.";
    } else {
      const remaining=this.rule.inputs.find(r=>!this.values.has(r.path));
      this.gate.notice = !expected && remaining && this.rule.inputs.length>1
        ? "Read the next input now with os.fs.read "+JSON.stringify({path:remaining.path})+". Do not repeat a completed input."
        : !expected ? "Use the remaining required input. Avoid repeating a completed read."
        : write ? "Saved value did not match the requested transformation. Recalculate before correcting it."
        : "Inputs obtained. Calculate the requested value and write only that value once.";
      if (expected && hint) this.gate.notice += " " + hint;
      if(expected && !write && this.rule.kind==="identical" && this.delivery){
        this.gate.writeReady=true;
        const call=(content:string)=>JSON.stringify({tool:"os.fs.write",args:{path:this.rule.output,content}});
        this.gate.notice=[
          "The two complete input reads are recorded. Reading is now disabled. Do not request more reads.",
          "Choose the next os.fs.write call using the observed contents. Only one call.",
          "For identical contents use "+call("PASS")+".",
          "For different contents use "+call("FAIL")+".",
          "Wait for the result of the write before replying. If blocked, describe the blocker instead.",
        ].join("\n");
      }
    }
  }
  private value() {
    if (this.rule.literal !== undefined) return this.rule.literal;
    const parts = this.rule.inputs.map(r => this.values.get(r.path)?.value);
    if (!parts.every(v => v !== undefined)) return;
    if(this.rule.kind==="identical")return parts[0]===parts[1]?"PASS":"FAIL";
    return this.rule.kind === "tolerance" ? withinTolerance(parts[0]!,parts[1]!) : parts.join("");
  }
  private expected() {
    const value = this.value();
    return value === undefined ? undefined : resultHash(value);
  }
  check(ex: ExecutionEvidence | undefined, digest: string | undefined, reply: string): ResultCheck {
    const expected = this.expected();
    const proven = expected && this.written && ex?.finalReplyMatch === true && !ex.omitted && !ex.sessionsOmitted &&
      (!this.rule.inputs.length || (ex.readCheck?.code === "MATCH" &&
        this.rule.inputs.every(r => {
          // Coverage may credit an earlier equivalent read. Require the exact
          // range, content identity, session and phase used for this value.
          const source = this.values.get(r.path)?.action;
          return !!source && ex.actions?.some(a => ex.readCheck!.actionIds.includes(a.id) &&
            a.tool==="os.fs.read" && a.status==="ok" && a.path===source.path &&
            a.phase===source.phase && a.sessionId===source.sessionId &&
            JSON.stringify(a.readCoverage)===JSON.stringify(source.readCoverage));
        })));
    return {kind:this.rule.kind, code: !proven ? "UNPROVEN" :
      digest !== expected || this.written !== expected ? "FILE_MISMATCH" :
      resultHash(reply) !== expected ? "REPLY_MISMATCH" : "MATCH"};
  }
}
