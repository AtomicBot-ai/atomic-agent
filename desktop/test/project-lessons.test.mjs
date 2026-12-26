import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cleanLessons,relevantLessons} from '../out/main/project-lessons.js';
import {projectReference,saveKnowledge,readKnowledge} from '../out/main/project-knowledge.js';
import sources from '../renderer/project-sources.js';

const fix={kind:'fix',text:'Replace obsolete furnace prototype',enabled:true};
const convention={kind:'convention',text:'Run the complete suite',enabled:true};
test('only same-project finished results with summaries become review options',()=>{
  const job={status:'done',task:'build',summary:'compiled'};
  const items=sources.suggestions([{projectId:'other',workers:[job]},
    {projectId:'mine',workers:[job,{...job,status:'working'},{...job,summary:''},{...job,status:'failed'}]}],'mine');
  assert.equal(items.length,2);
  assert.equal(items[0].text,'build\ncompiled');
  assert.match(items[1].label,/failed/);
});
test('matching, max count, budget and explicit enablement',()=>{
  const list=[fix,convention,{...fix,text:'furnace ignored',enabled:false}];
  assert.equal(relevantLessons(list,'unrelated').length,1);
  const result=relevantLessons(list,'FURNACE');
  assert.equal(result.length,2);
  assert.match(result[0],/prototype/);
  assert.doesNotMatch(result.join(''),/ignored/);
  const many=Array.from({length:10},(_,i)=>({...fix,text:'furnace '+i+'x'.repeat(1170)}));
  assert.ok(relevantLessons(many,'furnace').join('\n').length<=2600);
  assert.equal(relevantLessons(Array(5).fill(fix),'furnace').length,3);
});
test('invalid and duplicate entries rejected, unknown enablement stays off',()=>{
  assert.throws(()=>cleanLessons([fix,{...fix,text:fix.text.toUpperCase()}]));
  for(const bad of [{...fix,text:''},{...fix,kind:'bad'},{...fix,text:'x'.repeat(1201)}])
    assert.throws(()=>cleanLessons([bad]));
  assert.equal(cleanLessons([{...fix,enabled:'true'}])[0].enabled,false);
});
test('lessons survive a reload, respect scope and can be removed independently',async t=>{
  const root=mkdtempSync(join(tmpdir(),'lessons-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const project={id:'mine',folder:'/project'};
  const data={files:[],notes:'',automatic:true,lessons:[fix]};
  await saveKnowledge(root,project,data);
  assert.deepEqual(await readKnowledge(root,project),data);
  assert.match(await projectReference(root,project,false,'furnace'),/prototype/);
  assert.equal(await projectReference(root,project,true,'furnace'),'');
  assert.equal(await projectReference(root,{...project,id:'other'},false,'furnace'),'');
  await saveKnowledge(root,project,{...data,automatic:false});
  assert.equal(await projectReference(root,project,false,'furnace'),'');
  await saveKnowledge(root,project,{...data,lessons:[]});
  assert.equal(await projectReference(root,project,false,'furnace'),'');
});
test('short continuations recall approved fixes without leaking disabled observations',()=>{
  for(const q of ['cont','continue cont ','max batch']){
    assert.equal(relevantLessons([fix,{...fix,enabled:false},{...fix,kind:'observation'}],q).length,1);
  }
});
