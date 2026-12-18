import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const R = require('../renderer/folder-starters.js');
const M = require('../out/main/starter-suggestions-ipc.js');

// ATO-4566: the empty chat's starter cards built from the working folder's names.

const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const BASE = [
  {t: 'Summarise this folder', d: 'x', fill: 'a'},
  {t: 'Create an image', d: 'x', studio: 'images', fill: 'b'},
  {t: 'Make a video', d: 'x', studio: 'video', fill: 'c'},
  {t: 'Write code', d: 'x', fill: 'd'},
];

const answer = (o = {}) => ({dir: '/u/Downloads', folderName: 'Downloads', specific: true, suggestions: [
  {id: 'sort-files', kind: 'sort', title: 'Sort the 214 files in Downloads', prompt: 'Sort them.', source: 'folder'},
  {id: 'summarise-pdfs', kind: 'pdf', title: 'Summarise the 12 PDFs here', prompt: 'Summarise the PDFs.', source: 'folder'},
  {id: 'summarise-folder', kind: 'folder', title: 'Summarise this folder', prompt: 'Summarise it.', source: 'folder'},
], ...o});

function reset() {
  R.FSTART.dir = ''; R.FSTART.view = null; R.FSTART.pending = null; R.FSTART.askedDir = ''; R.FSTART.askedAt = 0;
}

test('a specific answer becomes three cards that fill the composer, each with a hint and an icon', () => {
  const cards = R.folderStartersOf(answer());
  assert.equal(cards.length, 3);
  assert.equal(cards[0].t, 'Sort the 214 files in Downloads');
  assert.equal(cards[1].fill, 'Summarise the PDFs.');
  for (const c of cards) { assert.ok(c.ic.startsWith('<')); assert.ok(c.d.length > 0); assert.equal(c.studio, undefined); }
});

test('a generic or malformed answer keeps the general cards', () => {
  assert.equal(R.folderStartersOf(answer({specific: false})), null);
  assert.equal(R.folderStartersOf(answer({suggestions: [{title: 'x'}]})), null);
  assert.equal(R.folderStartersOf(null), null);
});

test('the folder\'s three cards replace the general ones and keep Create an image', async () => {
  reset();
  assert.deepEqual(R.folderStarterCards(BASE, '/u/Downloads', 0), BASE);   // asks, shows the general four meanwhile
  await R.folderStartersRefresh('/u/Downloads', {starterSuggestions: async () => ({ok: true, data: answer()})}, 1);
  const cards = R.folderStarterCards(BASE, '/u/Downloads', 2);
  assert.deepEqual(cards.map((c) => c.t), ['Sort the 214 files in Downloads', 'Summarise the 12 PDFs here', 'Summarise this folder', 'Create an image']);
  // Another folder never gets these.
  assert.deepEqual(R.folderStarterCards(BASE, '/u/other', 3), BASE);
});

test('an agent without the route, or an older bridge, keeps the general cards', async () => {
  reset();
  await R.folderStartersRefresh('/u/Downloads', {starterSuggestions: async () => ({ok: false, error: 'no route', unsupported: true})}, 1);
  assert.deepEqual(R.folderStarterCards(BASE, '/u/Downloads', 2), BASE);
  reset();
  assert.equal(await R.folderStartersRefresh('/u/Downloads', {}, 1), null);
});

test('a folder is asked about once, and again only after a failure and a pause', async () => {
  reset();
  let calls = 0;
  const br = {starterSuggestions: async () => { calls += 1; return {ok: false, error: 'connect ECONNREFUSED', unsupported: false}; }};
  await R.folderStartersRefresh('/u/Downloads', br, 0);
  globalThis.BR = br;
  try {
    R.folderStarterCards(BASE, '/u/Downloads', 1000);
    assert.equal(calls, 1, 'no second ask within the retry pause');
    R.folderStarterCards(BASE, '/u/Downloads', R.FOLDER_RETRY_MS + 1);
    await R.FSTART.pending;
    assert.equal(calls, 2);
  } finally { delete globalThis.BR; }
});

test('the window asks the agent through one IPC channel, with absolute folders only', () => {
  assert.equal(M.cleanStarterDir('/Users/ann/Downloads'), '/Users/ann/Downloads');
  assert.equal(M.cleanStarterDir('C:\\Users\\ann'), 'C:\\Users\\ann');
  assert.equal(M.cleanStarterDir('Downloads'), null);
  assert.equal(M.cleanStarterDir('/a\nb'), null);
  assert.equal(M.cleanStarterDir(42), null);
  assert.ok(src('../preload/preload.ts').includes('"agent:starterSuggestions"'));
  assert.match(src('../main/agent-client.ts'), /\/api\/starter-suggestions\?dir=\$\{encodeURIComponent\(dir\)\}/);
  assert.match(src('../renderer/index.html'), /<script src="folder-starters\.js"><\/script>/);
});
