// ATO-4206: the "Reply to this" box over a selected passage of a reply (renderer/quote-popover.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const REPLY = readFileSync(new URL('../renderer/quote-reply.js', import.meta.url), 'utf8');
const POP = readFileSync(new URL('../renderer/quote-popover.js', import.meta.url), 'utf8');
const RENDERER = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const ic = (n) => '<svg data-i="' + n + '"></svg>';

/** Both scripts in one context (no `document`: the listeners are not wired), with a fake renderer around them. */
function world() {
  const calls = {render: 0, submit: 0, voiceStop: 0, toast: []};
  const c = vm.createContext({
    S: {sessionId: 's1'}, FOCUS: {entry: false}, VOICE: {state: 'idle'}, esc, ic,
    window: {getSelection() { return {removeAllRanges() {}}; }},
    render() { calls.render++; }, submit() { calls.submit++; }, voiceStop() { calls.voiceStop++; },
    toast(...a) { calls.toast.push(a); },
  });
  vm.runInContext(REPLY + '\n' + POP + '\nglobalThis.QR_POP = QR_POP;', c);
  c.calls = calls;
  return c;
}

/** Pretend the box is open over `text`, with a comment field holding `value`. */
function openBox(w, text, value) {
  const field = {value, dataset: {qrField: '1'}, style: {}, scrollHeight: 20, focused: 0, focus() { this.focused++; }};
  w.QR_POP.open = true; w.QR_POP.text = text; w.QR_POP.key = 's1';
  w.QR_POP.el = {querySelector: (s) => (s === '[data-qr-field]' ? field : null), contains: () => false,
    parentNode: {removeChild() {}}};
  return field;
}

function key(k, target, mods) {
  const ev = Object.assign({key: k, target, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false,
    prevented: false, stopped: false,
    preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }}, mods || {});
  return ev;
}

test('Enter in the comment puts the quote and the comment on the draft, closes the box and moves the caret to the message box', () => {
  const w = world();
  const field = openBox(w, 'the passage', 'my comment');
  const ev = key('Enter', field);
  assert.equal(w.qrPopKeydown(ev), true);
  assert.equal(ev.prevented, true);
  assert.deepEqual(w.qrList().map((x) => [x.quote, x.comment]), [['the passage', 'my comment']]);
  assert.equal(w.QR_POP.open, false);
  assert.equal(w.FOCUS.entry, true);
  assert.equal(w.calls.render, 1);
  assert.equal(w.calls.submit, 0, 'Enter adds, it does not send');
});

test('Cmd+Enter adds and sends; Shift+Enter is a new line in the comment', () => {
  const w = world();
  let field = openBox(w, 'p', 'c');
  const shift = key('Enter', field, {shiftKey: true});
  assert.equal(w.qrPopKeydown(shift), true);
  assert.equal(shift.prevented, false, 'the newline is typed');
  assert.equal(w.qrList().length, 0);
  w.qrPopKeydown(key('Enter', field, {metaKey: true}));
  assert.equal(w.calls.submit, 1);
  assert.equal(w.qrList().length, 1);
});

test('the quote lands on the chat it was taken in, even after a switch', () => {
  const w = world();
  const field = openBox(w, 'from s1', '');
  w.S.sessionId = 's2';
  w.qrPopKeydown(key('Enter', field));
  assert.equal(w.qrHasAny('s1'), true);
  assert.equal(w.qrHasAny('s2'), false);
});

test('Escape closes the box, but a live dictation take is the window’s Escape first', () => {
  const w = world();
  openBox(w, 'p', '');
  w.VOICE.state = 'recording';
  assert.equal(w.qrPopKeydown(key('Escape', {})), false);
  assert.equal(w.QR_POP.open, true);
  w.VOICE.state = 'idle';
  const ev = key('Escape', {});
  assert.equal(w.qrPopKeydown(ev), true);
  assert.equal(ev.stopped, true);
  assert.equal(w.QR_POP.open, false);
});

test('Enter while dictating stops the take instead of adding the quote', () => {
  const w = world();
  const field = openBox(w, 'p', '');
  w.VOICE.state = 'recording';
  w.qrPopKeydown(key('Enter', field));
  assert.equal(w.calls.voiceStop, 1);
  assert.equal(w.qrList().length, 0);
});

test('the first typed character goes into the comment; Cmd+C and keys typed in a field are left alone', () => {
  const w = world();
  const field = openBox(w, 'p', '');
  const t = key('w', {tagName: 'DIV'});
  assert.equal(w.qrPopKeydown(t), true);
  assert.equal(field.value, 'w');
  assert.equal(field.focused, 1);
  assert.equal(w.qrPopKeydown(key('c', {tagName: 'DIV'}, {metaKey: true})), false, 'native copy of the selection');
  assert.equal(w.qrPopKeydown(key('x', {tagName: 'TEXTAREA', dataset: {}})), false, 'the message box keeps its own typing');
  assert.equal(field.value, 'w');
});

test('dictation started from the box lands in its comment, and only then', () => {
  const w = world();
  const field = openBox(w, 'p', 'so');
  assert.equal(w.qrVoiceTake('hello'), false, 'a take from the composer mic is the composer’s');
  w.QR_POP.voice = true;
  assert.equal(w.qrVoiceTake('hello'), true);
  assert.equal(field.value, 'so hello');
  assert.equal(w.QR_POP.voice, false);
  assert.match(RENDERER, /if \(typeof qrVoiceTake === 'function' && qrVoiceTake\(text\)\) \{ refreshVoice\(\); return text; \}/);
});

/* The selection rules, against fake DOM nodes. */
function node(inReply, blocked) {
  return {nodeType: 1, closest(sel) {
    if (sel.startsWith('button')) return blocked ? {} : null;
    if (sel === '.tk-asst .prose') return inReply || null;
    return null;
  }};
}
function sel(a, f, text) {
  return {isCollapsed: false, rangeCount: 1, anchorNode: a, focusNode: f, toString: () => text,
    getRangeAt: () => ({getBoundingClientRect: () => ({left: 10, top: 20, bottom: 40, width: 100})})};
}

test('a quote starts only inside one agent reply, never on a button, a field or across two messages', () => {
  const w = world();
  const reply = {}, other = {};
  assert.deepEqual(w.qrSelectionQuote(sel(node(reply), node(reply), '  words  ')).text, 'words');
  assert.equal(w.qrSelectionQuote(sel(node(reply), node(other), 'x')), null, 'across two replies');
  assert.equal(w.qrSelectionQuote(sel(node(null), node(null), 'x')), null, 'the person’s own bubble, the composer');
  assert.equal(w.qrSelectionQuote(sel(node(reply, true), node(reply), 'x')), null, 'a code block’s Copy button');
  assert.equal(w.qrSelectionQuote(sel(node(reply), node(reply), '   ')), null);
  assert.equal(w.qrSelectionQuote({isCollapsed: true, rangeCount: 1}), null);
  assert.equal(w.qrSelectionQuote(null), null);
});

test('the box goes under the selection, above it near the bottom, and never past the window edge', () => {
  const w = world();
  assert.deepEqual(w.qrPlace({left: 100, top: 100, bottom: 120, width: 200}, 1000, 800, 360, 120), {left: 20, top: 128, width: 360});
  assert.equal(w.qrPlace({left: 100, top: 700, bottom: 720, width: 40}, 1000, 800, 360, 120).top, 572, 'flipped above');
  assert.equal(w.qrPlace({left: 950, top: 10, bottom: 30, width: 40}, 1000, 800, 360, 120).left, 632, 'kept inside on the right');
  assert.equal(w.qrPlace({left: 0, top: 10, bottom: 30, width: 10}, 300, 800, 360, 120).width, 284, 'narrow window');
});

test('the box markup: the quote escaped, the field, the mic only where dictation exists, the arrow', () => {
  const w = world();
  const html = w.qrPopHTML('a <quote>', {esc, ic, mic: true});
  assert.match(html, /class="qrpop-q">a &lt;quote&gt;</);
  assert.match(html, /<textarea class="qrpop-in"[^>]*data-qr-field="1"/);
  assert.match(html, /data-qr="mic"/);
  assert.match(html, /data-qr="add"/);
  assert.match(html, /data-qr="close"/);
  assert.doesNotMatch(w.qrPopHTML('x', {esc, ic, mic: false}), /data-qr="mic"/);
  assert.doesNotMatch(html, /\u2014/);
});
