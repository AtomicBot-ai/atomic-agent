import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm, symlink, unlink, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import JSZip from 'jszip';
import {importZip,linkFiles,refreshLinked} from '../out/main/project-import.js';
import {saveKnowledge,projectReference,readKnowledge} from '../out/main/project-knowledge.js';

const encode = z=>z.generateAsync({type:'nodebuffer',compression:'DEFLATE',platform:'UNIX'});
test('ZIP snapshots preserve paths, skip secrets, symlinks, binary and generated files',async()=>{
  const z = new JSZip();
  z.file('src/mod.lua','return 1').file('README.md','Hello');
  z.file('node_modules/x.js','skip').file('.env.json','skip').file('pic.png','skip');
  z.file('credentials.json','skip').file('blob.txt',Buffer.from([0,1]));
  z.file('linked.txt','/etc/hosts',{unixPermissions:0o120777});
  assert.deepEqual(await importZip(await encode(z)),{files:[{name:'src/mod.lua',text:'return 1'},{name:'README.md',text:'Hello'}],skipped:6});
});
test('ZIP rejects traversal, broken archives, excessive output and damaged contents',async()=>{
  await assert.rejects(importZip(Buffer.from('not zip')));
  await assert.rejects(importZip(await encode(new JSZip().file('../out.md','bad'))));
  await assert.rejects(importZip(await encode(new JSZip().file('big.md','a'.repeat(16*1024*1024+1)))));
  const buf=await new JSZip().file('x.txt','corruptme').generateAsync({type:'nodebuffer'});
  buf[buf.indexOf('corruptme')] ^= 1;
  await assert.rejects(importZip(buf),/Damaged/);
});
test('linked files refresh across saves and turns without retaining deleted text',async t=>{
  const root = await mkdtemp(join(tmpdir(),'fwimport-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const folder=join(root,'project'), project={id:'p1',folder};
  await mkdir(folder);
  const path=join(folder,'rules.md'), other=join(root,'private.txt');
  await writeFile(path,'initial'); await writeFile(other,'outside');
  await assert.rejects(linkFiles(folder,[other]));
  const files=await linkFiles(folder,[path]);
  await saveKnowledge(root,project,{files,notes:'',automatic:true});
  assert.equal((await readKnowledge(root,project,'stored')).files[0].text,'');
  await writeFile(path,'new version');
  assert.match(await projectReference(root,project,false,'version'),/new version/);
  await unlink(path);
  assert.equal(await projectReference(root,project,false,'initial'),'');
  if (process.platform !== 'win32') {
    await symlink(other,path);
    assert.equal((await refreshLinked(folder,files))[0].unavailable,true);
    assert.equal(await projectReference(root,project,false,'outside'),'');
  }
});
