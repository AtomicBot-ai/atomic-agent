/* ---------------- ATO-4206: the reply box, hooked to the page ----------------
   Loaded before renderer.js, after quote-popover.js and quote-popover-follow.js.
   qrPopWire puts every listener the box needs on the document and the window,
   and test/quote-popover-wire.test.mjs runs it against a fake document, so a
   listener dropped here turns a test red. Wired once at load in the app. */

function qrPopWire(doc, win) {
  doc.addEventListener('keydown', qrPopKeydown, true);
  // The box's buttons and a quote chip's x above the message box.
  doc.addEventListener('click', qrClick, true);
  doc.addEventListener('mousedown', (e) => {
    const inPop = QR_POP.el && QR_POP.el.contains(e.target);
    // A press on the box's buttons keeps the caret in the comment.
    if (inPop && e.target.closest && e.target.closest('[data-qr]')) e.preventDefault();
    if (!inPop && QR_POP.open && qrPristine()) qrPopClose();
  }, true);
  // A finished selection opens the box (or closes an untouched one).
  doc.addEventListener('mouseup', (e) => {
    if (QR_POP.el && QR_POP.el.contains(e.target)) return;
    setTimeout(qrCheckSelection, 0);
  });
  doc.addEventListener('keyup', (e) => {
    if (e.shiftKey && /^(Arrow|Home|End|Page)/.test(e.key)) setTimeout(qrCheckSelection, 0);
  });
  doc.addEventListener('input', (e) => {
    if (e.target && e.target.dataset && e.target.dataset.qrField) qrAutosize(e.target);
  });
  // The person scrolling away with the wheel closes an untouched box.
  doc.addEventListener('wheel', (e) => {
    if (QR_POP.open && !(QR_POP.el && QR_POP.el.contains(e.target)) && qrPristine()) qrPopClose();
  }, {capture: true, passive: true});
  // Any scroll (keyboard, scrollbar, a streaming reply's own) and a resize move the box with its passage.
  doc.addEventListener('scroll', qrPopReflowSoon, {capture: true, passive: true});
  win.addEventListener('resize', qrPopReflowSoon);

  /* Hooks for the screenshot run (test/visual/screens.mjs): the box over the
     last reply, and quotes on the draft, without driving a mouse selection. */
  win.__qrOpen = (text) => {
    const p = [...doc.querySelectorAll('.tk-asst .prose')].pop();
    qrPopOpen(String(text), p ? p.getBoundingClientRect() : null);
    return QR_POP.open;
  };
  win.__qrAdd = (text, comment) => { const r = qrAdd(text, comment); if (typeof render === 'function') render(); return !!r; };
  win.__qrState = () => ({open: QR_POP.open, text: QR_POP.text, quotes: qrList().map((x) => ({quote: x.quote, comment: x.comment}))});
  win.__qrClose = () => { qrPopClose(); };
  win.__qrClear = () => { qrPopClose(); QR.byChat.clear(); if (typeof render === 'function') render(); };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') qrPopWire(document, window);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {qrPopWire};
}
