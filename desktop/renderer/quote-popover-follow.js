/* ---------------- ATO-4206: the reply box stays on its passage, on screen and on its chat ----------------
   Loaded before renderer.js, after quote-popover.js; declares only.

   - The transcript scrolls (the person, the keyboard, a scrollbar drag, or a
     streaming reply scrolling itself) and the window resizes: the box moves
     with the passage it quotes. When the passage has left the window an
     untouched box closes; one with a comment typed in stays, pinned inside
     the window.
   - Another chat comes on screen: the box closes. A comment typed in it is
     kept as a quote on the chat the box was opened in (its draft), never on
     the chat now on screen, and nothing is sent.

   The pure part is exported for test/quote-popover-follow.test.mjs. */

/** The box kept inside the window: `left`/`top` moved in so a box of w x h fits, with the usual gap. */
function qrClampBox(left, top, w, h, vw, vh) {
  const width = Math.min(w, vw - 2 * QR_POP_GAP);
  const l = Math.max(QR_POP_GAP, Math.min(left, vw - width - QR_POP_GAP));
  const t = Math.max(QR_POP_GAP, Math.min(top, vh - h - QR_POP_GAP));
  return {left: Math.round(l), top: Math.round(t), width: Math.round(width)};
}

/** Where the quoted passage is now, or null when it is gone from the page or out of the window. */
function qrPassageRect(range, vh) {
  if (!range || typeof range.getBoundingClientRect !== 'function') return null;
  const node = range.startContainer;
  if (node && node.isConnected === false) return null;   // a re-render replaced the reply's nodes
  const r = range.getBoundingClientRect();
  if (!r || (!r.width && !r.height)) return null;
  if (r.bottom < 0 || r.top > vh) return null;
  return r;
}

/** Moves the box with its passage, or keeps it inside the window; closes an untouched box whose passage left. */
function qrPopReflow() {
  if (!QR_POP.open || !QR_POP.el || typeof window === 'undefined') return;
  const el = QR_POP.el, vw = window.innerWidth, vh = window.innerHeight;
  const h = el.offsetHeight || 120;
  const r = qrPassageRect(QR_POP.range, vh);
  let at;
  if (r) at = qrPlace(r, vw, vh, QR_POP_W, h);
  else if (QR_POP.range && qrPristine()) { qrPopClose(); return; }
  else at = qrClampBox(parseFloat(el.style.left) || 0, parseFloat(el.style.top) || 0, QR_POP_W, h, vw, vh);
  el.style.left = at.left + 'px'; el.style.top = at.top + 'px'; el.style.width = at.width + 'px';
}

let QR_REFLOW_QUEUED = false;

/** qrPopReflow once per frame, however many scroll and resize events arrive in it. */
function qrPopReflowSoon() {
  if (!QR_POP.open || QR_REFLOW_QUEUED) return;
  QR_REFLOW_QUEUED = true;
  const run = () => { QR_REFLOW_QUEUED = false; qrPopReflow(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 16);
}

/**
 * The same chat, seen through a key change submit() makes itself: an unsaved
 * chat ('') gets a 'waiting-' id when its first message goes.
 */
function qrSameChat(from, to) {
  return from === to || (from === '' && String(to).startsWith('waiting-'));
}

/**
 * Called on every tick of the open box and before Enter acts. When another
 * chat is on screen: keeps a typed comment as a quote on the box's own chat,
 * closes the box, and returns true. False while the box's chat is on screen.
 */
function qrPopFollowChat() {
  if (!QR_POP.open) return false;
  const now = qrKey();
  if (qrSameChat(QR_POP.key, now)) { QR_POP.key = now; return false; }
  const f = qrField();
  const comment = f ? String(f.value || '').trim() : '';
  const kept = comment ? qrAdd(QR_POP.text, comment, QR_POP.key) : null;
  qrPopClose();
  if (kept && typeof toast === 'function') toast('Quote kept', 'Your comment waits on the chat you took the quote from');
  return true;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {qrClampBox, qrPassageRect, qrSameChat};
}
