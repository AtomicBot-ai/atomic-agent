/* ---------------- ATO-4206: quotes from a reply, attached to the draft ----------------
   Loaded before renderer.js; declares only. Selecting text in an agent reply
   opens a small box next to it (quote-popover.js) with the quoted words and a
   field for a comment, as the Claude Code desktop app does. Enter puts the
   quote and its comment on the draft: a chip above the message box, one per
   quote, each with its own x. Several can wait there at once; all of them go
   with the next message and leave the box when it is sent.

   The message carries them as markdown, one block per quote, ahead of what
   was typed:

     > the quoted words
     > (every line of them)

     the comment on that quote

   so the agent reads which comment belongs to which passage. The bubble in
   the transcript draws those blocks as quotes (quote-bubble.js).

   Quotes belong to the chat they were made in: switching chats keeps each
   chat's own set (keyed by session id, '' for a chat not saved yet), the way
   the queue above the composer is kept per chat.

   The pure part is exported for test/quote-reply.test.mjs. */

const QR = {byChat: new Map(), seq: 0, sentKey: null};

/** At most this many quotes wait on one draft. */
const QR_MAX = 20;

/** At most this many characters of one quote: a longer one is cut and ends in "…" (message, chip, prompt alike). */
const QR_QUOTE_MAX = 4000;

/** A quote cut to QR_QUOTE_MAX, the cut marked with "…". */
function qrCapQuote(q) {
  return q.length > QR_QUOTE_MAX ? q.slice(0, QR_QUOTE_MAX - 1).trimEnd() + '…' : q;
}

/** The chat whose draft the quotes on screen belong to. */
function qrKey() {
  return typeof S !== 'undefined' && S && S.sessionId ? String(S.sessionId) : '';
}

/** The quotes waiting on the chat on screen (or on `key`), oldest first. */
function qrList(key) {
  const k = key === undefined ? qrKey() : key;
  return QR.byChat.get(k) || [];
}

function qrHasAny(key) { return qrList(key).length > 0; }

/**
 * Puts a quote (and its comment) on the draft. Returns the new entry, or null
 * when nothing was quoted or the draft is full. `clipped` says the quote was
 * longer than QR_QUOTE_MAX and was cut.
 */
function qrAdd(quote, comment, key) {
  const whole = String(quote == null ? '' : quote).replace(/\r\n?/g, '\n').replace(/^\s*\n|\n\s*$/g, '').trimEnd();
  if (!whole.trim()) return null;
  const q = qrCapQuote(whole);
  const k = key === undefined ? qrKey() : key;
  const list = QR.byChat.get(k) || [];
  if (list.length >= QR_MAX) return null;
  const entry = {id: ++QR.seq, quote: q, comment: String(comment == null ? '' : comment).replace(/\r\n?/g, '\n').trim()};
  QR.byChat.set(k, list.concat([entry]));
  return q === whole ? entry : Object.assign({clipped: true}, entry);
}

/** Takes one quote off the draft (its x). True when it was there. */
function qrRemove(id, key) {
  const k = key === undefined ? qrKey() : key;
  const list = QR.byChat.get(k) || [];
  const next = list.filter((x) => x.id !== Number(id));
  if (next.length === list.length) return false;
  if (next.length) QR.byChat.set(k, next); else QR.byChat.delete(k);
  return true;
}

/** One quote as markdown: every line behind "> ", then the comment under it. */
function qrBlock(entry) {
  const quoted = String(entry.quote).split('\n').map((line) => (line.trim() ? '> ' + line : '>')).join('\n');
  return entry.comment ? quoted + '\n\n' + entry.comment : quoted;
}

/** The pure compose: the quote blocks, then what was typed. Nothing waiting: the typed text untouched. */
function qrMessage(entries, typed) {
  const text = String(typed == null ? '' : typed).trim();
  if (!entries || !entries.length) return typed;
  const blocks = entries.map(qrBlock);
  if (text) blocks.push(text);
  return blocks.join('\n\n');
}

/**
 * The message submit() sends (renderer.js): the chat's quotes ahead of the
 * typed words. Remembers which chat they came from, because sending into an
 * unsaved chat gives it a session id before the draft is cleared.
 */
function qrComposeMessage(typed) {
  const key = qrKey();
  const list = qrList(key);
  QR.sentKey = list.length ? key : null;
  return qrMessage(list, typed);
}

/** The message went: its quotes leave the draft they were sent from. */
function qrClearSent() {
  if (QR.sentKey === null) return;
  QR.byChat.delete(QR.sentKey);
  QR.sentKey = null;
}

/** A chat that is deleted takes its waiting quotes with it. */
function qrForgetChat(key) { QR.byChat.delete(String(key || '')); }

/** One line of a quote for its chip: whitespace folded, cut with an ellipsis. */
function qrClip(text, max) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat;
}

/** The chips above the message box: the quote, its comment, and an x. Empty markup when nothing waits. */
function qrStripHTML(h) {
  const list = qrList();
  if (!list.length) return '';
  const e = (h && h.esc) || esc;
  const i = (h && h.ic) || ic;
  return '<div class="qrstrip" role="group" aria-label="Quotes for your next message">' + list.map((x) =>
    '<div class="qrchip" data-qr-chip="' + x.id + '" title="' + e(x.quote) + '">'
      + '<span class="qrchip-q">' + e(qrClip(x.quote, 160)) + '</span>'
      + (x.comment ? '<span class="qrchip-c">' + e(qrClip(x.comment, 160)) + '</span>' : '')
      + '<button class="iconbtn sm qrx" type="button" data-qr-remove="' + x.id + '" aria-label="Remove quote" title="Remove quote">' + i('x') + '</button>'
    + '</div>').join('') + '</div>';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {QR, QR_MAX, QR_QUOTE_MAX, qrCapQuote, qrList, qrHasAny, qrAdd, qrRemove, qrBlock, qrMessage,
    qrComposeMessage, qrClearSent, qrForgetChat, qrClip, qrStripHTML};
}
