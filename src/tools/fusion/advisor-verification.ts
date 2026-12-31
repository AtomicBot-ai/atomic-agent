import {inspectOperation, textRecord, type OperationAudit} from "./operation-audit.js";
import {protectedTask} from "./operation-spec.js";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { runChecker } from "../verify/check-script-syntax.js";
import { verifySyntax } from "../verify/verify-syntax.js";
import type { ContractReport } from "./contract-checks.js";
import type { DelegateTask } from "./delegate-args.js";
import type { WorkerTaskResult } from "./worker-result.js";

// Never run project code to discover tests. The approved Fusion contract
// remains the only source of commands. Keep source bytes out of reports.
const MAX_FILES = 64;
const MAX_NEIGHBOURS = 512;
const MAX_NEIGHBOUR_BYTES = 64 * 1024 * 1024;
type Coverage = {scanned:number; reasons:string[]};
type ScopeAudit = {
  verdict:"VERIFIED"|"PARTIAL"|"FAILED"; limit:number; byteLimit:number;
  initial:number; atChecks:number|null; final:number; reasons:string[];
};
const MAX_BYTES = 4 * 1024 * 1024;
const docs = new Set([".md", ".txt", ".rst"]);
const source = /\.(py|js|mjs|cjs|ts|tsx|json|html?|css|sh|bash|go|rs|java|cpp|h|cs|ps1)$/i;
const blocked = /(^|[\\/])(\.[^\\/]+|node_modules|__pycache__|credentials?\.json|secrets?\.json)([\\/]|$)/i;
type Snapshot = { files: Map<string, string>; incomplete: boolean; neighbours?:Coverage };
type Inspection = { name: string; state: string; hash?: string; problem?: string; failed?: boolean };
export interface AdvisorReport {
  scope?:ScopeAudit;
  operation?:OperationAudit;
  fileVerdict?:"VERIFIED"|"PARTIAL"|"FAILED";
  integrity?: "MATCH"|"CHANGED"|"UNVERIFIED";
  verdict: "VERIFIED" | "PARTIAL" | "FAILED";
  files: Inspection[];
  checks: number;
  issues: string[];
  workerStatus: WorkerTaskResult["status"];
}

function local(dir: string, file: string): string | undefined {
  const name = relative(resolve(dir), resolve(dir, file));
  if (!name || name === ".." || name.startsWith(".." + sep) || isAbsolute(name) ||
      blocked.test(name) || /[\u0000-\u001f:*?<>|]/.test(name)) return;
  return name.split(sep).join("/");
}

async function safeFile(dir: string, name: string) {
  const file = resolve(dir, name);
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > MAX_BYTES ||
      relative(await realpath(dir), await realpath(file)).split(sep).join("/") !== name) throw Error();
  return file;
}
/** Resolve only names already declared by the task, with the same boundaries as the disk gate. */
export async function judgeFile(dir: string, raw: string): Promise<Buffer | undefined> {
  const name = local(dir, raw);
  if (!name) return undefined;
  const path = await safeFile(dir, name);
  return readFile(path);
}
async function fingerprint(dir: string, name: string): Promise<string> {
  try {
    const bytes = await readFile(await safeFile(dir, name));
    if (!bytes.length || !bytes.toString("utf8").trim()) return "empty";
    return createHash("sha256").update(bytes).digest("hex");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unchecked";
  }
}

// Bounded to explicit outputs and their immediate source siblings. No
// workspace-wide git invocation, no traversal of unrelated directories.
export async function snapshot(dir: string, files: readonly string[]): Promise<Snapshot> {
  const paths = new Set<string>();
  const folders = new Set<string>();
  let incomplete = files.length > MAX_FILES;
  for (const raw of files.slice(0, MAX_FILES)) {
    const name = local(dir, raw);
    if (!name) { incomplete = true; continue; }
    paths.add(name);
    folders.add(dirname(name));
  }
  // Explicit paths always get the first, independent budget. Baselines for the
  // supplementary scan must never replace a declared path with an unrelated sibling.
  const hashes = new Map<string, string>();
  for (const name of paths) hashes.set(name, await fingerprint(dir, name));
  const reasons = new Set<string>();
  let scanned=0, bytes=0;
  scan: for (const folder of [...folders].sort()) {
    const here = resolve(dir, folder);
    try {
      if (relative(await realpath(dir), await realpath(here)) !== relative(dir, here)) {
        reasons.add("redirected folder");
        continue;
      }
      const entries=await readdir(here,{withFileTypes:true});
      for (const entry of entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)) {
        if (!entry.isFile() || !source.test(entry.name)) continue;
        const name = local(dir, resolve(here, entry.name));
        if (!name || paths.has(name)) continue;
        if (scanned>=MAX_NEIGHBOURS) {reasons.add("neighbour count limit");break scan;}
        try {
          const info=await lstat(resolve(here,entry.name));
          if(bytes+info.size>MAX_NEIGHBOUR_BYTES){reasons.add("neighbour byte limit");break scan;}
          bytes+=info.size;
        } catch {reasons.add("neighbour unavailable");continue;}
        const digest=await fingerprint(dir,name);
        if(digest==="unchecked"||digest==="missing")reasons.add("neighbour unavailable");
        hashes.set(name,digest);
        scanned++;
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") reasons.add("folder unavailable");
    }
  }
  return {files:hashes, incomplete, neighbours:{scanned,reasons:[...reasons]}};

}

// Isolated Python: no project imports, site hooks, bytecode or source lines in errors.
async function pythonSyntax(file: string): Promise<string | undefined> {
  const program = [
    "import sys", "try: compile(open(sys.argv[1], 'rb').read(), '<source>', 'exec')",
    "except SyntaxError as e: print('invalid', e.lineno)",
    "else: print('valid')",
  ].join("\n");
  for (const cmd of process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"]) {
    const r = await runChecker(cmd, [...(cmd === "py" ? ["-3"] : []), "-I", "-S", "-B", "-c", program, file],
      { cwd: tmpdir(), timeoutMs: 5000 });
    if (r.exitCode !== 0) continue;
    if (r.stdout.trim() === "valid") return;
    if (/^invalid \d+$/.test(r.stdout.trim())) return "syntax line " + r.stdout.trim().split(" ")[1];
  }
  return "unchecked";
}

async function inspect(dir: string, name: string, before: string | undefined, hash: string): Promise<Inspection> {
  const state = before === undefined ? "observed" : hash === before ? "unchanged" : before === "missing" ? "new" : "modified";
  if (hash === "missing" || hash === "empty") return { name, state, problem: hash, failed: true };
  if (hash === "unchecked") return { name, state, problem: "unchecked" };
  const entry: Inspection = { name, state, hash };
  try {
    const path = await safeFile(dir, name);
    const ext = extname(name).toLowerCase();
    if (ext === ".py") {
      const problem = await pythonSyntax(path);
      if (problem) return { ...entry, problem, failed: problem !== "unchecked" };
    } else if (ext===".log" || name.split("/").at(-1)==="operation.lock") {
      const bytes=await readFile(path);
      try {
        const text=textRecord(bytes);
        if(ext===".lock"){
          const lock:unknown=JSON.parse(text);
          if(!lock || typeof lock!=="object" || Array.isArray(lock))throw Error();
        }
      } catch {return {...entry,problem:"invalid log or operation lock",failed:true};}
    } else if (docs.has(ext)) {
      const bytes = await readFile(path);
      if (bytes.includes(0)) return { ...entry, problem: "binary document", failed: true };
    } else if ([".js",".cjs",".mjs",".json",".html",".htm",".css"].includes(ext)) {
      const r = await verifySyntax([name], dir);
      if (r.failed) return { ...entry, problem: "syntax", failed: true };
      if (r.passed !== 1) return { ...entry, problem: "unchecked" };
    } else return { ...entry, problem: "unchecked" };
    if (await fingerprint(dir, name) === hash) return entry;
  } catch { /* Missing checker, redirected target or concurrent edit. */ }
  return { ...entry, problem: "unchecked or changed during verification" };
}

export async function auditFiles(
  dir: string, paths: readonly string[], initial: Snapshot, signal: AbortSignal,
  atChecks?: Snapshot, otherOwners: Set<string> = new Set(),
) {
  const now = await snapshot(dir, paths);
  const issues: string[] = [];
  const requested = new Set(paths.map(p=>local(dir,p)).filter((x):x is string=>!!x));
  const names = new Set(requested);
  const scopeReasons = new Set([...(initial.neighbours?.reasons??[]),
    ...(atChecks?.neighbours?.reasons??[]),...(now.neighbours?.reasons??[])]);
  const folders = new Set([...names].map(p => dirname(p)));
  const knownFolders = new Set([...initial.files.keys()].map(p => dirname(p)));
  if(initial.incomplete || now.incomplete || atChecks?.incomplete)issues.push("explicit path limit or invalid path");
  const changedAtChecks = new Set<string>();
  for (const name of new Set([...initial.files.keys(), ...now.files.keys(), ...(atChecks?.files.keys() ?? [])])) {
    if (!folders.has(dirname(name))) continue;
    if (!knownFolders.has(dirname(name)) && !names.has(name)) continue;
    if (otherOwners.has(name) && !names.has(name)) continue;
    // Outside an incomplete sample an absent map key does not prove a deletion.
    if (!requested.has(name) && [initial,now,atChecks].some(s=>s?.neighbours?.reasons.length && !s.files.has(name))) continue;
    const value = now.files.get(name) ?? "missing";
    if ((initial.files.get(name) ?? "missing") !== value) names.add(name);
    if (atChecks && (atChecks.files.get(name) ?? "missing") !== value) {
      issues.push("changed since checks started: " + name);
      changedAtChecks.add(name);
      names.add(name);
    }
  }
  const files: Inspection[] = [];
  const deadline = Date.now() + 30000;
  let extra = 0;
  for (const name of names) {
    const declared=requested.has(name);
    if (signal.aborted || (declared ? files.length : extra) >= MAX_FILES || Date.now() > deadline) {
      if(declared)issues.push("verification incomplete");
      else scopeReasons.add("verification incomplete");
      break;
    }
    const hash = now.files.get(name) ?? await fingerprint(dir, name);
    const inspection=await inspect(dir, name, initial.files.get(name), hash);
    files.push(inspection);
    if(!declared) {
      extra++;
      scopeReasons.add("additional source change");
    }
  }
  const scope:ScopeAudit={
    verdict:files.some(f=>!requested.has(f.name)&&f.failed)?"FAILED":scopeReasons.size?"PARTIAL":"VERIFIED",
    limit:MAX_NEIGHBOURS,byteLimit:MAX_NEIGHBOUR_BYTES,
    initial:initial.neighbours?.scanned??0,atChecks:atChecks?.neighbours?.scanned??null,
    final:now.neighbours?.scanned??0,reasons:[...scopeReasons],
  };
  issues.push(...scope.reasons);
  return { files, issues, scope, changedAtChecks };

}

export function evidenceText(files: Inspection[]): string {
  return files.map(f => JSON.stringify(f.name) + " " + f.state + " " +
    (f.problem ?? "checked") + (f.hash ? " #" + f.hash.slice(0, 12) : "")).join(", ").slice(0, 1800);
}

export function outputsOf(task: DelegateTask, row?: WorkerTaskResult): string[] {
  return [...new Set([...(task.files ?? []), ...(row?.advisorPaths ?? []),
    ...(row?.diffstats ?? []).map(f => f.path)])];
}

export async function gate(
  dir: string, tasks: readonly DelegateTask[], rows: WorkerTaskResult[],
  initial: Snapshot, atChecks: Snapshot | undefined, report: ContractReport | undefined,
  signal: AbortSignal,
): Promise<WorkerTaskResult[]> {
  const out: WorkerTaskResult[] = [];
  const declared = new Set(tasks.flatMap(t => t.files ?? []).map(p => local(dir,p) ?? ""));
  for (const row of rows) {
    const task = tasks.find(t => t.id === row.id);
    if (!task || row.status === "cancelled" || row.status === "queued" || row.status === "needs_input") {
      out.push(row); continue;
    }
    if (signal.aborted) {
      out.push(row.status === "ok" ? { ...row, status: "cancelled", error: "verification cancelled" } : row);
      continue;
    }
    const paths = outputsOf(task, row);
    if (!paths.length && !row.tools.writes && !row.advisorUnknown && !row.tools.byTool["os.shell.run"]) {
      out.push(row); continue;
    }
    const { files, issues, scope, changedAtChecks } = await auditFiles(dir, paths, initial, signal, atChecks, declared);
    const operation=protectedTask(task)
      ? await inspectOperation(task,files,n=>judgeFile(dir,n),signal) : undefined;
    let integrity:AdvisorReport["integrity"];
    const matched=new Set<string>();
    for (const proof of row.judge?.evidenceFiles ?? []) {
      if (!task.files?.includes(proof.path)) continue;
      const inspected = files.find(f => f.name === local(dir,proof.path));
      if (!inspected?.hash) {
        if (integrity!=="CHANGED") integrity="UNVERIFIED";
      } else if (inspected.hash!==proof.digest) integrity="CHANGED";
      else {integrity??="MATCH"; matched.add(proof.path);}
      if (!inspected?.hash || inspected.hash !== proof.digest)
        issues.push("Judge digest missing or changed at final audit: "+proof.path);
    }
    if(row.judge?.integrity==="CHANGED" || operation?.reason==="operation changed at audit")integrity="CHANGED";
    if(integrity==="CHANGED")issues.push("evidence digest changed");
    else if(operation && (matched.size!==task.files?.length || row.judge?.integrity!=="MATCH")){
      integrity="UNVERIFIED";
      issues.push("incomplete Judge proof for protected files");
    }
    const checks = (report?.checks ?? []).filter(c => c.task === undefined || c.task === row.id);
    const bad = checks.filter(c => !c.ok);
    const missing = report?.findings.some(f => f.task === row.id && !f.present);
    const fileError=files.some(f=>f.failed) || !!bad.length || missing || integrity==="CHANGED" || operation?.format==="INVALID";
    const error=fileError || operation?.technical==="FAIL" || row.status==="failed";
    if (!files.length || row.advisorUnknown) issues.push("output paths incomplete; declare files");
    if (!task.files?.length && files.length) issues.push("no declared baseline; inspect diff");
    if (files.some(f => f.state === "unchanged")) issues.push("unchanged deliverable; inspect diff");
    if (files.some(f => f.problem)) issues.push("inspect file diagnostics");
    if (row.replacedInputs?.length) issues.push("input replaced; review required");
    if (missing) issues.push("missing contract deliverable");
    if (report?.checksSkipped || report?.providesSkipped) issues.push("contract incomplete");
    if (bad.length) issues.push("contract failed");
    if(operation){
      if(operation.reason)issues.push(operation.reason);
      const exec=row.judge?.execution;
      const shell=exec?.shells.length===1 ? exec.shells[0] : undefined;
      if(operation.format==="VALID" && operation.technical==="FAIL")issues.push("operation reported FAIL");
      if(!exec || exec.omitted || exec.shellCalls!==1 || row.tools.byTool["os.shell.run"]!==1 ||
          !shell || shell.exitCode===null || shell.exitCode!==operation.exitCode || shell.timedOut!==false)
        issues.push("operation shell receipt unconfirmed");
    } else if ((!checks.length || !atChecks) && files.some(f => !docs.has(extname(f.name).toLowerCase()))) {
      issues.push("missing authorized contract.checks; delegate targeted verification only");
    }
    const own=new Set((task.files??[]).map(n=>local(dir,n)));
    const owned=files.filter(f=>own.has(f.name));
    const missingBaseline=owned.some(f=>!initial.files.has(f.name) || initial.files.get(f.name)==="unchecked" ||
      (!!atChecks && (!atChecks.files.has(f.name) || atChecks.files.get(f.name)==="unchecked")));
    if(missingBaseline)issues.push("declared baseline unavailable");
    const fileVerdict=owned.some(f=>f.failed) || integrity==="CHANGED" || operation?.format==="INVALID" ? "FAILED" :
      signal.aborted || !own.size || own.has(undefined) || owned.length!==own.size || missingBaseline ||
      owned.some(f=>f.problem || f.state==="unchanged" || changedAtChecks.has(f.name)) ||
      integrity==="UNVERIFIED" ? "PARTIAL" : "VERIFIED";
    if(fileVerdict==="PARTIAL" && !issues.length)issues.push("declared verification incomplete");
    if (row.status !== "ok") issues.push("task " + row.status);
    if (signal.aborted) issues.push("cancelled");
    if(row.delivery?.mismatch)issues.unshift(row.delivery.mismatch);
    const verdict = error ? "FAILED" : issues.length ? "PARTIAL" : "VERIFIED";
    const note = (row.judge?.decision || row.delivery ? "V2.29 disk " : "Advisor V2.29 ") + verdict + " | declared "+fileVerdict+" | scope "+scope.verdict+(operation?" | files "+fileVerdict+" | receipt "+operation.format+" | operation "+(operation.technical??"unknown"):"") + " | " + checks.length + " checks | " +
      issues.join(", ") + " | " + evidenceText(files);
    out.push({
      ...row,
      status: row.status !== "ok" || verdict === "VERIFIED" ? row.status :
        verdict === "FAILED" ? "failed" : "needs_orchestrator",
      advisorReport: { verdict, fileVerdict, scope, ...(operation?{operation}:{}), ...(integrity?{integrity}:{}), files, checks: checks.length, issues, workerStatus: row.status },
      notes: [note, ...(row.notes ?? [])],
      ...(row.status === "ok" && verdict !== "VERIFIED" ? { error: note } : {}),
    });
  }
  return out;
}
