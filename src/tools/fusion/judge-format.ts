import { inconsistentVote } from "./review-context.js";
import type { ResponseFormatJsonSchema } from "../../llm/provider/completion-types.js";

export type JudgeFormat = { grammar:string; responseFormat:ResponseFormatJsonSchema };
const votes = ["PASS","FAIL","PARTIAL","INSUFFICIENT_EVIDENCE"];

// Generate the constrained decoder from trusted checklist IDs, never prompt text.
export function judgeFormat(questions:readonly {id:string}[], evidence:boolean):JudgeFormat {
  const ids = questions.map(q=>q.id);
  const fields: Record<string,unknown> = {
    id:{type:"string",enum:ids}, why:{type:"string"},
    ...(evidence ? {verdict:{type:"string",enum:votes},
      quote:{type:["string","null"]},actionIds:{type:["array","null"],items:{type:"string"}}}
      : {pass:{type:"boolean"}})
  };
  const responseFormat:ResponseFormatJsonSchema={name:evidence?"atomic_evidence":"atomic_judge",strict:true,
    schema:{type:"object",additionalProperties:false,required:["items"],properties:{
      items:{type:"array",minItems:ids.length,maxItems:ids.length,items:{
        type:"object",additionalProperties:false,properties:fields,required:Object.keys(fields)
      }}
    }}};
  const lit=(s:string)=>JSON.stringify(s);
  const entries=ids.map(id=>lit('{"id":'+lit(id)+(evidence?',"verdict":"':',"pass":'))+
    (evidence?' vote '+lit('","why":')+' string quote? refs? ':' boolean '+lit(',"why":')+' string ')+lit('}')).join(' "," ');
  const grammar='root ::= '+lit('{"items":[')+' '+entries+' '+lit(']}')+'\n'+String.raw`boolean ::= "true" | "false"
vote ::= "PASS" | "FAIL" | "PARTIAL" | "INSUFFICIENT_EVIDENCE"
string ::= "\"" ([^"\\\x00-\x1F] | "\\" ["\\/bfnrt])* "\""
quote ::= ",\"quote\":" string
refs ::= ",\"actionIds\":[" ref ("," ref)* "]"
ref ::= "\"E" [0-9]+ "\""`;
  return {grammar,responseFormat};
}

export function validVotes(rows:unknown,ids:readonly string[],evidence:boolean):boolean {
  if(!Array.isArray(rows) || rows.length!==ids.length)return false;
  const pending=new Set(ids);
  return rows.every(row=>{
    if(!row || !pending.delete(row.id) || typeof row.why!=="string" || !row.why.trim())return false;
    if(inconsistentVote(evidence ? row.verdict : row.pass ? "PASS" : "FAIL",row.why))return false;
    if(!evidence)return typeof row.pass==="boolean" && Object.keys(row).every(k=>["id","pass","why"].includes(k));
    return votes.includes(row.verdict) && Object.keys(row).every(k=>["id","verdict","why","quote","actionIds"].includes(k))
      && (row.quote==null || typeof row.quote==="string")
      && (row.actionIds==null || (Array.isArray(row.actionIds) && row.actionIds.every((s:unknown)=>typeof s==="string")));
  });
}
