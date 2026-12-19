import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {githubRepository,reviewWorktree} from '../out/main/worker-review.js';

test('GitHub links use only a canonical owner and repository',()=>{
  for(const url of ['https://github.com/User/repo.git','git@github.com:User/repo.git','ssh://git@github.com/User/repo'])
    assert.equal(githubRepository(url),'https://github.com/User/repo');
  for(const url of ['https://token@github.com/u/r','https://github.com.evil.example/u/r','https://github.com/user/..','git@github.com:a/repo?token=123','file:///tmp/repo'])
    assert.equal(githubRepository(url),null);
});
test('review reports staged, unstaged and untracked changes without modifying the index',async t=>{
  const root=mkdtempSync(join(tmpdir(),'worker-git-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
  git('init','-q');
  git('remote','add','origin','git@github.com:example/project.git');
  writeFileSync(join(root,'a.txt'),'original\n');
  git('add','a.txt');
  git('-c','user.name=Fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-qm','base');
  assert.equal((await reviewWorktree(root)).changed,0);
  writeFileSync(join(root,'a.txt'),'staged  \n');
  git('add','a.txt');
  writeFileSync(join(root,'b.txt'),'untracked');
  const index=join(root,'.git','index'),before=readFileSync(index);
  const r=await reviewWorktree(root);
  assert.equal(r.changed,2);
  assert.equal(r.untracked,1);
  assert.equal(r.repository,'https://github.com/example/project');
  assert.equal(r.cleanDiff,false);
  assert.match(r.issues.join(' '),/a.txt/);
  assert.deepEqual(readFileSync(index),before);
  writeFileSync(join(root,'a.txt'),'corrected\n');
  assert.equal((await reviewWorktree(root)).cleanDiff,false);
  git('add','a.txt');
  assert.equal((await reviewWorktree(root)).cleanDiff,true);
  writeFileSync(join(root,'a.txt'),'unstaged  \n');
  assert.match((await reviewWorktree(root)).issues[0],/^Unstaged:/);
});
test('a truncated Git response never counts as clean',async()=>{
  await assert.rejects(reviewWorktree('.',async()=>({code:0,out:'',cut:true})),/incomplete/);
});
