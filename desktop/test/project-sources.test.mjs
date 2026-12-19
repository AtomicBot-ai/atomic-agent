import test from 'node:test';
import assert from 'node:assert/strict';
import sources from '../renderer/project-sources.js';

const empty = {notes:'', files:[]};
test('project data survives reload, isolates folders and clears on removal', async () => {
  const db = new Map();
  const storage = {getItem:k=>db.get(k)??null,setItem:(k,v)=>db.set(k,v),removeItem:k=>db.delete(k)};
  const data = await sources.add({...empty, notes:'build'}, [new File(['hello'], 'a.txt')]);
  sources.save(storage, '/a', data);
  assert.deepEqual(sources.load(storage, '/a'), data);
  assert.deepEqual(sources.load(storage, '/b'), empty);
  sources.save(storage, '/a', empty);
  assert.equal(db.size, 0);
});
test('imports are atomic and reject invalid, duplicate and oversized files', async () => {
  const good = new File(['ok'], 'a');
  for (const bad of [good, new File(['\0'], 'b'), new File([Uint8Array.of(255)], 'b'),
      new File(['é'.repeat(8388609)], 'b')]) {
    await assert.rejects(sources.add(empty, [good, bad]));
  }
  assert.deepEqual(empty.files, []);
  await assert.rejects(sources.add(empty, Array(257).fill(good)));
});
test('only selected files enter the draft', async () => {
  const data = await sources.add(empty, [new File(['visible'], 'a'), new File(['private'], 'b')]);
  assert.throws(()=>sources.context(data, new Set()));
  const draft = sources.context(data, new Set(['a']));
  assert.match(draft, /visible/);
  assert.doesNotMatch(draft, /private/);
  assert.equal(sources.context({...data,notes:'build'}, new Set()), 'Project notes:\nbuild');
});

test('large Markdown stays staged until project save and is scoped to the edited folder', async () => {
  const storage = new Map();
  globalThis.localStorage = {setItem:(k,v)=>storage.set(k,v), getItem:k=>storage.get(k)??null};
  globalThis.esc = s => String(s).replaceAll('<','&lt;');
  globalThis.S = {room:'chat'};
  globalThis.projectPendingFolder = () => '/home/other';
  try {
    const p = {folder:'/work'}, e = {};
    assert.match(sources.html(e,p), /Project Sources/);
    const data = await sources.add(empty,[new File(['a'.repeat(140000)],'rules.md')]);
    Object.assign(e.sources,{dirty:true,data});
    assert.doesNotMatch(sources.html(e,p), /fw-insert/);
    sources.prepare(e);
    assert.equal(storage.size,0);
    await assert.rejects(()=>sources.commit(e,{folder:'/elsewhere'}));
    e.x = {folder:'/elsewhere'};
    assert.throws(()=>sources.prepare(e));
    e.x = null;
    await sources.commit(e,p);
    assert.deepEqual(sources.load(localStorage,p.folder),data);
    assert.deepEqual(sources.load(localStorage,'/home/other'),empty);
    assert.match(sources.html({},p),/rules.md/);
  } finally {
    for (const name of ['localStorage','esc','S','projectPendingFolder']) delete globalThis[name];
  }
});

test('folder import retains relative paths, opt-in and large file contents',async()=>{
  const files = ['a','b'].map(dir=>Object.assign(new File(['x'.repeat(1200000)],'rules.md'), {webkitRelativePath:dir+'/rules.md'}));
  const data = await sources.add({...empty,automatic:true}, files);
  assert.deepEqual(data.files.map(f=>f.name),['a/rules.md','b/rules.md']);
  assert.equal(data.automatic,true);
});

test('grouping and filtering keep original indices and selection across archives',()=>{
  globalThis.esc=s=>s.replaceAll('<','&lt;');
  try {
    const files=Array.from({length:79},(_,i)=>({name:(i===78?'other':'core')+'/src/'+i+'.lua',text:'<script>'}));
    const x={data:{files},selected:new Set([files[77].name])};
    const all=sources.fileList(x);
    assert.match(all,/core · 78 files/);
    assert.match(all,/other · 1 file</);
    assert.doesNotMatch(all,/<script>/);
    x.query='SRC/77.LUA';
    const result=sources.fileList(x);
    assert.match(result,/data-fw-select="77" checked/);
    assert.match(result,/class="fw-group" open/);
    assert.doesNotMatch(result,/other ·/);
    x.query='missing';
    assert.match(sources.fileList(x),/0 matches/);
    assert.equal(x.selected.size,1);
  } finally {delete globalThis.esc;}
});
