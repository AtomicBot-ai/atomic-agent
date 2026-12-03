/* ---------------- ATO-2736: the mini chat's notice ----------------
   mini-chat.html's line over the message box: why the hotkey opened the
   window without the selected text, and the buttons that fix it (Raycast
   and PopClip say so in one line instead of opening empty). main decides
   what to say (main/selected-text-grab.ts selectionMissNotice) and hands
   it over in app:quickEntryOpened's `notice`; this draws it.
   ATO-2750: the same line says why a Replace did not go, with "Copy answer".

   macOS access: "Allow access" opens System Settings › Privacy › Accessibility
   with this window kept open (app:quickEntryOpenAccessibility), then the line
   asks main every second whether access is there yet (app:quickEntryTrust)
   and says so the moment it is. "Don't ask again" turns "Use selected text"
   off; Settings › General turns it back on.

   The pure part is exported for test/mini-chat-notice.test.mjs. */

const MC_NOTICE_POLL_MS = 1000;
const MC_NOTICE_POLL_LIMIT = 180;   // three minutes of asking, then the line stops waiting

/** main's notice as the line draws it, or null for nothing. */
function mcSelectionNoticeView(n) {
  if (!n || typeof n !== 'object' || typeof n.text !== 'string' || !n.text) return null;
  if (n.settings === true) {
    return {text: n.text, tone: null, icon: 'lock', buttons: [
      {label: 'Allow access', act: 'access', primary: true, title: 'Open System Settings › Privacy & Security › Accessibility'},
      {label: 'Not now', act: 'hide'},
      {label: "Don't ask again", act: 'never', title: 'Stop reading the selection. Turn it back on in Settings › General.'},
    ]};
  }
  return {text: n.text, tone: null, icon: 'text', buttons: [
    {label: 'Paste', act: 'paste', primary: true, title: 'Use the text on the clipboard instead'},
    {label: 'Not now', act: 'hide'},
  ]};
}

/** The line once access is there. `hotkey` is the shortcut's label (Ctrl off macOS, main's hotkey.label()). */
function mcAccessGrantedView(hotkey) {
  const keys = typeof hotkey === 'string' && hotkey ? hotkey : 'the shortcut';
  return {text: 'Access granted. Select text and press ' + keys + ' again.', tone: 'good', icon: 'check', buttons: [{label: 'OK', act: 'hide', primary: true}]};
}

/** The line while System Settings is open and access is not there yet. */
function mcAccessWaitingView() {
  return {text: 'Turn on Atomic Agent in the list, then come back.', tone: null, icon: 'lock', buttons: [
    {label: 'Open again', act: 'access'},
    {label: 'Not now', act: 'hide'},
  ]};
}

/** The line after "Don't ask again". */
function mcNeverAskView() {
  return {text: 'Turned off. Settings › General turns it back on.', tone: null, icon: 'text', buttons: [{label: 'OK', act: 'hide', primary: true}]};
}

/** The line when Paste found nothing to paste. */
function mcPasteEmptyView() {
  return {text: 'The clipboard is empty. Copy the text, then press Paste.', tone: null, icon: 'text', buttons: [
    {label: 'Paste', act: 'paste', primary: true},
    {label: 'Not now', act: 'hide'},
  ]};
}

const MC_NOTICE_ICONS = {
  lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
  text: '<path d="M3 4h7M3 7.5h10M3 11h5"/><path d="M12.5 9.5v4M11 9.5h3M11 13.5h3"/>',
  check: '<circle cx="8" cy="8" r="5.5"/><path d="M5.6 8.2l1.7 1.7 3.2-3.4"/>',
  warn: '<path d="M8 2.8l5.6 9.7H2.4z"/><path d="M8 6.8v2.6M8 11.2v.1"/>',
};

/** The icon's markup: a 16px line drawing in the text colour. */
function mcNoticeIconSVG(name) {
  const body = MC_NOTICE_ICONS[name] || MC_NOTICE_ICONS.text;
  return '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
}

let mcNoticeTimer = null;
function mcNoticeStopPolling() { if (mcNoticeTimer) { clearInterval(mcNoticeTimer); mcNoticeTimer = null; } }

/** Draws `view` in #mc-notice (null hides it); each button calls onAct(button.act). */
function mcShowNotice(view, onAct) {
  const box = document.getElementById('mc-notice');
  if (!box) return;
  if (!view) { mcNoticeStopPolling(); box.hidden = true; return; }
  box.className = 'mc-notice' + (view.tone ? ' ' + view.tone : '');
  const icon = document.getElementById('mc-notice-icon');
  if (icon) icon.innerHTML = mcNoticeIconSVG(view.icon || (view.tone === 'bad' ? 'warn' : 'text'));
  document.getElementById('mc-notice-text').textContent = view.text;
  const row = document.getElementById('mc-notice-btns');
  row.textContent = '';
  for (const spec of view.buttons || []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn sm ' + (spec.primary ? 'btn-p' : 'btn-s');
    b.textContent = spec.label;
    if (spec.title) b.title = spec.title;
    b.dataset.act = spec.act;
    b.addEventListener('click', () => {
      if (spec.act === 'hide') { mcShowNotice(null); return; }
      onAct(spec.act, b);
    });
    row.appendChild(b);
  }
  box.hidden = false;
}

/**
 * ATO-2750: a Replace that did not go. main brought this window back; the
 * line says why, with "Copy answer" for a paste by hand.
 */
function mcReplaceFailedView(line) {
  return {text: typeof line === 'string' && line ? line : 'The text could not be replaced.', tone: 'bad', icon: 'warn', buttons: [
    {label: 'Copy answer', act: 'copy', primary: true},
    {label: 'Dismiss', act: 'hide'},
  ]};
}

function mcReplaceFailed(line, answer, br) {
  mcShowNotice(mcReplaceFailedView(line), () => {
    if (!br || !br.quickEntryCopy) return;
    br.quickEntryCopy(answer).then((r) => {
      mcShowNotice(r && r.ok
        ? {text: 'Copied. Paste it where you want it.', tone: 'good', icon: 'check', buttons: [{label: 'OK', act: 'hide', primary: true}]}
        : {text: 'The answer could not be copied. Select it in the chat and copy it.', tone: 'bad', icon: 'warn', buttons: [{label: 'Dismiss', act: 'hide'}]}, () => {});
    }, () => {});
  });
}

/**
 * The hook mini-chat.js calls once the window knows what it opened with.
 * `opts.hotkey` is the shortcut's label; `opts.paste(text)` takes clipboard
 * text in place of the selection that could not be read.
 */
function mcSelectionNotice(notice, br, opts) {
  const o = opts || {};
  const act = (what, button) => {
    if (what === 'access') {
      if (!br || !br.quickEntryOpenAccessibility) return;
      button.disabled = true;
      br.quickEntryOpenAccessibility().then(() => {
        mcShowNotice(mcAccessWaitingView(), act);
        mcNoticePoll(br, o.hotkey, act);
      }, () => { button.disabled = false; });
    } else if (what === 'never') {
      if (!br || !br.selectedTextSet) return;
      br.selectedTextSet({use: false}).then(() => mcShowNotice(mcNeverAskView(), act), () => {});
    } else if (what === 'paste') {
      if (!br || !br.quickEntryPaste) return;
      br.quickEntryPaste().then((r) => {
        const text = r && typeof r.text === 'string' ? r.text.trim() : '';
        if (!text) { mcShowNotice(mcPasteEmptyView(), act); return; }
        mcShowNotice(null);
        if (typeof o.paste === 'function') o.paste(text);
      }, () => {});
    }
  };
  mcShowNotice(mcSelectionNoticeView(notice), act);
}

/** Asks main whether access is there, once a second, until it is (or the line goes). */
function mcNoticePoll(br, hotkey, act) {
  mcNoticeStopPolling();
  if (!br || !br.quickEntryTrust) return;
  let left = MC_NOTICE_POLL_LIMIT;
  mcNoticeTimer = setInterval(() => {
    const box = document.getElementById('mc-notice');
    if (!box || box.hidden || --left < 0) { mcNoticeStopPolling(); return; }
    br.quickEntryTrust().then((r) => {
      if (!r || r.trusted !== true || !mcNoticeTimer) return;
      mcNoticeStopPolling();
      mcShowNotice(mcAccessGrantedView(hotkey), act);
    }, () => {});
  }, MC_NOTICE_POLL_MS);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {mcSelectionNoticeView, mcAccessGrantedView, mcAccessWaitingView, mcNeverAskView, mcPasteEmptyView,
    mcNoticeIconSVG, mcShowNotice, mcSelectionNotice, mcReplaceFailedView, mcReplaceFailed, MC_NOTICE_POLL_MS, MC_NOTICE_POLL_LIMIT};
}
