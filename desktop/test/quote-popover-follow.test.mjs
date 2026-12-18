// ATO-4206: the reply box stays on its passage, on screen and on its chat (renderer/quote-popover-follow.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

/** Values made in the vm context have its own Array/Object prototypes, which deepStrictEqual compares; copy them into this realm first. */
const plain = (v) => JSON.parse(JSON.stringify(v));
const read = (f) => readFileSync(new URL('../renderer/' + f, import.meta.url), 'utf8');

function world() {
  const c = vm.createContext({S: {sessionId: 's1'}});
  vm.runInContext(read('quote-reply.js') + '\n' + read('quote-popover.js') + '\n' + read('quote-popover-follow.js'), c);
  return c;
}

test('the box is kept inside the window, whatever size the window became', () => {
  const w = world();
  assert.deepEqual(plain(w.qrClampBox(900, 100, 360, 120, 600, 700)), {left: 232, top: 100, width: 360});
  assert.deepEqual(plain(w.qrClampBox(-50, 650, 360, 120, 1100, 700)), {left: 8, top: 572, width: 360});
  assert.equal(w.qrClampBox(0, 0, 360, 120, 300, 700).width, 284, 'a window narrower than the box');
});

test('the passage counts only while it is on the page and in the window', () => {
  const w = world();
  const range = (rect, connected) => ({startContainer: {isConnected: connected !== false}, getBoundingClientRect: () => rect});
  const at = {left: 10, top: 100, bottom: 120, width: 50, height: 20};
  assert.equal(w.qrPassageRect(range(at), 700), at);
  assert.equal(w.qrPassageRect(null, 700), null);
  assert.equal(w.qrPassageRect(range(at, false), 700), null, 'a re-render replaced the reply');
  assert.equal(w.qrPassageRect(range({left: 0, top: 0, bottom: 0, width: 0, height: 0}), 700), null);
  assert.equal(w.qrPassageRect(range({left: 10, top: 800, bottom: 820, width: 50, height: 20}), 700), null, 'below the window');
  assert.equal(w.qrPassageRect(range({left: 10, top: -60, bottom: -40, width: 50, height: 20}), 700), null, 'above it');
});

test('only an unsaved chat taking its waiting id is the same chat', () => {
  const w = world();
  assert.equal(w.qrSameChat('s1', 's1'), true);
  assert.equal(w.qrSameChat('', 'waiting-abc'), true);
  assert.equal(w.qrSameChat('s1', 's2'), false);
  assert.equal(w.qrSameChat('s1', ''), false, 'a new chat is another chat');
  assert.equal(w.qrSameChat('', 's2'), false, 'opening a saved chat from an unsaved one');
});
