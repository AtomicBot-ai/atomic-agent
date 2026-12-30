import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublicationJournal } from "./publication-journal.js";
import { ResultDelivery } from "./result-delivery.js";

let dir: string;
let state: string;
let target: string;
let journal: PublicationJournal;
const name="result.txt";
const value="17.501";
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"proof-output-"));
  state=mkdtempSync(join(tmpdir(),"proof-state-"));
  target=join(dir,name);
  journal=new PublicationJournal(state);
});
afterEach(()=>{
  vi.restoreAllMocks();
  rmSync(dir,{recursive:true,force:true});
  rmSync(state,{recursive:true,force:true});
});

function prepared(){
  const t=journal.reserve(dir,name,value);
  writeFileSync(t.temp,value,{flag:"wx"});
  journal.advance(t,"prepared",lstatSync(t.temp,{bigint:true}));
  return t;
}

describe("publication receipts",()=>{
  it("leaves a live attempt alone, including after a reopen",()=>{
    const t=prepared();
    expect(new PublicationJournal(state).reconcile(dir,name)).toBe("active");
    expect(()=>journal.reserve(dir,name,value)).toThrow();
    expect(readFileSync(t.temp,"utf8")).toBe(value);
    expect(JSON.stringify(journal.outstanding())).not.toContain(name);
    expect(JSON.stringify(journal.outstanding())).not.toContain(value);
  });
  it("discards only the unlinked, verified private temporary file",()=>{
    const t=prepared();
    journal.finish(t,true);
    expect(journal.reconcile(dir,"else.txt")).toBe("none");
    expect(journal.reconcile(dir,name)).toBe("discarded");
    expect(readdirSync(dir)).toEqual([]);
    expect(journal.reconcile(dir,name)).toBe("none");
  });
  it.each(["linking","linked","unlinked","detached"])("recognizes the committed file at %s without another write",phase=>{
    const t=prepared();
    journal.advance(t,"linking");
    linkSync(t.temp,target);
    if(phase!=="linking") journal.advance(t,"linked");
    if(phase==="detached" || phase==="unlinked") unlinkSync(t.temp);
    if(phase==="detached") journal.advance(t,"detached");
    const stat=lstatSync(target,{bigint:true});
    journal.finish(t,true);
    expect(new PublicationJournal(state).reconcile(dir,name)).toBe("published");
    expect(readFileSync(target,"utf8")).toBe(value);
    expect(lstatSync(target,{bigint:true}).ino).toBe(stat.ino);
    expect(readdirSync(dir)).toEqual([name]);
    expect(journal.reconcile(dir,name)).toBe("none");
  });
  it.each(["tampered","same-bytes-new-file","lost-output","third-link","changed-temp"])(
    "holds an uncertain artifact: %s",kind=>{
      const t=prepared();
      journal.advance(t,"linking");
      linkSync(t.temp,target);
      journal.advance(t,"linked");
      if(kind==="tampered") writeFileSync(target,"17.502");
      if(kind==="same-bytes-new-file"){ unlinkSync(target); writeFileSync(target,value); }
      if(kind==="lost-output") unlinkSync(target);
      if(kind==="third-link") linkSync(target,join(dir,"sibling"));
      if(kind==="changed-temp"){ renameSync(t.temp,join(dir,"renamed")); writeFileSync(t.temp,value); }
      journal.finish(t,true);
      const before=readdirSync(dir);
      expect(journal.reconcile(dir,name)).toBe("held");
      expect(readdirSync(dir)).toEqual(before);
      expect(journal.outstanding()).toHaveLength(1);
      expect(()=>journal.reserve(dir,name,value)).toThrow();
    });
  it("leaves a file created before its identity was recorded untouched",()=>{
    const t=journal.reserve(dir,name,value);
    writeFileSync(t.temp,value);
    journal.finish(t,true);
    expect(journal.reconcile(dir,name)).toBe("held");
    expect(readFileSync(t.temp,"utf8")).toBe(value);
    expect(journal.reconcile(dir,"../result.txt")).toBe("held");
  });
  it("does not apply an obsolete receipt to a newer reservation",()=>{
    const t=prepared();
    journal.finish(t,true);
    expect(journal.reconcile(dir,name)).toBe("discarded");
    const next=prepared();
    journal.finish(t);
    expect(()=>journal.advance(t,"linking")).toThrow();
    expect(journal.outstanding()).toHaveLength(1);
    expect(next.attempt).not.toBe(t.attempt);
  });
  it.each([true,false])("records the publication through the callback, success=%s",async ok=>{
    const result=new ResultDelivery(dir,name,s=>s,async()=>true,state);
    const commit=vi.fn(async()=>{
      expect(journal.outstanding()[0]?.phase).toBe("detached");
      if(!ok) throw Error("interrupted");
    });
    result.hold(target,value,value,commit);
    expect(await result.publish(()=>true)).toBe(ok);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(journal.reconcile(dir,name)).toBe(ok?"none":"published");
    expect(await result.publish(()=>true)).toBe(false);
    expect(readFileSync(target,"utf8")).toBe(value);
  });
  it("never links if the profile cannot keep an intent",async()=>{
    const blocked=join(state,"blocked");
    writeFileSync(blocked,"file");
    const result=new ResultDelivery(dir,name,s=>s,async()=>true,blocked);
    result.hold(target,value,value,async()=>{});
    expect(await result.publish(()=>true)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});
