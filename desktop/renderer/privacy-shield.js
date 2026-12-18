/* ATO-1082: Settings › Privacy › Privacy Shield. The switch and the "masked N"
   counter belong to the agent (GET/POST /api/privacy-shield, ATO-1081): this
   file only shows what the agent reports. An agent without the route gets a
   disabled switch and "Update the agent to use Privacy Shield."; the counter
   is the agent's own number, never a stand-in zero.
   Loaded before renderer.js; declares only. renderer.js keeps four hook
   lines (create, entry to Privacy, the row, the act). Shared by the renderer
   and the Node checks (test/privacy-shield.test.mjs). No DOM, no IPC. */

const SHIELD_OLD_AGENT = 'Update the agent to use Privacy Shield.';
const SHIELD_NO_COUNTER = "Couldn't read the masked counter from the agent.";
/* ATO-2744: the sentences a failure shows; what the agent or the bridge said goes under Details. */
const SHIELD_READ_FAILED = "Couldn't read Privacy Shield from the agent.";
const SHIELD_SWITCH_FAILED = "Couldn't switch Privacy Shield. Try again.";

/* ATO-3033: the agent's `coverage` (ATO-3029) says whether the active chat
   provider goes through the shield; a vendor CLI does not. The provider id
   when it is not covered, else null (no field: an older agent, no warning). */
function shieldUncovered(coverage) {
  if (!coverage || typeof coverage !== 'object' || coverage.shielded !== false) return null;
  return typeof coverage.provider === 'string' && coverage.provider.length > 0 ? coverage.provider : 'this provider';
}

function shieldUncoveredLine(provider) {
  return 'Privacy Shield does not cover ' + provider + '. Messages to it go as written.';
}

function shieldCount(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
}

/** "Masked 3 values before they went to a cloud model, since the agent started.", or null. */
function shieldCounterLine(masked) {
  if (masked === null || masked === undefined) return null;
  return 'Masked ' + masked + (masked === 1 ? ' value' : ' values') + ' before they went to a cloud model, since the agent started.';
}

/* privacy-names.js's checker: a global in the renderer (loaded first), required in Node. */
function shieldNamesReader() {
  if (typeof readNamesStatus === 'function') return readNamesStatus;
  if (typeof module !== 'undefined' && typeof require === 'function') return require('./privacy-names.js').readNamesStatus;
  return null;
}

/* `api.read()`       → {supported:false} | {supported:true, ok:true, data:{enabled, masked, localNames}} | {supported:true, ok:false, error}
   `api.set(enabled)` → the same, after the agent switched.
   `st.error` is null or {text, detail} (human-error.js draws it).
   `api.setNames(on)` → the same, after the agent switched the names pass (ATO-2527).
   `localNames` is the agent's names status, or null for an agent without it;
   `state.names` is undefined until the first read, then that value
   (privacy-names.js words and draws it).
   `hooks` (renderer only): {render, toast, shown, gen} — repaint, a toast,
   whether Privacy is on screen, and the agent generation (a new agent resets). */
function createPrivacyShield(api, hooks) {
  const h = hooks || {};
  const st = {supported: null, loading: false, busy: false, error: null, enabled: null, masked: null, serial: 0,
    names: undefined, namesBusy: false, namesError: null, uncovered: null};
  let gen = null;
  let timer = null;
  const take = (res) => {
    if (!res || res.supported === false) { st.supported = false; st.enabled = null; st.masked = null; st.error = null; st.names = undefined; st.uncovered = null; return false; }
    st.supported = true;
    if (!res.ok || !res.data || typeof res.data.enabled !== 'boolean') { st.error = {text: SHIELD_READ_FAILED, detail: String((res && res.error) || '')}; return false; }
    st.error = null;
    st.enabled = res.data.enabled;
    st.masked = shieldCount(res.data.masked);
    st.uncovered = shieldUncovered(res.data.coverage);
    const readNames = shieldNamesReader();
    st.names = readNames ? readNames(res.data.localNames) : null;
    return true;
  };
  const key = () => JSON.stringify([st.supported, st.enabled, st.masked, st.error, st.busy, st.names, st.namesBusy, st.namesError, st.uncovered]);
  const self = {
    state: st,
    /* Read again. A late answer for an older read, or one that lands during a switch, is dropped. */
    async load() {
      const mine = ++st.serial;
      st.loading = true;
      const res = await Promise.resolve().then(() => api.read()).catch((error) => ({supported: true, ok: false, error: String(error)}));
      if (mine !== st.serial) return st;
      st.loading = false;
      take(res);
      return st;
    },
    /* Another agent is on the wire: it may have the route the last one lacked. */
    reset() {
      st.supported = null; st.serial++; st.loading = false; st.busy = false; st.error = null; st.enabled = null; st.masked = null;
      st.names = undefined; st.namesBusy = false; st.namesError = null; st.uncovered = null;
    },
    /* Flip the switch through the agent. Only when the agent said it has one and what it is now. */
    async toggle() {
      if (st.busy || st.supported !== true || typeof st.enabled !== 'boolean') return {ok: false};
      const next = !st.enabled;
      st.busy = true;
      st.serial++; // a read in flight answers for the old state
      const res = await Promise.resolve().then(() => api.set(next)).catch((error) => ({supported: true, ok: false, error: String(error)}));
      st.busy = false;
      st.loading = false;
      if (take(res)) return {ok: true, enabled: st.enabled};
      if (st.supported === false) return {ok: false, unsupported: true};
      st.error = {text: SHIELD_SWITCH_FAILED, detail: String((res && res.error) || '')};
      return {ok: false};
    },
    /* ATO-2527: flip the names pass. Only when the agent reported it and no switch is in flight. */
    async toggleNames() {
      if (st.busy || st.namesBusy || !st.names || !api.setNames) return {ok: false};
      const next = !st.names.enabled;
      st.namesBusy = true;
      st.namesError = null;
      st.serial++;
      const res = await Promise.resolve().then(() => api.setNames(next)).catch((error) => ({supported: true, ok: false, error: String(error)}));
      st.namesBusy = false;
      st.loading = false;
      if (take(res) && st.names) return {ok: true, enabled: st.names.enabled};
      if (st.supported === false) return {ok: false, unsupported: true};
      st.error = null;
      st.namesError = 'Couldn’t switch hiding names: ' + ((res && res.error) || 'unknown error');
      return {ok: false};
    },
    /* Renderer: read on entry to Privacy, then every 5 s while it is open; repaint only on a change. */
    async refresh() {
      const now = h.gen ? h.gen() : null;
      if (gen !== now) { gen = now; self.reset(); }
      const before = key();
      await self.load();
      const shown = h.shown ? h.shown() : false;
      if (shown && key() !== before && h.render) h.render();
      if (!timer && shown && st.supported !== false) {
        timer = setTimeout(() => { timer = null; if (h.shown && h.shown()) self.refresh(); }, 5000);
      }
    },
    /* Renderer: `data-act="shield:<v>"`. */
    async act(v) {
      if (v === 'reload') { st.namesError = null; self.refresh(); return; }
      if (v === 'names') {
        const pendingNames = self.toggleNames();
        if (h.render) h.render();
        const res = await pendingNames;
        if (h.render) h.render();
        if (res && res.ok && h.toast) {
          // F2021.1: the words follow the shield and the names state, as the row hint does.
          const toastOf = typeof namesToast === 'function' ? namesToast : require('./privacy-names.js').namesToast;
          h.toast(...toastOf(st.names, st.enabled === true));
        }
        return;
      }
      if (v !== 'toggle') return;
      const pending = self.toggle();
      if (h.render) h.render();
      const res = await pending;
      if (h.render) h.render();
      if (res && res.ok && h.toast) {
        const onText = st.uncovered ? shieldUncoveredLine(st.uncovered) : 'Personal data and keys are masked before a cloud model sees them';
        h.toast(res.enabled ? 'Privacy Shield on' : 'Privacy Shield off',
          res.enabled ? onText : 'Cloud models get your messages as written');
      }
    },
  };
  return self;
}

/** The Privacy Shield row in Privacy, under Offline mode. deps: {esc}. */
function privacyShieldHTML(st, deps) {
  const {esc} = deps;
  const known = st.supported === true && typeof st.enabled === 'boolean';
  const on = known && st.enabled;
  const old = st.supported === false;
  let help = '';
  if (old) help = '<div class="tk-help set-shield-old">' + esc(SHIELD_OLD_AGENT) + '</div>';
  else if (known) help = '<div class="tk-help set-shield-count">' + esc(shieldCounterLine(st.masked) || SHIELD_NO_COUNTER) + '</div>';
  if (on && st.uncovered) help = '<div class="tk-help tk-help--warn set-shield-uncovered">' + esc(shieldUncoveredLine(st.uncovered)) + '</div>' + help;
  if (st.error && !old) {
    const said = typeof herrBodyHTML === 'function' ? herrBodyHTML(st.error) : esc(st.error.text || st.error);
    help += '<div class="tk-help tk-help--warn set-shield-err">' + said
      + ' <button class="set-link" data-act="shield:reload">Try again</button></div>';
  }
  const pending = !old && !known && !st.error;
  return '<div class="tk-setrow set-shield">'
    + '<div class="body"><div class="t">Privacy Shield</div>'
      + '<div class="d">When on, emails, phone numbers, card numbers, IBANs and keys are replaced with placeholders before a request goes to a cloud model, and put back in the answer on this computer. Local models see the real text.</div>'
      + help
    + '</div>'
    + (pending || st.busy ? '<span class="set-state" aria-hidden="true"><span class="tk-spin"></span></span>' : '')
    + '<button class="tk-switch' + (on ? ' on' : '') + '" role="switch" aria-checked="' + on + '" aria-label="Privacy Shield" data-act="shield:toggle"'
      + (!known || st.busy ? ' disabled' : '')
      + ' title="' + esc(old ? SHIELD_OLD_AGENT : 'Turn Privacy Shield ' + (on ? 'off' : 'on')) + '"></button>'
    + '</div>';
}

if (typeof module !== 'undefined') module.exports = {SHIELD_OLD_AGENT, SHIELD_NO_COUNTER, SHIELD_READ_FAILED, SHIELD_SWITCH_FAILED, shieldCounterLine, shieldUncovered, shieldUncoveredLine, createPrivacyShield, privacyShieldHTML};
