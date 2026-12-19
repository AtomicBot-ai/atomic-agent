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
