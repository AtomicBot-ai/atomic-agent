import { createHash, randomUUID } from "node:crypto";
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

type Phase = "reserved" | "prepared" | "linking" | "linked" | "detached";
type Identity = {dev: bigint; ino: bigint; birthtimeNs: bigint};
type Ticket = { id:string; attempt:string; temp:string };
type Row = { id:string; attempt:string; owner:number; phase:Phase; identity:string|null; digest:string; size:number };
type Outcome = "none" | "active" | "held" | "discarded" | "published";
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const identity = (stat: Identity) => [stat.dev,stat.ino,stat.birthtimeNs].join(":");
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

function destination(root:string, output:string) {
  const target=resolve(root,output);
  const name=relative(root,target);
  if (!name || isAbsolute(name) || name.split(sep).join("/")!==output ||
      name.split(sep).some(part=>part.startsWith(".") || /^(node_modules|__pycache__|credentials?\.json|secrets?\.json)$/i.test(part)) ||
      /[\u0000-\u001f:*?<>|]/.test(name)) throw Error("Invalid publication destination");
  const base=realpathSync.native(root);
  const parent=realpathSync.native(dirname(target));
  if (relative(base,parent)!==relative(resolve(root),dirname(target))) throw Error("Moved publication parent");
  const full=join(base,name);
  return {target, id:hash(process.platform==="win32" ? full.toLowerCase() : full)};
}

function alive(pid:number) {
  if (pid===0) return false;
  try { process.kill(pid,0); return true; }
  catch(e) { return (e as NodeJS.ErrnoException).code!=="ESRCH"; }
}

// Missing and mismatched are different outcomes. A mismatched sibling
// must never be treated as ours, even if its contents happen to match.
function verified(path:string, row:Row):number | undefined {
  let s;
  try { s=lstatSync(path,{bigint:true}); }
  catch(e) { if (missing(e)) return; throw e; }
  if (!s.isFile() || !s.ino || !row.identity || identity(s)!==row.identity ||
      s.size!==BigInt(row.size) || s.size>16384n || s.nlink>2n) throw Error("Identity changed");
  const fd=openSync(path,"r");
  try {
    const info=fstatSync(fd,{bigint:true});
    if (identity(info)!==row.identity || info.size!==s.size || info.nlink!==s.nlink ||
        hash(readFileSync(fd))!==row.digest) throw Error("Content changed");
    const now=lstatSync(path,{bigint:true});
    if (!now.isFile() || identity(now)!==row.identity || now.nlink!==s.nlink) throw Error("Name changed");
    return Number(s.nlink);
  } finally { closeSync(fd); }
}

/**
 * Private per-profile publication intents. No prompt, path, candidate
 * text or approval can be recovered from a record. The caller supplies
 * the destination from the workspace. Recovery never creates a result.
 */
export class PublicationJournal {
  constructor(private readonly stateDir:string) {}

  private transaction<T>(work:(db:DatabaseSync)=>T):T {
    const dir=join(this.stateDir,"operations");
    mkdirSync(dir,{recursive:true,mode:0o700});
    const db=new DatabaseSync(join(dir,"publications.sqlite"));
    try {
      db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
      db.exec("CREATE TABLE IF NOT EXISTS publications (id TEXT PRIMARY KEY, attempt TEXT, owner INTEGER, phase TEXT, identity TEXT, digest TEXT, size INTEGER, updated INTEGER)");
      const result=work(db);
      db.exec("COMMIT");
      return result;
    } finally { db.close(); }
  }

  outstanding() {
    return this.transaction(db=>db.prepare("SELECT id,phase,updated FROM publications ORDER BY updated").all());
  }

  reserve(root:string,output:string,content:string): Ticket {
    const {target,id}=destination(root,output);
    const attempt=randomUUID();
    this.transaction(db=>db.prepare("INSERT INTO publications VALUES(?,?,?,'reserved',NULL,?,?,?)")
      .run(id,attempt,process.pid,hash(content),Buffer.byteLength(content),Date.now()));
    return {id,attempt,temp:join(dirname(target),".atomic-"+attempt+".tmp")};
  }

  advance(t:Ticket,phase:Exclude<Phase,"reserved">,file?:Identity) {
    const from={prepared:"reserved",linking:"prepared",linked:"linking",detached:"linked"}[phase];
    if (phase==="prepared" && !file?.ino) throw Error("No stable file identity");
    const n=this.transaction(db=>db.prepare(
      "UPDATE publications SET phase=?,identity=COALESCE(?,identity),updated=? WHERE id=? AND attempt=? AND phase=? AND owner=?")
      .run(phase,file?identity(file):null,Date.now(),t.id,t.attempt,from,process.pid).changes);
    if (n!==1) throw Error("Stale publication");
  }

  finish(t:Ticket,uncertain=false) {
    this.transaction(db=>db.prepare(uncertain ?
      "UPDATE publications SET owner=0 WHERE id=? AND attempt=? AND owner=?" :
      "DELETE FROM publications WHERE id=? AND attempt=? AND owner=?").run(t.id,t.attempt,process.pid));
  }

  reconcile(root:string,output:string):Outcome {
    try {
      const {id,target}=destination(root,output);
      return this.transaction<Outcome>(db=>{
        const row=db.prepare("SELECT * FROM publications WHERE id=?").get(id) as Row | undefined;
        if (!row) return "none";
        if (alive(row.owner)) return "active";
        if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.attempt)) return "held";
        const temp=join(dirname(target),".atomic-"+row.attempt+".tmp");
        const outputLinks=verified(target,row);
        const tempLinks=verified(temp,row);
        const pre=row.phase==="reserved" || row.phase==="prepared";
        const after=row.phase==="linked" || row.phase==="detached";
        if (!pre && !after && row.phase!=="linking") return "held";
        // Losing the destination after the link boundary is ambiguous.
        if (pre ? outputLinks!==undefined : outputLinks===undefined) return "held";
        if (tempLinks!==undefined && (row.phase==="detached" || tempLinks!==(pre?1:2))) return "held";
        if (!pre && outputLinks!==(tempLinks===undefined?1:2)) return "held";
        if (destination(root,output).id!==id) return "held";
        if (tempLinks!==undefined) {
          if (verified(temp,row)!==tempLinks) return "held";
          unlinkSync(temp);
        }
        if (verified(target,row)!==(pre?undefined:1)) return "held";
        db.prepare("DELETE FROM publications WHERE id=? AND attempt=?").run(id,row.attempt);
        return pre?"discarded":"published";
      });
    } catch { return "held"; }
  }
}
