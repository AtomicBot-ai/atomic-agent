// ATO-4206: quotes from a reply wait on the draft and go with the next message (renderer/quote-reply.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

/** Values made in the vm context have its own Array/Object prototypes, which deepStrictEqual compares; copy them into this realm first. */
const plain = (v) => JSON.parse(JSON.stringify(v));
const SRC = readFileSync(new URL('../renderer/quote-reply.js', import.meta.url), 'utf8');
const RENDERER = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const ic = (n) => '<svg data-i="' + n + '"></svg>';

/** quote-reply.js in a fresh context, with the chat on screen in S.sessionId. */
function world(sessionId) {
  const c = vm.createContext({S: {sessionId: sessionId === undefined ? 's1' : sessionId}, esc, ic});
  vm.runInContext(SRC + '\nglobalThis.QR_MAX = QR_MAX;', c);
  return c;
}

test('each quote is a markdown block with its comment under it, ahead of the typed words', () => {
  const w = world();
  w.qrAdd('first line\nsecond line', 'why this?');
  w.qrAdd('another passage', '');
  assert.equal(w.qrComposeMessage('  and one more thing  '),
    '> first line\n> second line\n\nwhy this?\n\n> another passage\n\nand one more thing');
});

test('quotes alone are a message; nothing waiting leaves the typed text exactly as it was', () => {
  const w = world();
  assert.equal(w.qrComposeMessage(' hello '), ' hello ');
  w.qrAdd('a passage', 'explain');
  assert.equal(w.qrComposeMessage(''), '> a passage\n\nexplain');
});

test('a blank line inside the quote stays part of the block', () => {
  const w = world();
  w.qrAdd('para one\n\npara two', 'ok');
  assert.equal(w.qrComposeMessage('x'), '> para one\n>\n> para two\n\nok\n\nx');
});

test('sending clears the quotes of the chat they were sent from, even when the chat got its id on the way', () => {
  const w = world(null);
  w.qrAdd('from a new chat', 'c');
  w.qrComposeMessage('hi');
  w.S.sessionId = 'waiting-1';   // submit() names an unsaved chat before it clears the draft
  w.qrClearSent();
  w.S.sessionId = null;
  assert.equal(w.qrHasAny(), false, 'the new chat’s quotes went with the message');
  w.qrClearSent();               // a second clear is harmless
});

test('each chat keeps its own quotes when switching', () => {
  const w = world('a');
  w.qrAdd('quote in a', '');
  w.S.sessionId = 'b';
  assert.equal(w.qrHasAny(), false);
  w.qrAdd('quote in b', 'note');
  w.S.sessionId = 'a';
  assert.deepEqual(plain(w.qrList().map((x) => x.quote)), ['quote in a']);
  w.qrForgetChat('b');
  assert.equal(w.qrHasAny('b'), false);
});

test('one quote is removed by its id; empty selections and a full draft add nothing', () => {
  const w = world();
  const a = w.qrAdd('one', ''), b = w.qrAdd('two', '');
  assert.equal(w.qrAdd('   \n ', 'x'), null);
  assert.equal(w.qrRemove(a.id), true);
  assert.equal(w.qrRemove(a.id), false);
  assert.deepEqual(plain(w.qrList().map((x) => x.id)), [b.id]);
  for (let i = 0; i < w.QR_MAX; i++) w.qrAdd('q' + i, '');
  assert.equal(w.qrList().length, w.QR_MAX);
});

test('the chips: quote, comment and an x each, escaped; no markup when nothing waits', () => {
  const w = world();
  assert.equal(w.qrStripHTML({esc, ic}), '');
  w.qrAdd('a <b> quote', 'my "note"');
  const html = w.qrStripHTML({esc, ic});
  assert.match(html, /class="qrstrip" role="group" aria-label="[^"]+"/, 'a labelled group, so the label is read');
  assert.match(html, /<span class="qrchip-q">a &lt;b&gt; quote<\/span>/);
  assert.match(html, /<span class="qrchip-c">my &quot;note&quot;<\/span>/);
  assert.match(html, /data-qr-remove="\d+"[^>]*aria-label="Remove quote"/);
  assert.doesNotMatch(html, /\u2014/);
});

test('renderer.js: submit sends the quotes and clears them, Send lights up for quotes alone, the chips sit above the box', () => {
  assert.match(RENDERER, /attComposeMessage\(typeof qrComposeMessage === 'function' \? qrComposeMessage\(typed\) : typed\)/);
  assert.equal((RENDERER.match(/attClearSent\(\); if \(typeof qrClearSent === 'function'\) qrClearSent\(\);/g) || []).length, 2,
    'both send paths (queued and live) clear the quotes');
  assert.equal((RENDERER.match(/attHasReady\(\) \|\| \(typeof qrHasAny === 'function' && qrHasAny\(\)\)/g) || []).length, 3);
  assert.match(RENDERER, /\+ attStripHTML\(\)\n\s*\+ \(typeof qrStripHTML === 'function' \? qrStripHTML\(\{esc, ic\}\) : ''\)/);
  assert.match(RENDERER, /qrForgetChat\(sid\)/);
});

test('index.html loads the scripts in order before renderer.js, and the stylesheet', () => {
  const at = (s) => INDEX.indexOf(s);
  const files = ['quote-reply.js', 'quote-bubble.js', 'quote-popover.js', 'quote-popover-follow.js', 'quote-popover-wire.js'];
  for (const f of files) {
    assert.ok(at('<script src="' + f + '">') > 0, f);
    assert.ok(at('<script src="' + f + '">') < at('<script src="renderer.js">'), f + ' before renderer.js');
  }
  for (let i = 1; i < files.length; i++) {
    assert.ok(at('<script src="' + files[i - 1] + '">') < at('<script src="' + files[i] + '">'), files[i - 1] + ' before ' + files[i]);
  }
  assert.ok(at('href="css/quote-reply.css"') > 0);
});

test('one quote is capped at QR_QUOTE_MAX characters, the cut marked with an ellipsis, in the message and the chip alike', () => {
  const w = vm.createContext({S: {sessionId: 's1'}, esc, ic});
  vm.runInContext(SRC + '\nglobalThis.QR_QUOTE_MAX = QR_QUOTE_MAX;', w);
  assert.equal(w.QR_QUOTE_MAX, 4000);
  const entry = w.qrAdd('x'.repeat(50000), 'why');
  assert.equal(entry.clipped, true, 'the caller is told, so the person can be');
  const stored = w.qrList()[0].quote;
  assert.equal(stored.length, 4000);
  assert.ok(stored.endsWith('…'));
  const message = w.qrComposeMessage('');
  assert.ok(message.length < 4100, 'the prompt carries the capped quote, not 50,000 characters');
  assert.match(message, /…\n\nwhy$/);
  const title = /title="([^"]*)"/.exec(w.qrStripHTML({esc, ic}))[1];
  assert.equal(title.length, 4000);
  assert.equal(w.qrAdd('short', '').clipped, undefined);
  assert.equal(w.qrAdd('y'.repeat(4000), '').quote.length, 4000, 'exactly the cap is kept whole');
});
