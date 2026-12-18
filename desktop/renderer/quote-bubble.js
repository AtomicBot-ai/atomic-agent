/* ---------------- ATO-4206: quotes drawn in the user's bubble ----------------
   Loaded before renderer.js; declares only. A message sent with quotes from a
   reply (quote-reply.js) carries them as markdown blocks ("> " lines). The
   bubble used to print those lines as they are, so the person read their own
   message as a column of ">" marks. Now each run of quote lines is drawn as a
   quote block (a bar on the left, the words under it), and the comment that
   follows reads as ordinary text, as Claude Code and ChatGPT show a reply to
   a passage.

   Only the drawing changes: the stored message, Copy and Edit keep the
   markdown, and the agent receives it unchanged.

   attUserBody (attachments.js) calls qrBubbleHTML for the words of a user
   message. The pure part is exported for test/quote-bubble.test.mjs. */

/** A line that belongs to a quote block: ">" alone, or "> " and words. */
const QR_QUOTE_LINE = /^>(?: (.*))?$/;

/** The message split into runs: {quote: true, text} for each block of "> " lines, {quote: false, text} between them. */
function qrSplitQuotes(text) {
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  const parts = [];
  for (const line of lines) {
    const m = QR_QUOTE_LINE.exec(line);
    const quote = !!m;
    const body = quote ? (m[1] || '') : line;
    const last = parts[parts.length - 1];
    if (last && last.quote === quote) last.lines.push(body);
    else parts.push({quote, lines: [body]});
  }
  return parts.map((p) => {
    let ls = p.lines;
    // The blank line that separates a block from its neighbours is the block's
    // margin now; kept, it would be drawn as an empty line under pre-wrap.
    if (!p.quote) {
      while (ls.length && !ls[0].trim()) ls = ls.slice(1);
      while (ls.length && !ls[ls.length - 1].trim()) ls = ls.slice(0, -1);
    }
    return {quote: p.quote, text: ls.join('\n')};
  }).filter((p) => p.quote || p.text);
}

/** The bubble's inner markup: the text escaped, quote blocks as `.qrq`. A message with no quote line is escaped exactly as before. */
function qrBubbleHTML(text, h) {
  const e = (h && h.esc) || esc;
  const raw = String(text == null ? '' : text);
  if (!/^>/m.test(raw)) return e(raw);
  const parts = qrSplitQuotes(raw);
  if (!parts.some((p) => p.quote)) return e(raw);
  return parts.map((p) => (p.quote
    ? '<span class="qrq">' + e(p.text) + '</span>'
    : '<span class="qrt">' + e(p.text) + '</span>')).join('');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {qrSplitQuotes, qrBubbleHTML};
}
