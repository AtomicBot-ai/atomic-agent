import {createHash} from "node:crypto";

type Fields = {
  shell:"PASS"|"FAIL"|null;
  exitCode:number|null;
  firstIssue:"NONE"|"REPORTED"|null;
  ambiguous:boolean;
};
type Key=Exclude<keyof Fields,"ambiguous">;
export type ReceiptDiagnostic={
  line:number|null;
  field:Key|"header"|"reply";
  reason:"CONFLICT"|"AMBIGUOUS_EXIT"|"INVALID_VALUE"|"INCONSISTENT"|"LIMIT"|
    "MISSING_FIELD"|"NO_HEADER"|"EXIT_MISMATCH"|"ISSUE_MISMATCH"|"REPLY_MISMATCH";
};

const status=/^(pass|ok|success|completat[ao]|fail|failed|fallit[ao])(?:\s*[,|]\s*exit(?:[ _]?code)?[\s:=]+(-?\d{1,10}))?[.!]?$/i;
const label=/^(shell|esito(?: shell)?|exit(?:[ _]?code)?|codice di uscita|prima anomalia|first[ _]issue)\s*([:=])\s*(.*)$/i;
const issueNone=/^(?:none|nessun[ao]?|null|assente)(?:\s*\((?:nessun (?:errore|warning|ripristino(?: innescato)?)(?:,\s*)?)+\))?[.!]?$/i;

// Only an exact three-line header can attest the result. Inspect the remaining
// text for contrary assertions without treating every number as a process exit.
const unit=/^\s+(?:file|files|cartelle|directory|digest|impronte|sorgenti|record|blob|ricevute|error[ei]|errors?|warning|warnings|avvisi|controlli|checks?|test|modificati|nuovi|copie|parti|byte|ms|s|secondi|righe|passi|voci|elementi|candidati)\b/i;
const count=/\b(?:file|files|cartelle|directory|digest|impronte|sorgenti|record|blob|ricevute|controlli|checks?|test|righe|passi|voci|elementi|candidati|durata|verificat[ie]|totale)\s*[:=]?\s*$/i;
const uncertain=/[?±]|(?:^|\s)\/\s*[-+]?\d|\b(?:or|oppure|o\s+(?:meno|due|uno|zero|tre|altro)|e\s+poi\s+(?:meno|due|uno|zero|tre)|forse|maybe|unknown|alternativ[aoe]|incert[oa]|sconosciut[oa]|non confermato|senza conferma|altro codice|codice alternativo)\b/i;
function ambiguousTail(tail:string):boolean{
  if(!tail)return false;
  if(!/^[\s,;:.!|()[\]\u2013\u2014-]/.test(tail) || /^[.,]\d|^-[0-9]|^\.\./.test(tail))return true;
  if(uncertain.test(tail))return true;
  const rest=tail.replace(/\b(?:sha-?256|[A-Za-z]+\d+(?:\.\d+)+|[a-f0-9]{40}|[a-f0-9]{64})\b/gi,"")
    .replace(/\b(?:exit(?:[ _]?code)?|codice di uscita)[\s:=]+-?\d{1,10}\b/gi,"");
  for(const match of rest.matchAll(/(?:^|[^\w])([-+]?\d+)(\/\d+|[.,]\d+)?\b/g)){
    const after=rest.slice(match.index+match[0].length);
    const before=rest.slice(Math.max(0,match.index-45),match.index+match[0].length-match[1]!.length-(match[2]?.length??0));
    if(/(?:\b(?:o|poi|oppure|or|altrimenti|anche codice|invece)|\/)\s*$/i.test(before))return true;
    if(unit.test(after) || count.test(before) || /^\s*%/.test(after))continue;
    if(match[2]?.startsWith("/") && /^[1-9]/.test(match[1]!) && /^\/[1-9]/.test(match[2]) &&
       (match[1]===match[2].slice(1) || /[A-Za-z]/.test(before)))continue;
    // A count in a separate explanatory sentence has no exit label.
    if(/[.)\]]\s+[A-Za-z]/.test(before) && !/\b(?:exit|codice|code|ritorno|return)\b/i.test(before))continue;
    return true;
  }
  return false;
}

// An inline prose heading ("Dettaglio exit: completamento regolare") has no
// numeric claim. A line starting with EXIT, an equals sign or a doubtful
// assertion still uses the stricter path.
function proseLabel(raw:string,word:string,rest:string){
  return raw.includes(":") && !raw.includes("=") && /^[a-z]+$/i.test(word) &&
    !/^(?:meno|zero|uno|due|tre|quattro|cinque|sei|sette|otto|nove|one|two|error|errore|failed?|fail|fallit[ao]|negativ[ao]|incerto|unknown|sconosciut[ao]|non|none|null|nd|forse|alternativ[ao]|nullo|assente|invalid|invalido)$/i.test(word) &&
    !uncertain.test(rest) && !/^\s*(?:[:=]\s*)?[-+]?\d/.test(rest);
}

export function terminalFacts(text:string){
  const sha256=createHash("sha256").update(text,"utf8").digest("hex");
  let diagnostic:ReceiptDiagnostic|null=null;
  const diagnostics:ReceiptDiagnostic[]=[];
  const recorded=new Set<string>();
  function record(item:ReceiptDiagnostic){
    const key=[item.line,item.field,item.reason].join("/");
    if(!recorded.has(key)){recorded.add(key);diagnostics.push(item);}
  }
  const fields:Fields={shell:null,exitCode:null,firstIssue:null,ambiguous:false};
  let repeats=0, descriptions=0;
  if(text.length>131072){
    const limit:ReceiptDiagnostic={line:null,field:"reply",reason:"LIMIT"};
    return {sha256,headerFields:null,fields:null,layout:"oversize",repeats,descriptions,fieldIssue:"LIMIT",
      diagnostic:limit,diagnostics:[limit]};
  }
  const lines=text.split(/\r\n?|\n/);
  const header=/^SHELL=(?:PASS|FAIL)$/.test(lines[0]??"") &&
    /^EXIT=-?(?:0|[1-9]\d{0,9})$/.test(lines[1]??"") &&
    /^FIRST_ISSUE=(?:NONE|REPORTED)$/.test(lines[2]??"");
  let issue:string|null=null;
  const seen=new Set<Key>();
  let line=0,exitLine:number|null=null;

  function invalid(field:Key,reason:ReceiptDiagnostic["reason"]="INVALID_VALUE"){
    record({line,field,reason});
    if(issue && (reason!=="CONFLICT" || issue==="CONFLICT"))return;
    diagnostic={line,field,reason};
    issue=reason==="CONFLICT"?"CONFLICT":"INVALID";
  }
  function add<K extends Key>(key:K,value:Fields[K]){
    if(value===null)invalid(key);
    else if(seen.has(key)){
      if(fields[key]!==value)invalid(key,"CONFLICT");
      else repeats++;
    }else{
      fields[key]=value;
      if(key==="exitCode")exitLine=line;
    }
    seen.add(key);
  }
  // The strict header is consumed once. Body text can corroborate or
  // contradict those fields, but cannot supply a missing header.
  if(header){
    line=1;add("shell",lines[0]==="SHELL=PASS"?"PASS":"FAIL");
    line=2;add("exitCode",Number(lines[1]!.slice(5)));
    line=3;add("firstIssue",lines[2]==="FIRST_ISSUE=NONE"?"NONE":"REPORTED");
  }
  const headerFields=header?{...fields}:null;
  function inspect(value:string,scanStatus:boolean){
    let end:number|undefined;
    for(const embedded of value.matchAll(/\b(?:exit(?:[ _]?code)?|codice di uscita)(?:\s*[:=]\s*|\s+)-?\d+\b/gi)){
      if(end!==undefined && ambiguousTail(value.slice(end,embedded.index)))invalid("exitCode","AMBIGUOUS_EXIT");
      end=embedded.index+embedded[0].length;
    }
    if(end!==undefined && ambiguousTail(value.slice(end)))invalid("exitCode","AMBIGUOUS_EXIT");
    if(scanStatus)for(const m of value.matchAll(/\b(pass|ok|success|completat[ao]|fail|failed|fallit[ao])\b/gi))
      add("shell",/^f/i.test(m[1]!)?"FAIL":"PASS");
    for(const m of value.matchAll(/\b(exit(?:[ _]?code)?|codice di uscita|first[ _]issue|prima anomalia|shell|esito(?: shell)?)\s*[:=]\s*([^\s,;|)\]]*)/gi)){
      const k=m[1]!.toLowerCase(),v=m[2]!.replace(/[.!]$/,"");
      if(/^(?:exit|codice)/.test(k) && header && proseLabel(m[0],v,value.slice(m.index+m[0].length).split(/[.;\n]/,1)[0]!)){
        descriptions++;
        continue;
      }
      if(/^(?:exit|codice)/.test(k))add("exitCode",/^-?(?:0|[1-9]\d{0,9})$/.test(v)?Number(v):null);
      else if(/^(?:first|prima)/.test(k))add("firstIssue",issueNone.test(v)?"NONE":/^(?:reported|present|presente|segnalata)$/i.test(v)?"REPORTED":null);
      else if(!scanStatus || !status.test(v))add("shell",!status.test(v)?null:/^f/i.test(v)?"FAIL":"PASS");
    }
    for(const m of value.matchAll(/\b(?:exit(?:[ _]?code)?|codice di uscita)\s+(-?\d+)\b/gi))
      add("exitCode",/^-?(?:0|[1-9]\d{0,9})$/.test(m[1]!)?Number(m[1]):null);
  }
  let fence="";
  for(let i=header?3:0;i<lines.length;i++){
    line=i+1;
    const raw=lines[i]!;
    const mark=raw.match(/^\s*(\x60{3,}|~{3,})/)?.[1];
    if(mark){
      if(!fence)fence=mark;
      else if(mark[0]===fence[0] && mark.length>=fence.length)fence="";
      continue;
    }
    if(fence || (!header && /^(?: {4}|\t)/.test(raw)))continue;
    const clean=raw.trim().replace(/^[-*]\s+/,"").replace(/\*\*|\x60/g,"");
    const kv=label.exec(clean);
    if(!kv){
      if(header)inspect(clean,false);
      continue;
    }
    const key=kv[1]!.toLowerCase(),value=kv[3]!.trim();
    if(/^(?:shell|esito)/.test(key)){
      const m=status.exec(value);
      if(!m && header && key.startsWith("esito") && kv[2]===":" && value){
        descriptions++;
        inspect(value,true);
      }else{
        add("shell",!m?null:/^f/i.test(m[1]!)?"FAIL":"PASS");
        if(m?.[2])add("exitCode",Number(m[2]));
        if(!m && header)inspect(value,false);
      }
    }else if(/^(?:exit|codice)/.test(key)){
      const numeric=/^(-?(?:0|[1-9]\d{0,9}))(?!\d)(.*)$/.exec(value);
      if(!numeric || (!header && numeric[2])){
        add("exitCode",null);
        if(header)inspect(value,false);
        continue;
      }
      const tail=numeric[2]!;
      if(tail && ambiguousTail(tail))invalid("exitCode","AMBIGUOUS_EXIT");
      add("exitCode",Number(numeric[1]));
      if(tail){descriptions++;inspect(tail,true);}
    }else{
      add("firstIssue",issueNone.test(value)?"NONE":/^(?:reported|present|presente|segnalata)$/i.test(value)?"REPORTED":null);
      if(header)inspect(value,false);
    }
  }
  const layout=header?"header":seen.size?"labels":"absent";
  if(fields.shell && fields.exitCode!==null && (fields.shell==="PASS")!==(fields.exitCode===0)){
    const inconsistent:ReceiptDiagnostic={line:exitLine,field:"exitCode",reason:"INCONSISTENT"};
    record(inconsistent);
    if(issue!=="CONFLICT"){issue="INCONSISTENT";diagnostic=inconsistent;}
  }
  if(issue){
    fields.ambiguous=true;
    fields.shell=fields.exitCode=fields.firstIssue=null;
  }
  return {sha256,headerFields,diagnostics,fields:seen.size?fields:null,layout,repeats,descriptions,fieldIssue:issue,diagnostic:diagnostic as ReceiptDiagnostic|null};
}
