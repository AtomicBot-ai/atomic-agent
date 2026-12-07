/* ---------------- ATO-2818: send tasks too big for this machine to the cloud ----------------
   Loaded before renderer.js; declares only. Shared by the renderer and the
   Node checks (test/fusion-auto-place.test.mjs).

   The agent's "local or cloud" rule for Fusion (src/tools/fusion/auto-place.ts):
   with `llm.runMode.fusion.autoPlace` on, a task the local model would not
   finish within its time limit at the measured speed goes to
   `llm.runMode.fusion.autoPlaceProvider`, only within the turn's spending
   cap (`turnBudgetUsd`). The cloud model is never guessed (ATO-2813): with
   none chosen the person is asked, or the task stays local.

   Settings › Models › Fusion draws a switch and, while it is on, the
   provider list. Both go to main's `cli:fusionAutoPlace`
   (main/fusion-auto-place-ipc.ts): one compare-and-swap write of the whole
   file; off removes the key. The terminal's `/runmode autoplace on|off`
   writes the same keys. */

const FZA = {
  /** A write is in flight. */
  busy: false,
  /** The last write's sentence (drawn with the restart line), or null. */
  msg: null,
  /** The last write's error, or null. */
  err: null,
};

const FZA_LABEL = 'Send tasks too big for this machine to the cloud';

function fzaEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
}

/**
 * What the config holds, as the row draws it. `providers` are the entries a
 * task may go to: every configured one that is not a local llama.cpp server
 * (the point is to leave this machine). A chosen id the list does not hold
 * still shows, so the list never claims another value.
 */
function fzaView(cfg) {
  const llm = (cfg && cfg.llm) || {};
  const fz = (llm.runMode && llm.runMode.fusion) || {};
  const all = Array.isArray(llm.providers) ? llm.providers.filter((p) => p && typeof p.id === 'string') : [];
  const providerId = typeof fz.autoPlaceProvider === 'string' && fz.autoPlaceProvider ? fz.autoPlaceProvider : null;
  return {
    on: fz.autoPlace === true,
    providerId,
    providers: all.filter((p) => p.kind !== 'llama-server').map((p) => p.id),
    missing: providerId !== null && !all.some((p) => p.id === providerId),
    capSet: typeof fz.turnBudgetUsd === 'number' && fz.turnBudgetUsd > 0,
  };
}

/** The grey line under the switch. */
function fzaHelpLine(view) {
  return view.capSet
    ? 'Only within the turn spending cap. Off by default.'
    : 'Set a spending cap first, otherwise tasks stay local.';
}

/** The sentence a write leaves, before the restart line. `word` names a provider id. */
function fzaSavedLine(after, word) {
  const name = typeof word === 'function' ? word : (id) => id;
  if (!after.on) return FZA_LABEL + ': Off.';
  return FZA_LABEL + ': On, ' + (after.providerId ? 'to ' + name(after.providerId) + '.' : 'no cloud model chosen, so you are asked.');
}

/** The row, as HTML. `busy` disables the switch and the list. */
function fzaRowHTML(view, busy, word) {
  const name = typeof word === 'function' ? word : (id) => id;
  const off = busy ? ' disabled' : '';
  const options = [{value: '', label: 'None: ask me', selected: view.providerId === null}]
    .concat(view.providers.map((id) => ({value: id, label: name(id), selected: id === view.providerId})));
  if (view.missing) options.push({value: view.providerId, label: name(view.providerId) + ' (not set up)', selected: true});
  const list = view.on
    ? '<span class="fzrole-ctl"><select class="tk-inp fzrole-sel" data-fzauto-provider aria-label="Cloud model for tasks too big for this machine"' + off + '>'
      + options.map((o) => '<option value="' + fzaEsc(o.value) + '"' + (o.selected ? ' selected' : '') + '>' + fzaEsc(o.label) + '</option>').join('')
      + '</select></span>'
    : '';
  return '<div class="fzrole" role="group" aria-label="Tasks too big for this machine"><div class="fzrole-row fza-row">'
    + '<span class="fzrole-body"><span class="fzrole-t">' + fzaEsc(FZA_LABEL) + (busy ? ' <span class="tk-spin"></span>' : '') + '</span>'
    + '<span class="tk-help">' + fzaEsc(fzaHelpLine(view)) + '</span></span>'
    + list
    + '<button class="tk-switch' + (view.on ? ' on' : '') + '" role="switch" aria-checked="' + view.on + '" aria-label="' + fzaEsc(FZA_LABEL) + '" data-fzauto-toggle' + off + '></button>'
    + '</div></div>';
}

/* ---------------- the browser half ---------------- */

function fzaWord(id) { return typeof providerWord === 'function' ? providerWord(id) : id; }

/** Settings › Models › Fusion, under the worker reasoning row. */
function fzaSettingsHTML() {
  const cfg = typeof LIVE_CONFIG !== 'undefined' ? LIVE_CONFIG : null;
  return fzaRowHTML(fzaView(cfg), FZA.busy, fzaWord)
    + (FZA.err ? '<div class="tk-notice tk-notice--red">' + (typeof ic === 'function' ? ic('alert') : '') + '<span class="grow">' + fzaEsc(FZA.err) + '</span></div>'
      : FZA.msg && typeof restartLine === 'function' ? restartLine(FZA.msg) : '');
}

function fzaRepaint() {
  if (typeof S !== 'undefined' && S.settings && typeof settingsPaneId === 'function' && settingsPaneId(S.settingsPane) === 'llm'
    && typeof llmRepaint === 'function') llmRepaint();
  else if (typeof render === 'function') render();
}

/** Write one change: `{on}` from the switch, `{providerId}` from the list. */
async function fzaSave(choice) {
  if (FZA.busy) return {ok: false};
  if (typeof BR === 'undefined' || !BR || typeof BR.fusionAutoPlace !== 'function') {
    FZA.err = 'This build cannot change where big Fusion tasks go.';
    fzaRepaint();
    return {ok: false};
  }
  FZA.busy = true; FZA.msg = null; FZA.err = null;
  fzaRepaint();
  const res = await Promise.resolve().then(() => BR.fusionAutoPlace(choice))
    .catch((err) => ({ok: false, error: String((err && err.message) || err)}));
  if (!res || res.ok !== true) {
    FZA.err = 'Not saved: ' + ((res && (res.refusal || res.error)) || 'unknown error');
  } else {
    // The switch stays disabled until the window holds the new file, so it never flashes the old value.
    if (res.changed && typeof refreshLiveConfig === 'function') await Promise.resolve(refreshLiveConfig()).catch(() => null);
    FZA.msg = res.changed ? fzaSavedLine(res.after, fzaWord) : null;
  }
  FZA.busy = false;
  fzaRepaint();
  return res;
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('[data-fzauto-toggle]') : null;
    if (!el || el.disabled) return;
    e.preventDefault();
    void fzaSave({on: el.getAttribute('aria-checked') !== 'true'});
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!t || !t.hasAttribute || !t.hasAttribute('data-fzauto-provider')) return;
    void fzaSave({providerId: t.value || null});
  });
}

if (typeof module !== 'undefined') {
  module.exports = {FZA, FZA_LABEL, fzaView, fzaHelpLine, fzaSavedLine, fzaRowHTML};
}
