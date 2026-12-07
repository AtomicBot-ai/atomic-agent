// ATO-4206: the reply box's listeners on the page (renderer/quote-popover-wire.js).
// These run the real scripts against a fake document, so dropping a listener
// (the click on a chip's x, the mouseup that opens the box, the scroll that
// moves it) turns a test red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

/** Values made in the vm context have its own Array/Object prototypes, which deepStrictEqual compares; copy them into this realm first. */
const plain = (v) => JSON.parse(JSON.stringify(v));
const read = (f) => readFileSync(new URL('../renderer/' + f, import.meta.url), 'utf8');
const SRC = ['quote-reply.js', 'quote-popover.js', 'quote-popover-follow.js', 'quote-popover-wire.js'].map(read).join('\n');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const ic = (n) => '<svg data-i="' + n + '"></svg>';

/** The box element qrPopOpen creates: its comment field and mic are fixed objects. */
function fakeBox(doc) {
  const field = {tagName: 'TEXTAREA', value: '', dataset: {qrField: '1'}, style: {}, scrollHeight: 20,
    focus() { doc.activeElement = field; }, closest: () => null};
  const mic = {attrs: {}, classList: {toggle() {}}, setAttribute(k, v) { mic.attrs[k] = v; }};
  const el = {tagName: 'DIV', style: {}, attrs: {}, offsetHeight: 120, parentNode: null, field, mic,
    setAttribute(k, v) { el.attrs[k] = String(v); },
    focus() { doc.activeElement = el; },
    contains: (n) => n === el || n === field || n === mic,
    querySelector: (s) => (s === '[data-qr-field]' ? field : s === '[data-qr="mic"]' ? mic : null),
    closest: () => null};
  return el;
}

/** A selection inside one agent reply, its passage at `rect` (a getter, so a test can scroll it). */
function selection(text, at) {
  const reply = {};
  const node = {nodeType: 1, closest: (s) => (s === '.tk-asst .prose' ? reply : null)};
  const range = {startContainer: {isConnected: true}, getBoundingClientRect: () => at.rect, cloneRange() { return range; }};
  return {isCollapsed: false, rangeCount: 1, anchorNode: node, focusNode: node, toString: () => text,
    getRangeAt: () => range, removeAllRanges() {}};
}

function world() {
  const docL = [], winL = [];
  const calls = {render: 0, submit: 0, toast: []};
  const doc = {activeElement: null, querySelectorAll: () => [],
    addEventListener(type, fn, opt) { docL.push({type, fn, capture: opt === true || !!(opt && opt.capture)}); },
    createElement: () => fakeBox(doc),
    body: {appendChild(el) { el.parentNode = doc.body; }, removeChild(el) { el.parentNode = null; }}};
  const at = {rect: {left: 100, top: 100, bottom: 120, width: 200, height: 20}};
  const win = {innerWidth: 1100, innerHeight: 700, sel: null,
    addEventListener(type, fn) { winL.push({type, fn}); },
    getSelection() { return win.sel || {removeAllRanges() {}}; }};
  const c = vm.createContext({
    document: doc, window: win, S: {sessionId: 's1'}, FOCUS: {entry: false}, VOICE: {state: 'idle'}, esc, ic,
    setTimeout: (f) => f(), setInterval: () => 1, clearInterval() {}, requestAnimationFrame: (f) => f(),
    render() { calls.render++; }, submit() { calls.submit++; }, toast(...a) { calls.toast.push(a); },
  });
  vm.runInContext(SRC + '\nglobalThis.QR_POP = QR_POP;', c);
  const fire = (type, ev) => { for (const l of docL.filter((x) => x.type === type)) l.fn(ev); };
  const fireWin = (type, ev) => { for (const l of winL.filter((x) => x.type === type)) l.fn(ev); };
  /** Select `text` in a reply and let go of the mouse: the box opens over it. */
  const select = (text) => { win.sel = selection(text, at); fire('mouseup', {target: {}}); };
  return {c, doc, win, at, calls, docL, winL, fire, fireWin, select};
}

const ev = (props) => Object.assign({prevented: false, stopped: false, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false,
  preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }}, props);

test('every listener the box needs is on the page, once, and only from the wire file', () => {
  const w = world();
  const on = (type) => w.docL.filter((l) => l.type === type);
  for (const t of ['keydown', 'click', 'mousedown', 'scroll', 'wheel']) {
    assert.equal(on(t).length, 1, t);
    assert.equal(on(t)[0].capture, true, t + ' in the capture phase');
  }
  for (const t of ['mouseup', 'keyup', 'input']) assert.equal(on(t).length, 1, t);
  assert.equal(w.winL.filter((l) => l.type === 'resize').length, 1);
  assert.doesNotMatch(read('quote-popover.js'), /addEventListener/, 'quote-popover.js declares only');
  assert.equal(typeof w.win.__qrOpen, 'function');
});

test('a mouse selection in a reply opens the box over it, and the box takes the focus', () => {
  const w = world();
  w.select('the words');
  const P = w.c.QR_POP;
  assert.equal(P.open, true);
  assert.equal(P.text, 'the words');
  assert.equal(P.el.attrs.role, 'dialog');
  assert.equal(w.doc.activeElement, P.el, 'focus moves into the dialog (not its field)');
  assert.equal(P.el.style.top, '128px', 'under the selection');
  // Focus on the box itself still counts as untouched: a click elsewhere closes it.
  w.fire('mousedown', ev({target: {}}));
  assert.equal(P.open, false);
});

test('the x on a quote chip takes that quote off the draft', () => {
  const w = world();
  const a = w.c.qrAdd('one', ''), b = w.c.qrAdd('two', '');
  const x = ev({target: {closest: (s) => (s === '[data-qr-remove]' ? {dataset: {qrRemove: String(a.id)}} : null)}});
  w.fire('click', x);
  assert.equal(x.prevented, true);
  assert.deepEqual(plain(w.c.qrList().map((q) => q.id)), [b.id]);
  assert.equal(w.calls.render, 1);
});

test('the box’s arrow puts the quote and comment on the draft', () => {
  const w = world();
  w.select('passage');
  w.c.QR_POP.el.field.value = 'why?';
  w.fire('click', ev({target: {closest: (s) => (s === '.qrpop [data-qr]' ? {dataset: {qr: 'add'}} : null)}}));
  assert.deepEqual(plain(w.c.qrList().map((q) => [q.quote, q.comment])), [['passage', 'why?']]);
  assert.equal(w.c.QR_POP.open, false);
});

test('keys through the page listener: a typed letter starts the comment, Escape from the page closes', () => {
  const w = world();
  w.select('passage');
  w.fire('keydown', ev({key: 'k', target: w.c.QR_POP.el}));
  assert.equal(w.c.QR_POP.el.field.value, 'k');
  const esc1 = ev({key: 'Escape', target: {tagName: 'TEXTAREA', dataset: {}}});
  w.fire('keydown', esc1);
  assert.equal(w.c.QR_POP.open, true, 'Escape in the message box is the message box’s');
  w.fire('keydown', ev({key: 'Escape', target: w.c.QR_POP.el.field}));
  assert.equal(w.c.QR_POP.open, false);
});

test('a scroll moves the box with its passage; an untouched box closes when the passage leaves the window', () => {
  const w = world();
  w.select('passage');
  w.at.rect = {left: 100, top: 300, bottom: 320, width: 200, height: 20};   // streaming scrolled it down
  w.fire('scroll', {target: {}});
  assert.equal(w.c.QR_POP.el.style.top, '328px');
  w.at.rect = {left: 100, top: 900, bottom: 920, width: 200, height: 20};
  w.fire('scroll', {target: {}});
  assert.equal(w.c.QR_POP.open, false);
});

test('a box with a comment stays when its passage scrolls away, and a resize keeps it inside the window', () => {
  const w = world();
  w.select('passage');
  w.c.QR_POP.el.field.value = 'keep me';
  w.at.rect = {left: 100, top: -400, bottom: -380, width: 200, height: 20};
  w.fire('scroll', {target: {}});
  assert.equal(w.c.QR_POP.open, true);
  w.c.QR_POP.el.style.left = '900px';
  w.win.innerWidth = 600;
  w.fireWin('resize', {});
  assert.equal(w.c.QR_POP.el.style.left, '232px', '600 - 360 - 8');
  assert.ok(parseFloat(w.c.QR_POP.el.style.top) >= 8);
});
