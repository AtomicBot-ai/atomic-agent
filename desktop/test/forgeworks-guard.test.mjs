import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdtemp,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const here=dirname(fileURLToPath(import.meta.url));
const guardFile=join(here,'..','main','guard.cjs');

// The release package runs the same fixtures beside its own guard.cjs (packaging/forgeworks/test.cjs).
test('Forgeworks guard passes the package fixtures',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'fw-guard-'));
  try{
    await copyFile(guardFile,join(dir,'guard.cjs'));
    await copyFile(join(here,'..','..','packaging','forgeworks','test.cjs'),join(dir,'test.cjs'));
    const out=execFileSync(process.execPath,[join(dir,'test.cjs')],{cwd:dir,encoding:'utf8'});
    assert.match(out,/Guard fixtures passed/);
    assert.match(out,/Recovery fixtures passed/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('the built main process loads the guard beside itself',()=>{
  const guard=createRequire(import.meta.url)('../out/main/guard.cjs');
  assert.equal(typeof guard,'function');
  assert.match(guard.label,/^Guard \d+ TEST$/);
  assert.match(guard.guidance(true),/factorio_lua_tests/);
});
