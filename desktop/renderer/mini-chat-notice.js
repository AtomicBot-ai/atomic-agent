/* ---------------- ATO-2736: the mini chat's one-line notice ----------------
   mini-chat.html's line over the message box: why the hotkey opened the
   window without the selected text, with a button that fixes it (Raycast
   and PopClip say so in one line instead of opening empty). main decides
   what to say (main/selected-text-grab.ts selectionMissNotice) and hands
   it over in app:quickEntryOpened's `notice`; this draws it.
   ATO-2750: the same line says why a Replace did not go, with "Copy answer".

   The pure part is exported for test/mini-chat-notice.test.mjs. */

/** main's notice as the line draws it, or null for nothing. */
function mcSelectionNoticeView(n) {
  if (!n || typeof n !== 'object' || typeof n.text !== 'string' || !n.text) return null;
  return n.settings === true
    ? {text: n.text, tone: null, button: 'Allow access', act: 'settings', title: 'Open Settings to allow Accessibility access'}
    : {text: n.text, tone: null, button: null, act: null};
}

/** Draws `view` in #mc-notice (null hides it); the button calls onAct(view.act). */
function mcShowNotice(view, onAct) {
  const box = document.getElementById('mc-notice');
  if (!box) return;
  if (!view) { box.hidden = true; return; }
  box.className = 'mc-notice' + (view.tone ? ' ' + view.tone : '');
  const t = document.getElementById('mc-notice-text');
  t.textContent = view.text;
  t.title = view.text;   // the chip cuts a long line; the whole of it on hover
  const b = document.getElementById('mc-notice-btn');
  b.hidden = !view.button;
  b.textContent = view.button || '';
  b.title = view.title || '';
  b.onclick = view.button ? () => onAct(view.act) : null;
  const x = document.getElementById('mc-notice-x');
  if (x) x.onclick = () => { box.hidden = true; };
  box.hidden = false;
}

/**
 * ATO-2750: a Replace that did not go. main brought this window back; the
 * line says why, with "Copy answer" for a paste by hand.
 */
function mcReplaceFailedView(line) {
  return {text: typeof line === 'string' && line ? line : 'The text could not be replaced.', tone: 'bad', button: 'Copy answer', act: 'copy'};
}

function mcReplaceFailed(line, answer, br) {
  mcShowNotice(mcReplaceFailedView(line), () => {
    if (!br || !br.quickEntryCopy) return;
    br.quickEntryCopy(answer).then((r) => {
      mcShowNotice(r && r.ok
        ? {text: 'Copied. Paste it where you want it.', tone: null, button: null, act: null}
        : {text: 'The answer could not be copied. Select it in the chat and copy it.', tone: 'bad', button: null, act: null}, () => {});
    }, () => {});
  });
}

/** The hook mini-chat.js calls once the window knows what it opened with. */
function mcSelectionNotice(notice, br) {
  mcShowNotice(mcSelectionNoticeView(notice), (act) => {
    // Settings › General in the main window; main closes this one.
    if (act === 'settings' && br && br.quickEntryOpenSettings) br.quickEntryOpenSettings().catch(() => {});
  });
}

if (typeof module !== 'undefined' && module.exports) module.exports = {mcSelectionNoticeView, mcShowNotice, mcSelectionNotice, mcReplaceFailedView, mcReplaceFailed};
