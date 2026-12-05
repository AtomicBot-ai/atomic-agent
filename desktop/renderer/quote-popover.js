/* ---------------- ATO-4206: the "Reply to this" box over a selected passage ----------------
   Loaded before renderer.js; declares only. quote-popover-wire.js hooks these
   functions to the document, quote-popover-follow.js keeps the box on screen
   and on its chat. Only renderer.js functions are called at run time (render,
   toast, submit, the voice helpers). Selecting words in an agent reply opens a small
   box under the selection, as the Claude Code desktop app does: the quoted
   words, a field for a comment, a microphone and an arrow.

   - Enter (or the arrow) puts the quote and the comment on the draft as a
     chip above the message box (quote-reply.js) and moves the caret there.
     Cmd/Ctrl+Enter does the same and sends the message at once.
   - Shift+Enter is a new line in the comment. Escape closes the box.
   - The box takes the focus itself on open (not its field), so Escape and a
     screen reader reach it while the selection stays and the native Copy
     (Cmd+C, the context menu) works on it as before. The first typed
     character (not Space) moves into the comment field, and so does a click.
   - Escape closes the box when the focus is in it or on the page, never when
     the person is typing in another field (the message box keeps its Escape).
   - Nothing opens for a selection in the message box or any other field, on
     a button (a code block's Copy), in the person's own bubble, or across
     two messages.
   - A click elsewhere, a wheel scroll or a new selection closes an untouched box;
     a box with a comment typed in stays until Escape, its x, or Enter.
   - Opening another chat closes the box; a comment typed in it is kept as a
     quote on the chat it was opened in, never on the new one.

   The microphone uses the composer's dictation (renderer.js voiceToggle): the
   words it hears go into this field instead of the message box (qrVoiceTake,
   called from voiceInsert). The pure part is exported for
   test/quote-popover.test.mjs. */

const QR_POP = {open: false, text: '', key: '', voice: false, el: null, timer: null, range: null};

const QR_POP_W = 360;      // the box's width, px (css/quote-reply.css)
const QR_POP_GAP = 8;      // between the selection and the box, and from the window edge

function qrElementOf(node) {
  if (!node) return null;
  return node.nodeType === 1 ? node : node.parentElement || null;
}

/** The reply a node sits in (`.tk-asst .prose`), or null when the node is somewhere a quote must not start. */
function qrReplyOf(node) {
  const el = qrElementOf(node);
  if (!el || typeof el.closest !== 'function') return null;
  if (el.closest('button, input, textarea, select, [contenteditable=""], [contenteditable="true"], .qrpop')) return null;
  return el.closest('.tk-asst .prose');
}

/** What the selection quotes: its text and box, or null when it is empty or not inside one reply. */
function qrSelectionQuote(sel) {
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = String(sel.toString() || '').trim();
  if (!text) return null;
  const a = qrReplyOf(sel.anchorNode), f = qrReplyOf(sel.focusNode);
  if (!a || a !== f) return null;
  const range = sel.getRangeAt(0);
  const rect = range && typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null;
  // Kept so the box can follow the passage when the transcript scrolls or the window resizes.
  return {text, rect, range: range && typeof range.cloneRange === 'function' ? range.cloneRange() : range || null};
}

/** Where the box goes: under the selection, above it when there is no room below, always inside the window. */
function qrPlace(rect, vw, vh, w, h) {
  const width = Math.min(w, vw - 2 * QR_POP_GAP);
  let left = rect.left + (rect.width - width) / 2;
  left = Math.max(QR_POP_GAP, Math.min(left, vw - width - QR_POP_GAP));
  let top = rect.bottom + QR_POP_GAP;
  if (top + h > vh - QR_POP_GAP && rect.top - QR_POP_GAP - h >= QR_POP_GAP) top = rect.top - QR_POP_GAP - h;
  top = Math.max(QR_POP_GAP, Math.min(top, vh - h - QR_POP_GAP));
  return {left: Math.round(left), top: Math.round(top), width: Math.round(width)};
}

function qrVoiceLive() {
  return typeof VOICE !== 'undefined' && (VOICE.state === 'recording' || VOICE.state === 'starting' || VOICE.state === 'finishing');
}

/** The box's markup: the quote, the comment field, the microphone (where dictation exists) and the arrow. */
function qrPopHTML(text, h) {
  const e = (h && h.esc) || esc, i = (h && h.ic) || ic;
  const mic = h && 'mic' in h ? h.mic : !(typeof BR !== 'undefined' && BR && BR.voiceSupported === false);
  return '<div class="qrpop-q">' + e(qrClip(text, 400)) + '</div>'
    + '<div class="qrpop-row">'
      + '<textarea class="qrpop-in" rows="1" data-qr-field="1" placeholder="Reply to this…" aria-label="Your comment on the quote"></textarea>'
      + (mic ? '<button class="qrpop-btn qrpop-mic" type="button" data-qr="mic" aria-pressed="false" title="Dictate a comment" aria-label="Dictate a comment">' + i('mic') + '</button>' : '')
      + '<button class="qrpop-btn qrpop-go" type="button" data-qr="add" title="Add to your message (Enter) · ⌘Enter sends" aria-label="Add to your message">' + i('up') + '</button>'
    + '</div>'
    + '<button class="iconbtn sm qrpop-x" type="button" data-qr="close" title="Close (Esc)" aria-label="Close">' + i('x') + '</button>';
}

function qrField() { return QR_POP.el ? QR_POP.el.querySelector('[data-qr-field]') : null; }

/** The focus is on one of the box's controls (the box itself holds it from the start, which does not count). */
function qrFocusInside() {
  if (!QR_POP.el || typeof document === 'undefined') return false;
  const a = document.activeElement;
  return !!a && a !== QR_POP.el && QR_POP.el.contains(a);
}

/** A box nobody has typed into or clicked: one a click elsewhere, a scroll or a new selection may close. */
function qrPristine() {
  const f = qrField();
  return !(f && f.value.trim()) && !qrFocusInside() && !QR_POP.voice;
}

function qrPopOpen(text, rect, range) {
  if (typeof document === 'undefined') return;
  qrPopClose();
  const el = document.createElement('div');
  el.className = 'qrpop'; el.id = 'qrpop';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Reply to the selected text');
  el.tabIndex = -1;
  el.innerHTML = qrPopHTML(text);
  document.body.appendChild(el);
  // The chat the quote was taken in: the box lives on that chat only (quote-popover-follow.js).
  QR_POP.open = true; QR_POP.text = text; QR_POP.key = qrKey(); QR_POP.el = el; QR_POP.voice = false;
  QR_POP.range = range || null;
  const r = rect || {left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0};
  const at = qrPlace(r, window.innerWidth, window.innerHeight, QR_POP_W, el.offsetHeight || 120);
  el.style.left = at.left + 'px'; el.style.top = at.top + 'px'; el.style.width = at.width + 'px';
  // Focusing a non-editable box keeps the selection, so Copy still works on it.
  try { el.focus({preventScroll: true}); } catch (err) { /* fine */ }
  QR_POP.timer = setInterval(qrPopTick, 200);
}

/** Every 200ms while the box is open: the chat check, and the microphone showing it listens while the take is this box's. */
function qrPopTick() {
  if (typeof qrPopFollowChat === 'function' && qrPopFollowChat()) return;
  const b = QR_POP.el && QR_POP.el.querySelector('[data-qr="mic"]');
  if (QR_POP.voice && !qrVoiceLive()) QR_POP.voice = false;
  const on = QR_POP.voice && qrVoiceLive();
  if (b) { b.classList.toggle('rec', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
}

function qrPopClose() {
  if (QR_POP.timer) clearInterval(QR_POP.timer);
  if (QR_POP.el && QR_POP.el.parentNode) QR_POP.el.parentNode.removeChild(QR_POP.el);
  QR_POP.open = false; QR_POP.text = ''; QR_POP.key = ''; QR_POP.el = null; QR_POP.timer = null; QR_POP.voice = false;
  QR_POP.range = null;
}

/** Enter / the arrow: the quote and its comment go on the draft; with `sendNow` the message goes too. */
function qrPopAttach(sendNow) {
  if (!QR_POP.open) return false;
  // Another chat is on screen: the box acts on the chat it was opened in only, and never sends there.
  if (typeof qrPopFollowChat === 'function' && qrPopFollowChat()) return false;
  const f = qrField();
  const entry = qrAdd(QR_POP.text, f ? f.value : '', QR_POP.key);
  if (!entry) {
    if (typeof toast === 'function') toast('Too many quotes', 'Send the message, or remove a quote, then add this one', 'bad');
    return false;
  }
  if (entry.clipped && typeof toast === 'function') toast('Quote shortened', 'Only the first ' + QR_QUOTE_MAX.toLocaleString('en-US') + ' characters go with the message');
  qrPopClose();
  try { const sel = window.getSelection(); if (sel) sel.removeAllRanges(); } catch (err) { /* fine */ }
  if (typeof FOCUS !== 'undefined' && FOCUS) FOCUS.entry = true;
  if (typeof render === 'function') render();
  if (sendNow && typeof submit === 'function') submit();
  return true;
}

/** The words dictation heard, when the take was started from this box (renderer.js voiceInsert). True when they landed here. */
function qrVoiceTake(text) {
  if (!QR_POP.voice) return false;
  QR_POP.voice = false;
  const f = qrField();
  if (!QR_POP.open || !f) return false;
  const before = f.value;
  f.value = before + (before && !/\s$/.test(before) ? ' ' : '') + text;
  f.focus();
  qrAutosize(f);
  return true;
}

function qrAutosize(f) {
  f.style.height = 'auto';
  f.style.height = Math.min(f.scrollHeight, 120) + 'px';
}

/** Keys while the box is open (capture phase, ahead of the window's own handler). True when the key was the box's. */
function qrPopKeydown(e) {
  if (!QR_POP.open || e.isComposing || e.keyCode === 229) return false;
  const t = e.target, tag = t && t.tagName;
  const inField = !!(t && t.dataset && t.dataset.qrField);
  const inBox = !!(QR_POP.el && t && QR_POP.el.contains(t));
  const otherField = !inBox && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!(t && t.isContentEditable));
  if (e.key === 'Escape') {
    if (qrVoiceLive()) return false;   // the window's Escape discards the take first (renderer.js)
    if (otherField && !inField) return false;   // the message box (slash menu, cancel edit) keeps its own Escape
    e.preventDefault(); e.stopPropagation(); qrPopClose(); return true;
  }
  if (inField) {
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault(); e.stopPropagation();
      if (qrVoiceLive()) { if (VOICE.state !== 'finishing' && typeof voiceStop === 'function') voiceStop(); return true; }
      qrPopAttach(e.metaKey || e.ctrlKey);
      return true;
    }
    e.stopPropagation();   // typing in the comment is never a window shortcut
    return true;
  }
  // The first typed character starts the comment; the selection was there to be copied until then.
  // Space is not one: it scrolls the page, as it did before the box opened.
  const typing = typeof e.key === 'string' && e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey;
  if (typing && !otherField) {
    const f = qrField();
    if (!f) return false;
    e.preventDefault(); e.stopPropagation();
    f.focus(); f.value += e.key; qrAutosize(f);
    return true;
  }
  return false;
}

/** A click on the box's buttons, or on a quote chip's x above the message box. */
function qrClick(e) {
  const t = e.target && e.target.closest ? e.target : null;
  if (!t) return false;
  const rm = t.closest('[data-qr-remove]');
  if (rm) {
    e.preventDefault();
    if (qrRemove(rm.dataset.qrRemove) && typeof render === 'function') render();
    return true;
  }
  const b = t.closest('.qrpop [data-qr]');
  if (!b) return false;
  e.preventDefault();
  const a = b.dataset.qr;
  if (a === 'close') qrPopClose();
  else if (a === 'add') qrPopAttach(false);
  else if (a === 'mic' && typeof voiceToggle === 'function') {
    if (!qrVoiceLive()) QR_POP.voice = true;
    voiceToggle();
  }
  return true;
}

/** After a mouse or keyboard selection: open the box for a quote, or close an untouched one. */
function qrCheckSelection() {
  if (QR_POP.open && qrFocusInside()) return;
  const q = qrSelectionQuote(window.getSelection());
  if (!q) { if (QR_POP.open && qrPristine()) qrPopClose(); return; }
  if (QR_POP.open && !qrPristine()) return;
  qrPopOpen(q.text, q.rect, q.range);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {QR_POP, QR_POP_W, qrReplyOf, qrSelectionQuote, qrPlace, qrPopHTML};
}
