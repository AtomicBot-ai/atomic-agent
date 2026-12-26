import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,symlinkSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workerKey,worktreesDir} from '../out/main/project-workers.js';
import {readWorkers,writeWorkers} from '../out/main/project-workers-store.js';
import {recoveryPlan} from '../out/main/worker-recovery.js';

function fixture(t) {
  const state=mkdtempSync(join(tmpdir(),'fw-resume-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const root=join(worktreesDir(state),workerKey('p1',100,1));
  const dir=join(root,'src');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'work.txt'),'unfinished');
  const worker={sid:'work',root,dir,task:'fix build',kind:'worktree',status:'working',summary:'',endedAt:0};
  const group={id:'g1234',projectId:'p1',coordinatorSid:'chat',createdAt:100,workers:[worker]};
  const projects={projects:[{id:'p1',folder:state}],chats:{work:'p1',chat:'p1'}};
  assert.ok(writeWorkers(state,{version:1,groups:[group]}));
  const resume=(busy=()=>false)=>recoveryPlan(state,readWorkers(state),projects,group.id,worker.sid,busy);
  return {state,dir,projects,resume};
}
test('restart reuses the chat, subfolder and unfinished edits, with no duplicate live turn',t=>{
  const {resume,dir}=fixture(t);
  const plan=resume();
  assert.equal(plan.worker.sid,'work');
  assert.equal(plan.worker.dir,dir);
  assert.equal(plan.worker.status,'working');
  assert.equal(readFileSync(join(dir,'work.txt'),'utf8'),'unfinished');
  assert.match(plan.text,/fix build/);
  assert.throws(()=>resume(()=>true),/Only stopped/);
});
test('completed jobs and reassigned chats cannot restart',t=>{
  const {state,projects,resume}=fixture(t);
  const d=readWorkers(state);
  d.groups[0].workers[0].status='done';
  writeWorkers(state,d);
  assert.throws(()=>resume(),/Only stopped/);
  d.groups[0].workers[0].status='failed';
  writeWorkers(state,d);
  assert.equal(resume().worker.status,'working');
  projects.chats.work='other';
  assert.throws(()=>resume(),/original project/);
});
test('missing and redirected workspace fail closed',t=>{
  const {state,dir,resume}=fixture(t);
  rmSync(dir,{recursive:true});
  assert.throws(()=>resume(),/missing/);
  if(process.platform!=='win32') {
    symlinkSync(state,dir);
    assert.throws(()=>resume(),/moved/);
  }
});
