import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readKnowledge,saveKnowledge,projectReference,forgetKnowledge} from '../out/main/project-knowledge.js';
import {turnProject} from '../out/main/projects-store.js';

const p = {id:'p1',folder:'/mods',name:'Mods',instructions:'keep'};
const data = {notes:'notes',automatic:true,files:[{name:'rules.md',text:'x'.repeat(40000)+' tungsten furnace recipe'}]};
function scratch(t){
  const root=mkdtempSync(join(tmpdir(),'fw-sources-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
test('new and existing chats retrieve later matching chunks within the project',async t=>{
  const root=scratch(t);
  await saveKnowledge(root,p,data);
  for(const sessionId of [null,'chat']){
    const project=turnProject({projects:[p],chats:{chat:p.id}},{sessionId,projectId:p.id,windowDir:'/home',remote:false}).project;
    const text=await projectReference(root,project,false,'tungsten');
    assert.match(text,/tungsten furnace/);
    assert.match(text,/notes/);
    assert.ok(text.length<=7800);
  }
  for(const scope of [null,{...p,id:'p2'},{...p,folder:'/other'}])
    assert.equal(await projectReference(root,scope,false,'tungsten'),'');
  assert.equal(await projectReference(root,p,true,'tungsten'),'');
  await forgetKnowledge(root,p);
  assert.equal(await readKnowledge(root,p),null);
});
test('disabled sources remain private and failed replacement preserves the previous snapshot',async t=>{
  const root=scratch(t);
  const disabled={...data,automatic:false};
  await saveKnowledge(root,p,disabled);
  await assert.rejects(saveKnowledge(root,p,{...data,files:[...data.files,...data.files]}));
  assert.deepEqual(await readKnowledge(root,p),disabled);
  assert.equal(await projectReference(root,p,false,'tungsten'),'');
});
test('continuation balances pinned, workflow, state and query hits across 79 files',async t=>{
  const root=scratch(t);
  const files=Array.from({length:75},(_,i)=>({name:i+'/README.md',text:'continue '.repeat(900)}));
  files.push({name:'UPDATED-FORGEWORKS-PROJECT-RULES.md',text:'other '.repeat(5000)+'\n## 16. Continue work'},
    {name:'FORGEWORKS-PROJECT-STATE.md',text:'open objectives'},
    {name:'custom.md',text:'my scope',pinned:true},
    {name:'scripts.lua',text:'tungsten'});
  await saveKnowledge(root,p,{...data,files});
  const names=[];
  const ref=await projectReference(root,p,false,'cont tungsten',undefined,names);
  for(const term of ['my scope','16. Continue','open objectives','tungsten']) assert.ok(ref.includes(term),term);
  assert.equal(names.length,new Set(names).size);
  assert.deepEqual(ref.split('\n').slice(1).map(row=>JSON.parse(row).name).filter(Boolean),names);
  assert.ok(ref.length<=7800);
});
test('working links shadow the exact extracted path and inherit snapshot priority',async t=>{
  const {retrieve}=await import('../out/main/project-knowledge.js');
  const files=[{name:'ore/data.lua',text:'stale',pinned:true},
    {name:'Imported-abcdef/ore/data.lua',text:'current',linked:true},
    {name:'other/data.lua',text:'different mod'}];
  const names=[];
  const result=retrieve({...data,files},'cont',names);
  assert.equal(names[0],files[1].name);
  assert.match(result,/different mod/);
  assert.doesNotMatch(result,/stale/);
  files[1].unavailable=true;
  assert.doesNotMatch(retrieve({...data,files},'cont'),/current|stale/);
});
