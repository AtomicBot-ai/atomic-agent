import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CompressedToolResult } from "../compressor/result-compressor.js";
import type { ToolContext } from "./tool-registry.js";
import { maskSecretsDeep, type KnownSecret } from "../error-reporting/secret-detector.js";

export type Operation = {id:string; attempt:string; fingerprint:string; owner:string; tool:string};
type Stored = Operation & {state:string; sealed:string|null; digest:string|null; updated:number};
function hash(value:unknown) {
  return createHash("sha256").update(JSON.stringify(value,(_,v)=>
    v && typeof v==="object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v)).digest("hex");
}
export function identifyOperation(tool:string,args:Record<string,unknown>,ctx:ToolContext):Operation {
  const owner=hash([ctx.sessionId,ctx.workingDir]);
  const id=hash([owner,ctx.turnId,ctx.stepIndex,ctx.batchIndex??0]);
  return {id,owner,tool,attempt:randomUUID(),fingerprint:hash([ctx.workingDir,tool,args])};
}

export class UnresolvedOperation extends Error {
  constructor(public readonly operationId:string, public readonly state:string) {
    super("Operation "+operationId+" is "+state+". Do not repeat it or claim success. Verify with advisor operations.");
  }
}

// One profile owns the ledger. Transactions remain short, never span a tool
// invocation, and use compare-and-set on both operation and transport attempt.
export class OperationJournal {
  constructor(private readonly root:string) {}

  private transaction<T>(work:(db:DatabaseSync)=>T):T {
    const dir=join(this.root,"operations");
    mkdirSync(dir,{recursive:true,mode:0o700});
    const db=new DatabaseSync(join(dir,"calls.sqlite"));
    try {
      db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
      db.exec("CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY, attempt TEXT, owner TEXT, fingerprint TEXT, tool TEXT, state TEXT, sealed TEXT, digest TEXT, updated INTEGER)");
      db.exec("CREATE INDEX IF NOT EXISTS open_calls ON calls(fingerprint,state)");
      db.exec("CREATE INDEX IF NOT EXISTS delivered_calls ON calls(state,updated)");
      const result=work(db);
      db.exec("COMMIT");
      return result;
    } finally { db.close(); }
  }

  reserve(op:Operation,exclusiveResource?:string) {
    const prior=this.transaction(db=>{
      const row=db.prepare("SELECT id,state FROM calls WHERE id=? OR (fingerprint=? AND state NOT IN ('delivered','resolved')) LIMIT 1")
        .get(op.id,op.fingerprint);
      if(row)return row;
      if(exclusiveResource!==undefined){
        if(!exclusiveResource.trim()||exclusiveResource.length>256)throw new Error("Invalid operation resource");
        const resource=hash(["resource",exclusiveResource]);
        db.exec("CREATE TABLE IF NOT EXISTS resource_owners(resource TEXT PRIMARY KEY, call_id TEXT NOT NULL)");
        const busy=db.prepare("SELECT c.id FROM resource_owners r JOIN calls c ON r.call_id=c.id WHERE r.resource=? AND c.state NOT IN ('delivered','resolved')")
          .get(resource);
        if(busy)return {id:busy.id,state:"resource-busy"};
        db.prepare("INSERT OR REPLACE INTO resource_owners VALUES(?,?)").run(resource,op.id);
      }
      db.prepare("INSERT INTO calls VALUES (?,?,?,?,?,'pending',NULL,NULL,?)")
        .run(op.id,op.attempt,op.owner,op.fingerprint,op.tool,Date.now());
      return undefined;
    });
    if(prior)throw new UnresolvedOperation(String(prior.id),String(prior.state));
  }

  seal(op:Operation,result:CompressedToolResult,secrets:readonly KnownSecret[]=[]) {
    // No arguments, attachment payload, unmasked metadata or raw errors on disk.
    const receipt=maskSecretsDeep({tool:op.tool,status:result.status,summary:result.summary.slice(0,32768),
      truncated:result.truncated||result.summary.length>32768},secrets);
    const sealed=JSON.stringify(receipt);
    const digest=hash([op.id,op.attempt,op.owner,op.fingerprint,sealed]);
    const conflict=this.transaction(db=>{
      const row=db.prepare("SELECT * FROM calls WHERE id=?").get(op.id) as Stored|undefined;
      if(!row || row.attempt!==op.attempt || row.owner!==op.owner || row.fingerprint!==op.fingerprint)return true;
      if(row.state==="pending"){
        db.prepare("UPDATE calls SET state='ready',sealed=?,digest=?,updated=? WHERE id=?")
          .run(sealed,digest,Date.now(),op.id);
        return false;
      }
      if(row.digest===digest && row.state!=="conflict")return false;
      db.prepare("UPDATE calls SET state='conflict',updated=? WHERE id=?").run(Date.now(),op.id);
      return true;
    });
    if(conflict)throw new UnresolvedOperation(op.id,"conflict");
  }

  // Authentication, current authorization and the tool-specific read-only
  // postcondition are owned by the host. A refusal leaves the receipt intact.
  async reconcile(id:string, candidate:Operation, signal:AbortSignal,
      verify:(id:string, state:"pending"|"ready")=>Promise<CompressedToolResult|undefined>,
      secrets:readonly KnownSecret[]=[]) {
    const row=this.transaction(db=>db.prepare("SELECT * FROM calls WHERE id=?").get(id) as Stored|undefined);
    if(!row || row.owner!==candidate.owner || row.fingerprint!==candidate.fingerprint ||
       row.tool!==candidate.tool || (row.state!=="ready" && row.state!=="pending") || signal.aborted)
      throw new UnresolvedOperation(id,"unverified");
    const verified=await verify(id,row.state);
    if(signal.aborted || !verified || verified.tool!==row.tool || verified.details.operationUncertain)
      throw new UnresolvedOperation(id,"unverified");
    if(row.state==="pending") this.seal(row,verified,secrets);
    const saved=this.inspect(id);
    if(saved.status!==verified.status || saved.truncated || verified.truncated ||
       saved.summary!==maskSecretsDeep(verified.summary,secrets))
      throw new UnresolvedOperation(id,"conflict");
    const claimed=this.transaction(db=>db.prepare(
      "UPDATE calls SET state='recovering', updated=? WHERE id=? AND state='ready' AND attempt=?")
      .run(Date.now(),id,row.attempt).changes===1);
    if(!claimed)throw new UnresolvedOperation(id,"already claimed");
    const op:Operation={id,owner:row.owner,attempt:row.attempt,fingerprint:row.fingerprint,tool:row.tool};
    return {op,result:{...saved,details:{recovered:true,operationId:id}}};
  }

  // Acknowledge only the response slot that actually reached the transcript.
  acknowledge(op:Operation) {
    this.transaction(db=>{
      db.prepare("UPDATE calls SET state='delivered', sealed=NULL, updated=? WHERE id=? AND attempt=? AND state IN ('ready','recovering')")
        .run(Date.now(),op.id,op.attempt);
      db.prepare("DELETE FROM calls WHERE state IN ('delivered','resolved') AND updated<?").run(Date.now()-30*86400000);
    });
  }

  /** A missing or ambiguous receipt cannot clear a dependency of a later review. */
  settled(id:string,sessionId:string,workingDir:string) {
    return this.transaction(db=>!!db.prepare("SELECT 1 FROM calls WHERE id=? AND owner=? AND state IN ('delivered','resolved')")
      .get(id,hash([sessionId,workingDir])));
  }

  outstanding() {
    return this.transaction(db=>db.prepare("SELECT id,tool,state,updated FROM calls WHERE state NOT IN ('delivered','resolved') ORDER BY updated").all());
  }

  // Only for the private operator surface, never exposed as a tool argument.
  // Inspecting a receipt is repeatable. It does not declare the effect verified.
  inspect(id:string) {
    return this.transaction(db=>{
      const row=db.prepare("SELECT * FROM calls WHERE id=?").get(id) as Stored|undefined;
      if(!row || !["ready","recovering"].includes(row.state) || !row.sealed ||
         hash([id,row.attempt,row.owner,row.fingerprint,row.sealed])!==row.digest)
        throw new UnresolvedOperation(id,row?.state==="ready"?"corrupt":row?.state??"unknown");
      return JSON.parse(row.sealed) as Pick<CompressedToolResult,"tool"|"status"|"summary"|"truncated">;
    });
  }

  // An operator may attest the outcome externally. Never issue the operation.
  resolve(id:string, expectedState:string) {
    if(!["pending","ready","recovering","conflict"].includes(expectedState))return false;
    return this.transaction(db=>db.prepare("UPDATE calls SET state='resolved',sealed=NULL,updated=? WHERE id=? AND state=?")
      .run(Date.now(),id,expectedState).changes===1);
  }
}
