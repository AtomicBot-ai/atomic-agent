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
      new File(['é'.repeat(32768)], 'b')]) {
    await assert.rejects(sources.add(empty, [good, bad]));
  }
  assert.deepEqual(empty.files, []);
  await assert.rejects(sources.add(empty, Array(25).fill(good)));
});
test('only selected files enter the draft', async () => {
  const data = await sources.add(empty, [new File(['visible'], 'a'), new File(['private'], 'b')]);
  assert.throws(()=>sources.context(data, new Set()));
  const draft = sources.context(data, new Set(['a']));
  assert.match(draft, /visible/);
  assert.doesNotMatch(draft, /private/);
  assert.equal(sources.context({...data,notes:'build'}, new Set()), 'Project notes:\nbuild');
});
