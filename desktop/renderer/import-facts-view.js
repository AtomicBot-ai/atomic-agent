/* ---------------- The facts import's sheet, drawn as HTML (ATO-1629, ATO-1061) ----------------
   Split out of import-facts.js (ATO-3922). Loaded after import-facts-logic.js
   and before import-facts.js (index.html); draws strings only, never the page.
   Reads renderer.js globals (BR, esc, ic) at run time, guarded. The helpers
   below are the page's globals in the window and required in Node; `var`, so
   the same names from the earlier script are reused, not redeclared. */

const IFACT_CLOUD_WARNING = 'Use a cloud model instead of the local one. The text of your chats will be sent to the provider you picked.';
const IFACT_CHATGPT_HINT = 'In ChatGPT, open Settings › Data controls › Export data. ChatGPT emails you a link to a .zip: choose that file here.';
const IFACT_SOURCE_NAMES = {claude: 'Claude', chatgpt: 'ChatGPT'};
/* ATO-2740: per-step titles, the close question, error words and the pick buttons live in
   import-facts-steps.js (loaded first, index.html); the Node tests require it. */
var IFS = typeof ifactStepTitle === 'function'
  ? {ifactStepTitle, ifactCloseNeedsAsk, ifactCloseAsk, ifactCloseAskHTML, ifactErrorView, ifactErrorHTML, ifactPickButtonsHTML}
  : require('./import-facts-steps.js');
var {ifactSupported, ifactCloudLabel, ifactProgressLine, ifactProgressPct, ifactModelLine, ifactApproved, ifactKeyWords, ifactResultLine} = typeof ifactCloudLabel === 'function'
  ? {ifactSupported, ifactCloudLabel, ifactProgressLine, ifactProgressPct, ifactModelLine, ifactApproved, ifactKeyWords, ifactResultLine}
  : require('./import-facts-logic.js');

/** The "Move from ChatGPT" card for Settings › Import and the onboarding import step; '' on an agent without the step. */
function ifactEntryHTML(caps, where) {
  if (!ifactSupported(caps)) return '';
  const h = ifactHelpers();
  const ob = where === 'ob';
  return '<div class="ifact-entry' + (ob ? ' ifact-entry--ob' : ' tk-card') + '">'
    + '<div class="ifact-entry-body"><div class="ifact-entry-t">Move from ChatGPT</div>'
    + '<div class="ifact-entry-d">Bring in what ChatGPT knows about you: the agent reads your ChatGPT data export and shows the facts it found. You pick which to keep.</div></div>'
    + '<button class="btn ' + (ob ? 'btn-s' : 'btn-s sm') + '" type="button" data-ifact="open:chatgpt">' + h.ic('arrowR') + 'Move from ChatGPT</button></div>';
}

function ifactBodyHTML(st, h) {
  const esc = h.esc;
  const name = IFACT_SOURCE_NAMES[st.source] || st.source;
  const info = st.info || {cloud: []};
  const err = IFS.ifactErrorHTML(st, esc);
  let body = '', foot = '';
  const close = (label) => '<button class="btn sm" type="button" data-ifact="close">' + esc(label || 'Not now') + '</button>';
  if (st.stage === 'pick') {
    body = '<p class="tk-help">The agent reads your own messages in the export and lists facts about you, such as your work or what you like. Nothing is saved until you pick.</p>'
      + '<div class="tk-field"><span class="tk-lbl">ChatGPT export</span>'
      + '<div class="ifact-file"><span class="ifact-path" title="' + esc(st.path) + '">' + esc(st.path || 'No file chosen') + '</span>'
      + IFS.ifactPickButtonsHTML(h.platform) + '</div>'
      + '<span class="tk-help">' + esc(IFACT_CHATGPT_HINT) + '</span></div>'
      + '<p class="tk-help">Your ChatGPT chats are not moved in as chats yet: only the facts about you.</p>' + err;
    foot = close() + '<button class="btn btn-p sm" type="button" data-ifact="next"' + (st.path ? '' : ' disabled') + '>Continue</button>';
  } else if (st.stage === 'choose') {
    const cloud = info.cloud || [];
    const pickRow = !st.cloudOn ? ''
      : cloud.length > 1
        ? '<label class="tk-field ifact-prov"><span class="tk-lbl">Provider</span><select class="tk-inp" data-ifact-field="provider">'
          + cloud.map((c) => '<option value="' + esc(c.id) + '"' + (c.id === st.cloudProvider ? ' selected' : '') + '>' + esc(c.label) + '</option>').join('') + '</select></label>'
        : '<p class="tk-help ifact-prov">Provider: <b>' + esc(ifactCloudLabel(info, st.cloudProvider)) + '</b></p>';
    body = '<p class="tk-help">' + (st.afterImport ? 'Your ' + esc(name) + ' chats are here. ' : '')
      + 'Now the agent can read your own messages in the ' + esc(name) + ' export and list facts about you, such as your work or what you like. '
      + 'You see each one with the words it came from, and pick which to keep.</p>'
      + '<div class="ifact-model">' + h.ic(st.cloudOn ? 'cloud' : 'laptop') + '<span>' + (st.cloudOn
        ? esc(ifactCloudLabel(info, st.cloudProvider)) + ' reads your chats in the cloud.'
        : 'The local model reads your chats. They are not sent to a cloud provider.') + '</span></div>'
      + (cloud.length
        ? '<label class="ifact-check"><input type="checkbox" data-ifact-field="cloud"' + (st.cloudOn ? ' checked' : '') + '><span>' + esc(IFACT_CLOUD_WARNING) + '</span></label>' + pickRow
        : '')
      + err;
    foot = close() + '<button class="btn btn-p sm" type="button" data-ifact="start"' + (st.busy ? ' disabled' : '') + '>' + (st.busy ? 'Starting…' : 'Read my chats') + '</button>';
  } else if (st.stage === 'running') {
    body = '<p class="ifact-progress" role="status">' + esc(ifactProgressLine(st.job)) + '</p>'
      + '<div class="ifact-bar"><i style="width:' + ifactProgressPct(st.job) + '%"></i></div>'
      + '<p class="tk-help">' + esc(ifactModelLine(st.job, info)) + ' A large export takes a while; you can stop and keep what was found so far.</p>' + err;
    foot = '<span class="grow"></span><button class="btn sm" type="button" data-ifact="stop"' + (st.stopping ? ' disabled' : '') + '>' + (st.stopping ? 'Stopping…' : 'Stop') + '</button>';
  } else if (st.stage === 'review' || st.stage === 'saving') {
    const list = (st.job && st.job.candidates) || [];
    const picked = ifactApproved(list, st.ticks).length;
    const lead = st.job && st.job.state === 'stopped' ? 'Stopped early. These are the facts from the parts read so far.' : '';
    const failed = st.job && st.job.failedChunks > 0 ? 'The model did not answer for ' + st.job.failedChunks + (st.job.failedChunks === 1 ? ' part' : ' parts') + ' of your chats.' : '';
    body = (lead || failed ? '<p class="tk-help">' + esc([lead, failed].filter(Boolean).join(' ')) + '</p>' : '')
      + (list.length
        ? '<div class="ifact-listhead"><span>' + list.length + (list.length === 1 ? ' fact' : ' facts') + ' found. Untick any you do not want saved.</span>'
          + '<button class="btn xs" type="button" data-ifact="all:' + (picked === list.length ? 'off' : 'on') + '">' + (picked === list.length ? 'Untick all' : 'Tick all') + '</button></div>'
          + '<div class="ifact-list" role="list">' + list.map((c) => '<label class="ifact-row" role="listitem">'
            + '<input type="checkbox" data-ifact-tick="' + esc(c.id) + '"' + (st.ticks[c.id] ? ' checked' : '') + (st.stage === 'saving' ? ' disabled' : '') + '>'
            + '<span class="ifact-main">'
              + (c.kind === 'profile' && c.key ? '<span class="ifact-key">' + esc(ifactKeyWords(c.key)) + '</span>' : '<span class="ifact-key">Note</span>')
              + '<span class="ifact-val">' + esc(c.value) + '</span>'
              + (c.quote ? '<span class="ifact-quote">“' + esc(c.quote) + '”</span>' : '')
            + '</span></label>').join('') + '</div>'
        : '<p class="ifact-empty">Nothing new about you was found in these chats.</p>')
      + err;
    foot = list.length
      ? '<button class="btn sm" type="button" data-ifact="close">Skip</button>'
        + '<button class="btn btn-p sm" type="button" data-ifact="save"' + (st.stage === 'saving' || !picked ? ' disabled' : '') + '>'
        + (st.stage === 'saving' ? 'Saving…' : 'Save ' + picked) + '</button>'
      : '<span class="grow"></span>' + close('Done');
  } else if (st.stage === 'done') {
    body = '<p class="ifact-result" role="status">' + h.ic('check') + '<span>' + esc(ifactResultLine(st.result)) + '</span></p>'
      + '<p class="tk-help">The agent uses these from now on. You can see and change them in Settings › Memory.</p>';
    foot = '<span class="grow"></span><button class="btn btn-p sm" type="button" data-ifact="close">Done</button>';
  } else {
    body = IFS.ifactErrorHTML(st.error ? st : Object.assign({}, st, {error: 'Something went wrong.'}), esc);
    foot = '<span class="grow"></span>' + close('Close')
      + (st.info && st.info.supported && !st.info.remote ? '<button class="btn btn-p sm" type="button" data-ifact="retry">Try again</button>' : '');
  }
  // ATO-2740: closing now would drop the run or its found facts, so the sheet asks first.
  const ask = st.asking ? IFS.ifactCloseAsk(st, ifactApproved((st.job && st.job.candidates) || [], st.ticks).length) : null;
  if (ask) ({body, foot} = IFS.ifactCloseAskHTML(ask, esc));
  const title = ask ? ask.title : IFS.ifactStepTitle(st);
  return '<div class="sheetwrap ifact-wrap" data-ifact="backdrop"><div class="sheet ifact-sheet" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">'
    + '<div class="sheethead"><span class="ttl">' + esc(title) + '</span>'
      + '<button class="iconbtn" type="button" data-ifact="close" aria-label="Close" title="Close">' + h.ic('x') + '</button></div>'
    + '<div class="ifact-body">' + body + '</div>'
    + '<div class="sheetfoot">' + foot + '</div>'
  + '</div></div>';
}

function ifactHelpers() {
  return {
    esc: typeof esc === 'function' ? esc : (s) => String(s).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]),
    ic: typeof ic === 'function' ? ic : () => '',
    platform: (typeof BR !== 'undefined' && BR && BR.platform) || 'darwin',
  };
}

if (typeof module !== 'undefined') {
  module.exports = {IFACT_CLOUD_WARNING, IFACT_CHATGPT_HINT, IFACT_SOURCE_NAMES, ifactEntryHTML, ifactBodyHTML, ifactHelpers};
}
