// ATO-4206: a message sent with quotes shows them as quote blocks in the person's bubble (renderer/quote-bubble.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const B = require('../renderer/quote-bubble.js');
const R = require('../renderer/quote-reply.js');
const ATT = readFileSync(new URL('../renderer/attachments.js', import.meta.url), 'utf8');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));

test('what the composer sends is drawn back as quote blocks with the comments as text', () => {
  const msg = R.qrMessage([{quote: 'first <line>\nsecond', comment: 'why?'}, {quote: 'other', comment: ''}], 'and this');
  assert.equal(B.qrBubbleHTML(msg, {esc}),
    '<span class="qrq">first &lt;line&gt;\nsecond</span><span class="qrt">why?</span>'
    + '<span class="qrq">other</span><span class="qrt">and this</span>');
});

test('a message without quote lines is escaped exactly as before', () => {
  for (const text of ['plain words', 'a > b and x->y', '>not a quote (no space)', '']) {
    assert.equal(B.qrBubbleHTML(text, {esc}), esc(text));
  }
});

test('a lone ">" keeps an empty line inside the block; blank separators are not drawn as empty lines', () => {
  const parts = B.qrSplitQuotes('> one\n>\n> two\n\n\ncomment\n');
  assert.deepEqual(parts, [{quote: true, text: 'one\n\ntwo'}, {quote: false, text: 'comment'}]);
});

test('attUserBody draws the words through qrBubbleHTML, with and without files', () => {
  assert.match(ATT, /const body = \(t\) => \(typeof qrBubbleHTML === 'function' \? qrBubbleHTML\(t\) : esc\(t\)\);/);
  assert.match(ATT, /'<div class="prose usr bubble">' \+ body\(fm \? fm\.typed : text\)/);
  assert.match(ATT, /'<div class="prose usr bubble">' \+ body\(split\.caption\)/);
});
