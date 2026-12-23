import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,utimes,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import JSZip from 'jszip';
import {continuation,developmentInstructions,priorBundle,inspectDelivery,Deliveries} from '../out/main/development-turn.js';
import attachments from '../renderer/attachments.js';
import ui from '../renderer/development-delivery.js';

const inbox='/profile/inbox/desktop';
const files=['FOI.zip','checks.md','core.zip','evidence.json','notes.md','continuation.md'].map(name=>({
  path:inbox+'/2026-12-19/192500-'+name,bytes:31352422,mimeType:name.endsWith('.zip')?'application/zip':'text/plain'}));
const handoff='Earlier results.\n30 native cases pending. RC1 blocked.\n\ncont Forgeworks: Orbital Industry';
const text=attachments.attBuildMessage(handoff+'\nEditable project subfolders: Imported-ABC123',files);
test('handoff with six attachments ends in a development command',()=>{
  const intent=continuation(text);
  assert.equal(intent.last,'cont Forgeworks: Orbital Industry');
  assert.match(intent.query,/^continue /);
  assert.ok(!intent.query.includes(inbox));
  assert.equal(continuation('cont').last,'cont');
  assert.ok(continuation('continue development'));
  for(const s of ['what is next?','cont\njust report','read-only\ncont','cont review only','continue reading this story','go to the store'])assert.equal(continuation(s),null);
  assert.equal(continuation(attachments.attBuildMessage('summarise',files)),null);
});
test('same chat recovers the latest user bundle without copying assistant text',()=>{
  const recovered=priorBundle({turns:[{kind:'user',text},{kind:'assistant_reply',text:'old report'},{kind:'user',text:'cont'}]},inbox);
  for(const file of files) assert.ok(recovered.includes(file.path));
  assert.match(recovered,/Imported-ABC123/);
  assert.doesNotMatch(recovered,/old report|Earlier results/);
  assert.equal(priorBundle({turns:[{kind:'assistant_reply',text}]},inbox),'');
  assert.equal(priorBundle({turns:[{kind:'user',text}]},'/another'),'');
});
test('delivery instructions preserve project rules and respect agent length limit',()=>{
  for(const n of [0,16000]){
    const original={name:'Mods',text:'x'.repeat(n)};
    const {instructions,fallback}=developmentInstructions(original,'Mods');
    assert.ok(instructions.text.startsWith(original.text)&&instructions.text.length<=16000);
    for(const word of ['### Changes','### Verification','### Still open','### Next implementation priority','Check and Result','Native gameplay','attachments'])assert.ok((instructions.text+fallback).includes(word));
    assert.ok(!fallback.includes('Fresh tests'));
  }
});
test('verified save is bound to the returned ZIP, detects mutation and never overwrites',async t=>{
  const root=await mkdtemp(join(tmpdir(),'delivery-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'mod.zip');
  const buffer=await new JSZip().file('mod/control.lua','return 1').generateAsync({type:'nodebuffer'});
  await writeFile(file,buffer);
  const d=new Deliveries();
  d.begin('turn',root,Date.now());
  d.record('turn',['note.md',file]);
  const result=await d.finish('turn');
  assert.equal(result[0].count,1);
  assert.equal(result[0].sha256,createHash('sha256').update(buffer).digest('hex'));
  assert.match(ui.html({turn:'turn',delivery:result},String),/Save ZIP/);
  await assert.rejects(d.save('turn',0,async()=>file),/EEXIST/);
  assert.equal(await d.save('turn',0,async()=>join(root,'copy.zip')),true);
  assert.deepEqual(await readFile(join(root,'copy.zip')),buffer);
  buffer[buffer.indexOf('return 1')]^=1;
  await writeFile(file,buffer);
  await assert.rejects(inspectDelivery(root,file,0),/integrity/);
  await assert.rejects(d.save('turn',0,async()=>join(root,'bad.zip')),/changed/);
  await assert.rejects(readFile(join(root,'bad.zip')),/ENOENT/);
  await utimes(file,0,0);
  await assert.rejects(inspectDelivery(root,file,Date.now()),/predates/);
  await symlink(file,join(root,'alias.zip'));
  await assert.rejects(inspectDelivery(root,join(root,'alias.zip'),0),/linked/);
  assert.match(ui.html({delivery:[]},String),/No verified ZIP delivered/);
  assert.match(ui.html({storedAt:1,replyFiles:[file]},String),/Check and save/);
});

test('reopening the audit-only trial offers a scoped retry without replacing the original report',()=>{
  const reply={k:'assistant',text:'I did not run any test or build this turn.'};
  ui.restore([{k:'user',text},{k:'tool'},reply]);
  assert.match(ui.html(reply,String),/Implement and package/);
  assert.match(reply.text,/did not run/);
  const other={k:'assistant',text:'hello'};
  ui.restore([{k:'user',text:'hello'},other]);
  assert.equal(ui.html(other,String),'');
});

test('Factorio build request survives project instruction clipping',()=>{
  const original={name:'Factorio Mods',text:'project rule '.repeat(700)};
  const run=developmentInstructions(original,original.name);
  assert.equal(run.instructions,original);
  assert.match(run.fallback,/factorio_mod_build/);
  assert.match(run.fallback,/Still open/);
  assert.doesNotMatch(developmentInstructions(null,'Other').fallback,/factorio_mod_build/);
});

test('saved bridge preferences choose automatic, manual, smoke or disabled routing',()=>{
  for(const mode of ['auto','manual','smoke-base','smoke-space-age','off']){
    const project={name:'Factorio Mods',text:'Respect local restrictions.\nForgeworks bridge: '+mode};
    const result=developmentInstructions(project,project.name);
    assert.equal(result.instructions,project);
    assert.equal(result.fallback.startsWith('[Forgeworks local Factorio '+mode+']'),mode!=='off');
  }
});
test('two development reports show the latest and keep differing evidence accessible',()=>{
  const report='**Package**\nore.zip\n## Changes\nA\nFresh tests\nB\nBlockers\nC';
  const item={development:true};
  assert.equal(ui.report(item,report+'\n'+report,String),report);
  const revised=report+'\nUpdated';
  const output=ui.report(item,report+'\n'+revised,String);
  assert.ok(output.startsWith(revised+'<details>'));
  assert.ok(output.includes(report+'</details>'));
  assert.equal(ui.report({},report+'\n'+report,String),report+'\n'+report);
});
test('current Summary/Changes/Tests/Still open reports fold like the older ones',()=>{
  const item={development:true};
  const report='**Orbital Industry 0.15.0: preclaim capture refusal**\n### Summary\nNew ZIP built.\n### Changes\n- A\n### Tests\n| Check | Result |\n|---|---|\n| Host suite | Pass 56/56 |\n### Still open\n- Native gameplay';
  assert.equal(ui.report(item,report+'\n'+report,String),report);
  const draft=report.replace('New ZIP built.','No new ZIP yet.').replace('**Orbital Industry 0.15.0: preclaim capture refusal**\n','');
  const out=ui.report(item,draft+'\n'+draft.replace('No new ZIP yet.','New ZIP built.'),String);
  assert.ok(out.includes('<details>'));
  assert.ok(out.startsWith('### Summary\nNew ZIP built.'));
  // A Still open section followed directly by a fresh Summary still splits.
  const joined=draft+' Done.### Summary\nNew ZIP built.\n### Changes\n- A\n### Tests\n| Check | Result |\n### Still open\n- None';
  assert.ok(ui.report(item,joined,String).startsWith('### Summary\nNew ZIP built.'));
  // Mixed sets are not folded.
  const mixed=report.replace('### Tests','### Fresh tests');
  assert.equal(ui.report(item,mixed+'\n'+mixed,String),mixed+'\n'+mixed);
});
test('a joined Package heading supersedes an obsolete no-ZIP draft without losing it',()=>{
  const item={development:true};
  const draft='**Package**\nNo new ZIP\nChanges\nNone\nFresh tests\nNone\nBlockers\n1. Pending.';
  const final=draft.replace('No new ZIP','mod.zip');
  const out=ui.report(item,draft+draft+final,String);
  assert.ok(out.startsWith(final+'<details>'));
  assert.equal(out.split('No new ZIP').length,2);
  const code=draft+'\n```\n'+final+'\n```';
  assert.equal(ui.report(item,code,String),code);
});
