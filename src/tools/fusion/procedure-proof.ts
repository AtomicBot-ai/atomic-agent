import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { maskSecrets } from "../../error-reporting/secret-detector.js";

type Presence = "PRESENT" | "ABSENT" | "UNKNOWN";
export type ListingProof = {
  complete: boolean;
  total: number | null;
  matched: number | null;
  shown: number | null;
  targets: { name: string; state: Presence }[];
};

// Only retain the first child leading to an explicitly declared output.
// Derive evidence from this result, never a later readdir or a model claim.
export function listingProof(
  root: string, path: string, outputs: readonly string[], details: Record<string, unknown>, clipped: boolean,
): ListingProof | undefined {
  if (!path || path === "-" || path === "[outside]") return;
  const folder = path === "." ? "" : path + "/";
  const targets = new Set<string>();
  for (const raw of outputs.slice(0, 64)) {
    const file = raw.replace(/\\/g, "/");
    if (!file.startsWith(folder) || !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(file)
        || file.split("/").some(part => part.startsWith(".") || part.endsWith("."))) continue;
    const child = file.slice(folder.length).split("/")[0]!;
    if (child.length <= 96 && maskSecrets(child) === child &&
        !/token|secret|passwd|password|credential|private|api[_-]?key/i.test(child)) targets.add(child);
    if (targets.size === 16) break;
  }
  if (!targets.size) return;
  const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
  const total = count(details.total), matched = count(details.matched), shown = count(details.shown);
  const observed = typeof details.path === "string" && isAbsolute(details.path)
    ? relative(root, details.path).split(sep).join("/") || "." : null;
  const filter = details.filter as Record<string, unknown> | undefined;
  const entries = details.entries;
  const names = new Set<string>();
  const fold = (s: string) => process.platform === "win32" ? s.toUpperCase() : s;
  const valid = observed === path && relative(resolve(root, path), String(details.path)) === "" &&
    total !== null && matched !== null && shown !== null && shown <= matched && matched <= total &&
    Array.isArray(entries) && shown === entries.length && shown <= 4096 &&
    entries.every(e => {
      if (!e || typeof e.name !== "string" || !e.name || /[\\/\x00]/.test(e.name) ||
          e.name === "." || e.name === ".." || names.has(fold(e.name))) return false;
      names.add(fold(e.name));
      return true;
    });
  const complete = valid && !clipped && !!filter && typeof filter === "object" &&
    filter.pattern === null && filter.kind === null && filter.extensions === null &&
    matched === total && total === shown;
  return { complete, total, matched, shown,
    targets: [...targets].map(name => ({ name,
      state: valid && names.has(fold(name)) ? "PRESENT" : complete ? "ABSENT" : "UNKNOWN" })) };
}

type Fields = {
  shell: "PASS" | "FAIL" | null;
  exitCode: number | null;
  firstIssue: "NONE" | "REPORTED" | null;
  ambiguous: boolean;
};

// Claims never override a process receipt. Only controlled labels enter the trace.
export function terminalFacts(text: string) {
  const sha256 = createHash("sha256").update(text, "utf8").digest("hex");
  const fields: Fields = { shell: null, exitCode: null, firstIssue: null, ambiguous: false };
  let repeats=0, descriptions=0;
  if (text.length > 131072) return {sha256, fields:null, layout:"oversize", repeats, descriptions, fieldIssue:"LIMIT"};
  const lines=text.split(/\r\n?|\n/);
  const header=/^SHELL=(?:PASS|FAIL)$/.test(lines[0]??"") &&
    /^EXIT=-?(?:0|[1-9]\d{0,9})$/.test(lines[1]??"") &&
    /^FIRST_ISSUE=(?:NONE|REPORTED)$/.test(lines[2]??"");
  let issue:string|null=null;
  type Key=Exclude<keyof Fields,"ambiguous">;
  const seen=new Set<Key>();
  function add<K extends Key>(key:K,value:Fields[K]){
    if(value===null) issue??="INVALID";
    else if(seen.has(key)){
      if(fields[key]!==value) issue="CONFLICT";
      else repeats++;
    } else fields[key]=value;
    seen.add(key);
  }
  let fence="";
  for(const [index,raw] of lines.entries()){
    const mark=raw.match(/^\s*(\x60{3,}|~{3,})/)?.[1];
    if(mark){
      if(!fence)fence=mark;
      else if(mark[0]===fence[0] && mark.length>=fence.length)fence="";
      continue;
    }
    if(fence || (!header && /^(?: {4}|\t)/.test(raw)))continue;
    const line=raw.trim().replace(/^[-*]\s+/,"").replace(/\*\*|\x60/g,"");
    const kv=/^(shell|esito(?: shell)?|exit(?:[ _]?code)?|codice di uscita|prima anomalia|first[ _]issue)\s*([:=])\s*(.*)$/i.exec(line);
    if(!kv)continue;
    const key=kv[1]!.toLowerCase(), value=kv[3]!.trim();
    if(/^(?:shell|esito)/.test(key)){
      const match=/^(pass|ok|success|completat[ao]|fail|failed|fallit[ao])(?:\s*[,|]\s*exit(?:[ _]?code)?[\s:=]+(-?\d{1,10}))?[.!]?$/i.exec(value);
      if(!match && header && index>=3 && key.startsWith("esito") && kv[2]===":" && value){
        // A descriptive heading is not a second machine field. Explicit
        // status and exit assertions within that heading still count.
        descriptions++;
        for(const m of value.matchAll(/\b(pass|ok|success|completat[ao]|fail|failed|fallit[ao])\b/gi))
          add("shell",/^f/i.test(m[1]!)?"FAIL":"PASS");
        for(const m of value.matchAll(/\b(?:exit(?:[ _]?code)?|codice di uscita)[\s:=]+(-?\d+)\b/gi))
          add("exitCode",m[1]!.length<=11?Number(m[1]):null);
        for(const m of value.matchAll(/\bfirst[ _]issue\s*[:=]\s*(\w+)/gi))
          add("firstIssue",/^none$/i.test(m[1]!)?"NONE":/^reported$/i.test(m[1]!)?"REPORTED":null);
        continue;
      }
      add("shell", !match ? null : /^f/i.test(match[1]!) ? "FAIL" : "PASS");
      if(match?.[2])add("exitCode",Number(match[2]));
    } else if(/^(?:exit|codice)/.test(key)){
      add("exitCode",/^-?\d{1,10}$/.test(value)?Number(value):null);
    } else {
      add("firstIssue",/^(?:none|nessun[ao]?|null|assente)(?:\s*\((?:nessun (?:errore|warning|ripristino(?: innescato)?)(?:,\s*)?)+\))?[.!]?$/i.test(value)
        ?"NONE":/^(?:reported|present|presente|segnalata)$/i.test(value)?"REPORTED":null);
    }
  }
  const layout=header?"header":seen.size?"labels":"absent";
  if(fields.shell && fields.exitCode!==null && (fields.shell==="PASS")!==(fields.exitCode===0)) issue??="INCONSISTENT";
  if(issue){
    fields.ambiguous=true;
    fields.shell=fields.exitCode=fields.firstIssue=null;
  }
  return {sha256,fields:seen.size?fields:null,layout,repeats,descriptions,fieldIssue:issue};
}
