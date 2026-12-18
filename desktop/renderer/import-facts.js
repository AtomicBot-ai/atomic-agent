/* ---------------- "Here is what I learned about you" (ATO-1629, ATO-1061) ----------------
   Loaded before renderer.js. Self-contained, as overnight.js is: it draws only
   into its own #import-facts layer (index.html), listens for its own
   `data-ifact` clicks, and reads renderer.js globals (BR, esc, ic, toast) only
   at run time, guarded, so the Node tests can load it.

   Two ways in:
   - After the chats of a Claude export are moved in (Settings › Import, source
     Claude), renderer.js calls ifactAfterImport(path, caps): the same export
     is read again for facts about the person.
   - "Move from ChatGPT" (onboarding's import step and Settings › Import):
     ChatGPT chats are not imported as chats yet, so this asks for the ChatGPT
     data export .zip and runs only this step.

   The step: which model reads (the local one by default; a cloud model only
   with this run's tick, whose words say the chats go to that provider),
   "Reading part N of M" with Stop, then the facts found, each with its short
   quote and a tick (all ticked), Save, and "Saved N, skipped M (already
   known)". Nothing is saved without a tick. Main talks to the agent
   (main/import-facts.ts → /api/import/facts/*); an agent on another computer
   is refused there, because the export is a file on this one.

   The job is polled every 500 ms, only while this step is on screen and the
   window is not hidden.

   ATO-3922: the pure helpers are in import-facts-logic.js and the sheet's HTML
   in import-facts-view.js, both loaded first (index.html); `var` takes their
   names here (globals in the window, require in Node) without redeclaring them. */

const IFACT_POLL_MS = 500;
/* ATO-2740: per-step titles, the close question, error words and the pick buttons live in
   import-facts-steps.js (loaded first, index.html); the Node tests require it. */
var IFS = typeof ifactStepTitle === 'function'
  ? {ifactStepTitle, ifactCloseNeedsAsk, ifactCloseAsk, ifactCloseAskHTML, ifactErrorView, ifactErrorHTML, ifactPickButtonsHTML}
  : require('./import-facts-steps.js');
var {ifactSupported, ifactEnded, ifactStageFor, ifactProgressLine, ifactProgressPct, ifactModelLine, ifactTicksFor, ifactToggle, ifactSetAll, ifactApproved, ifactResultLine, ifactShouldPoll, ifactKeyWords, ifactRetryState, ifactStartInput} = typeof ifactStageFor === 'function'
  ? {ifactSupported, ifactEnded, ifactStageFor, ifactProgressLine, ifactProgressPct, ifactModelLine, ifactTicksFor, ifactToggle, ifactSetAll, ifactApproved, ifactResultLine, ifactShouldPoll, ifactKeyWords, ifactRetryState, ifactStartInput}
  : require('./import-facts-logic.js');
var {ifactEntryHTML, ifactBodyHTML, ifactHelpers} = typeof ifactBodyHTML === 'function'
  ? {ifactEntryHTML, ifactBodyHTML, ifactHelpers}
  : require('./import-facts-view.js');

const IFACT = {
  open: false,
  stage: 'closed',   // pick · choose · running · review · saving · done · error
  source: 'claude', path: '', afterImport: false,
  info: null,        // {supported, remote, cloud:[{id,label}]} from main
  cloudOn: false, cloudProvider: '',
  job: null, ticks: {}, result: null, error: null, busy: false, stopping: false,
  errorDetail: null,  // {for, text}: the raw words behind `error`, shown under Details (ATO-2740)
  asking: false,      // the "Stop importing?" / "Close without saving?" question is up (ATO-2740)
  timer: null,
};

/* ---------- the window ---------- */

function ifactBridge() { return typeof BR !== 'undefined' && BR && BR.importFactsStart ? BR : null; }

function ifactPaint() {
  const host = typeof document !== 'undefined' && document.getElementById('import-facts');
  if (!host) return;
  const list = host.querySelector('.ifact-list');
  const top = list ? list.scrollTop : 0;
  const had = document.activeElement && host.contains(document.activeElement) ? document.activeElement.getAttribute('data-ifact') : null;
  host.innerHTML = IFACT.open ? ifactBodyHTML(IFACT, ifactHelpers()) : '';
  const again = host.querySelector('.ifact-list');
  if (again) again.scrollTop = top;
  // A poll repaints every 500 ms: the focused button stays focused; the question starts on its default.
  const back = IFACT.asking && !(had && had.startsWith('ask:')) ? host.querySelector('[data-ifact="ask:keep"]')
    : had ? host.querySelector('[data-ifact="' + had + '"]') : null;
  if (back) back.focus();
}
/** The plain words on screen, and the raw ones for Details (import-facts-steps.js ifactErrorView). */
function ifactSetError(message, kind, raw) {
  const v = IFS.ifactErrorView(message, kind, raw);
  IFACT.error = v.text;
  IFACT.errorDetail = v.detail ? {for: v.text, text: v.detail} : null;
}
const ifactThrown = (e) => ({ok: false, raw: true, error: e && e.message ? e.message : String(e)});

/** Opens the step. `path` is the export when it is already known (after a Claude import). */
async function ifactOpen(source, path, afterImport) {
  const br = ifactBridge();
  if (!br) { if (typeof toast === 'function') toast('This needs a newer app build', '', 'bad'); return; }
  if (IFACT.open && IFACT.job && !ifactEnded(IFACT.job)) return;   // one run at a time
  Object.assign(IFACT, {open: true, source: source === 'chatgpt' ? 'chatgpt' : 'claude', path: path || '', afterImport: !!afterImport,
    stage: path ? 'choose' : 'pick', info: null, cloudOn: false, cloudProvider: '', job: null, ticks: {}, result: null, error: null, busy: true, stopping: false,
    errorDetail: null, asking: false});
  ifactPaint();
  const info = await br.importFactsInfo().catch(ifactThrown);
  if (!IFACT.open) return;
  IFACT.busy = false;
  if (!info || !info.ok) { IFACT.stage = 'error'; ifactSetError(info && info.error, 'info', info && info.raw); ifactPaint(); return; }
  IFACT.info = info;
  if (info.remote) {
    IFACT.stage = 'error';
    IFACT.error = 'The agent runs on another computer, so it cannot read an export file from this one. Connect to the agent on this computer to bring in facts about you.';
  } else if (!info.supported) {
    IFACT.stage = 'error';
    IFACT.error = 'This agent cannot read facts from an export yet. Update Atomic Agent and try again.';
  } else {
    IFACT.cloudProvider = (info.cloud && info.cloud[0] && info.cloud[0].id) || '';
  }
  ifactPaint();
}
/** After a Claude import was applied: the same export, read for facts. */
function ifactAfterImport(path, caps) {
  if (!ifactSupported(caps) || !path) return;
  void ifactOpen('claude', path, true);
}

/** `force` is the question's Discard; without it, a close that would drop the run or its facts asks first (ATO-2740). */
async function ifactClose(force) {
  const br = ifactBridge();
  const job = IFACT.job;
  if (IFACT.stage === 'saving') return;
  if (!force && IFS.ifactCloseNeedsAsk(IFACT)) { IFACT.asking = true; ifactPaint(); return; }
  IFACT.open = false; IFACT.stage = 'closed'; IFACT.asking = false;
  ifactStopTimer();
  ifactPaint();
  if (br && job) {
    if (!ifactEnded(job)) await br.importFactsStop(job.id).catch(() => null);
    // The candidates are the person's own words: the agent drops them now, not at its TTL.
    await br.importFactsForget(job.id).catch(() => null);
  }
  IFACT.job = null; IFACT.ticks = {};
}

/** `kind`: 'file' or 'folder' on Windows and Linux, whose dialog takes one or the other; macOS sends none. */
async function ifactPick(kind) {
  const br = ifactBridge();
  if (!br) return;
  const res = await br.importFactsPick(IFACT.source, kind).catch(() => null);
  if (res && res.ok && res.path && IFACT.open) { IFACT.path = res.path; IFACT.error = null; ifactPaint(); }
}

async function ifactStart() {
  const br = ifactBridge();
  if (!br || IFACT.busy) return;
  IFACT.busy = true; IFACT.error = null; ifactPaint();
  const res = await br.importFactsStart(ifactStartInput(IFACT)).catch(ifactThrown);
  IFACT.busy = false;
  if (!IFACT.open) { if (res && res.ok && res.job) void br.importFactsForget(res.job.id).catch(() => null); return; }
  if (!res || !res.ok || !res.job) { ifactSetError(res && res.error, 'start', res && res.raw); ifactPaint(); return; }
  ifactTake(res.job);
}

/** A fresh view of the job: its screen, and the ticks once the facts are in. */
function ifactTake(job) {
  const was = IFACT.stage;
  IFACT.job = job;
  IFACT.stage = ifactStageFor(job);
  if (IFACT.stage === 'review' && was !== 'review') IFACT.ticks = ifactTicksFor(job.candidates);
  if (IFACT.stage === 'error') ifactSetError(job.error, 'job', true);
  if (IFACT.asking && !IFS.ifactCloseNeedsAsk(IFACT)) IFACT.asking = false;
  ifactPaint();
  ifactSchedule();
}

function ifactHidden() { return typeof document !== 'undefined' && document.visibilityState === 'hidden'; }
function ifactStopTimer() { if (IFACT.timer) { clearTimeout(IFACT.timer); IFACT.timer = null; } }
function ifactSchedule() {
  ifactStopTimer();
  if (!ifactShouldPoll(IFACT, ifactHidden())) return;
  IFACT.timer = setTimeout(ifactPoll, IFACT_POLL_MS);
}
async function ifactPoll() {
  IFACT.timer = null;
  const br = ifactBridge();
  if (!br || !ifactShouldPoll(IFACT, ifactHidden())) return;
  const id = IFACT.job.id;
  const res = await br.importFactsJob(id).catch(() => null);
  if (!IFACT.open || !IFACT.job || IFACT.job.id !== id) return;
  if (res && res.ok && res.job) { ifactTake(res.job); return; }
  if (res && res.remote) { IFACT.stage = 'error'; IFACT.asking = false; ifactSetError(res.error, 'poll'); ifactPaint(); return; }
  // A missed answer: try again on the next tick, with the reason under the bar.
  if (res && res.error) ifactSetError(res.error, 'poll'); else { IFACT.error = null; IFACT.errorDetail = null; }
  ifactPaint();
  ifactSchedule();
}

async function ifactStop() {
  const br = ifactBridge();
  if (!br || !IFACT.job || IFACT.stopping) return;
  IFACT.stopping = true; ifactPaint();
  const res = await br.importFactsStop(IFACT.job.id).catch(() => null);
  IFACT.stopping = false;
  if (!res || !res.ok) ifactSetError(res && res.error, 'stop');
  ifactPaint();
  ifactSchedule();
}

async function ifactSave() {
  const br = ifactBridge();
  if (!br || !IFACT.job || IFACT.stage !== 'review') return;
  const ids = ifactApproved(IFACT.job.candidates, IFACT.ticks);
  if (!ids.length) return;
  IFACT.stage = 'saving'; IFACT.error = null; ifactPaint();
  const res = await br.importFactsSave(IFACT.job.id, ids).catch(ifactThrown);
  if (!res || !res.ok) { IFACT.stage = 'review'; ifactSetError(res && res.error, 'save', res && res.raw); ifactPaint(); return; }
  IFACT.result = res.result; IFACT.stage = 'done';
  const id = IFACT.job.id;
  ifactPaint();
  void br.importFactsForget(id).catch(() => null);
  IFACT.job = null;
  if (typeof toast === 'function') toast('Saved what you picked', ifactResultLine(res.result));
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const el = t.closest('[data-ifact]');
    if (!el) return;
    const act = el.getAttribute('data-ifact');
    if (act === 'backdrop') { if (t === el && ['pick', 'choose', 'done', 'error'].includes(IFACT.stage)) { e.preventDefault(); void ifactClose(); } return; }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (act === 'open:chatgpt') void ifactOpen('chatgpt', '', false);
    else if (act === 'close') void ifactClose();
    else if (act === 'pick') void ifactPick();
    else if (act === 'pick:file' || act === 'pick:folder') void ifactPick(act.slice(5));
    else if (act === 'ask:keep') { IFACT.asking = false; ifactPaint(); }
    else if (act === 'ask:discard') void ifactClose(true);
    else if (act === 'ask:review') { IFACT.asking = false; void ifactStop(); }
    else if (act === 'ask:save') { IFACT.asking = false; void ifactSave(); }
    else if (act === 'next') { if (IFACT.path) { IFACT.stage = 'choose'; IFACT.error = null; ifactPaint(); } }
    else if (act === 'start') void ifactStart();
    else if (act === 'stop') void ifactStop();
    else if (act === 'save') void ifactSave();
    else if (act === 'retry') { Object.assign(IFACT, ifactRetryState(IFACT)); ifactPaint(); }
    else if (act === 'all:on' || act === 'all:off') {
      IFACT.ticks = ifactSetAll(IFACT.job && IFACT.job.candidates, act === 'all:on'); ifactPaint();
    }
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!t || !t.getAttribute || !IFACT.open) return;
    const tick = t.getAttribute('data-ifact-tick');
    if (tick) { IFACT.ticks = Object.assign({}, IFACT.ticks, {[tick]: t.checked}); ifactPaint(); return; }
    const field = t.getAttribute('data-ifact-field');
    if (field === 'cloud') { IFACT.cloudOn = t.checked; IFACT.error = null; ifactPaint(); }
    else if (field === 'provider') { IFACT.cloudProvider = t.value; }
  });
  // While the step is open, keys stay in it: the settings pane and the setup screen behind do not see them.
  window.addEventListener('keydown', (e) => {
    if (!IFACT.open) return;
    e.stopImmediatePropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      if (IFACT.asking) { IFACT.asking = false; ifactPaint(); }   // Escape answers the question with its default
      else if (['pick', 'choose', 'done', 'error'].includes(IFACT.stage)) void ifactClose();
    }
  }, true);
  document.addEventListener('visibilitychange', () => { if (IFACT.open) ifactSchedule(); });
}

if (typeof module !== 'undefined') {
  const {IFACT_CLOUD_WARNING: cloudWarning, IFACT_CHATGPT_HINT: chatgptHint} = require('./import-facts-view.js');
  module.exports = {IFACT_POLL_MS, IFACT_CLOUD_WARNING: cloudWarning, IFACT_CHATGPT_HINT: chatgptHint, ifactSupported, ifactEnded, ifactStageFor, ifactProgressLine,
    ifactProgressPct, ifactModelLine, ifactTicksFor, ifactToggle, ifactSetAll, ifactApproved, ifactResultLine, ifactShouldPoll,
    ifactKeyWords, ifactRetryState, ifactStartInput, ifactEntryHTML, ifactBodyHTML};
}
