import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdtemp,readFile,rm,writeFile,symlink,unlink,truncate} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {AgentClient} from '../out/main/agent-client.js';
import {GpuQueue} from '../out/main/gpu-workloads.js';
import {clearMagenta} from '../out/main/preview-key.js';
import {editLinked,checkpointChanges,recentEdits} from '../out/main/project-edits.js';
import {developZip} from '../out/main/project-import.js';
import {saveKnowledge,projectReference,forgetKnowledge} from '../out/main/project-knowledge.js';
import sources from '../renderer/project-sources.js';
import JSZip from 'jszip';

test('disk extraction, live indexing, review, stale save rejection, rollback and continuation',async t=>{
  const root=await mkdtemp(join(tmpdir(),'fw-dev-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'mod.zip');
  const zip=new JSZip().file('mod/control.lua','return 1').file('mod/a.png',Buffer.from([0,1,2]));
  await writeFile(path,await zip.generateAsync({type:'nodebuffer'}));
  const result=await developZip(path,root);
  assert.equal(result.extracted,2);
  assert.equal(result.files.length,1);
  const name=result.files[0].name;
  const p={id:'mods',folder:root};
  const edit=req=>editLinked(root,p,name,req);
  await saveKnowledge(root,p,{files:result.files,notes:'',automatic:true,checkpoint:true});
  const first=await edit({});
  const second=await edit({revision:first.revision,text:'return 2'});
  assert.match(sources.changePreview(first.text,second.text),/- return 1\n\+ return 2/);
  await assert.rejects(edit({revision:first.revision,text:'overwrite'}),/changed/);
  const prior=await edit({checkpoint:second.history[0].id});
  assert.equal(prior.prior,'return 1');
  await edit({revision:second.revision,text:prior.prior});
  let before;
  assert.match(await projectReference(root,p,false,'cont',files=>{before=files}),/return 1/);
  assert.equal(await projectReference(root,p,true,'cont'),'');
  await writeFile(join(root,name),'changed by tool');
  await checkpointChanges(root,p,before,new Set([name]));
  const changes=await recentEdits(root,p);
  assert.equal(changes.length,3);
  assert.match(await projectReference(root,p,false,'resume'),/changed by tool/);
  await unlink(join(root,name));
  await symlink(path,join(root,name));
  await assert.rejects(edit({}));
  await forgetKnowledge(root,p);
  assert.deepEqual(await recentEdits(root,p),[]);
  await truncate(path,500*1024*1024+1);
  await assert.rejects(developZip(path,root),/500 MiB/);
  assert.equal((await readFile(join(root,result.directory,'mod/a.png'))).length,3);
});

test('inspection settings submit only fixed folder-specific rules and refuse remote agents',async t=>{
  const posted=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,'http://localhost/api/approval-rules');
    posted.push(JSON.parse(init.body));
    return Response.json({created:true});
  });
  const client={base:()=>'http://localhost',headers:()=>({}),isRemote:false};
  const run=()=>AgentClient.prototype.addProjectInspection.call(client,'/work/mods');
  assert.equal(await run(),3);
  assert.deepEqual(posted.map(x=>x.commandPrefix),[['git','status'],['git','ls-files'],['pwd']]);
  assert.ok(posted.every(x=>x.project==='/work/mods'&&x.decision==='allow'));
  client.isRemote=true;
  await assert.rejects(run());
  assert.equal(posted.length,3);
});

test('offline colour key removes only border-connected pixels',()=>{
  const mag=[170,36,180,255],grey=[77,77,77,255];
  const input=Buffer.from(Array.from({length:25},(_,i)=>i===12||i<5||i>=20||i%5===0||i%5===4?mag:grey).flat());
  const output=clearMagenta(input,5,5);
  assert.equal(output[3],0);
  assert.equal(output[4*12+3],255);
  assert.equal(output[4*7+3],255);
  assert.throws(()=>clearMagenta(Buffer.from(grey),1,1));
});

test('recovery blocks admission and exposes status until the owned job ends',async()=>{
  const queue=new GpuQueue(()=>false,async()=>{});
  let release;
  const pending=queue.recover(()=>new Promise(r=>{release=r}));
  assert.match(queue.status().phase,/Recovering/);
  assert.equal(queue.enter(),null);
  release();await pending;
  assert.equal(queue.status().phase,'Idle');
});

test('attached archives require opt-in, preserve earlier links and use separate working folders',async t=>{
  const {importAttachedZip,readKnowledge}=await import('../out/main/project-knowledge.js');
  const root=await mkdtemp(join(tmpdir(),'fw-attached-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'test.zip'),p={id:'p',folder:root};
  await writeFile(path,await new JSZip().file('src/foo.lua','tungsten').generateAsync({type:'nodebuffer'}));
  assert.equal(await importAttachedZip(root,p,path),null);
  await saveKnowledge(root,p,{notes:'working',automatic:true,extract:true,files:[]});
  const first=await importAttachedZip(root,p,path);
  const second=await importAttachedZip(root,p,path);
  assert.notEqual(first.directory,second.directory);
  assert.equal((await readKnowledge(root,p)).files.length,2);
  assert.match(await projectReference(root,p,false,'tungsten'),/tungsten/);
});
