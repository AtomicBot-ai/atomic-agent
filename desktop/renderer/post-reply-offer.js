/* ---------------- ATO-4569 / ATO-4570: the post-reply offers ----------------
   One quiet line under a good answer: "Repeat this at [09:00]" with the
   days to pick (a scheduled task in local time) after a request whose tools all ran fine, or "Get results like this
   in Telegram?" while no channel is paired. Loaded before renderer.js;
   declares only. Shared by the renderer and the Node checks
   (test/post-reply-offer.test.mjs).

   WHETHER an offer may show is the agent's call (src/runtime/offers,
   `POST /api/offers/post-reply`), the same rules and the same file in
   ~/.atomic-agent the terminal uses: per offer at most once a week, 3 times
   in total, never after "No thanks", one per chat, never two after one
   reply. This half asks after a finished turn, draws the line under the
   reply and acts on the buttons. An agent without the route shows nothing. */

const PRO_CADENCES = [['daily', 'Every day'], ['weekdays', 'Weekdays'], ['weekly', 'Mondays']];
const PRO_DEFAULT_HOUR = 9;
const proHourOk = (h) => Number.isInteger(h) && h >= 0 && h <= 23;
const proHourText = (h) => String(proHourOk(h) ? h : PRO_DEFAULT_HOUR).padStart(2, '0') + ':00';

/* `api.next(sessionId)`   → {supported:false} | {ok:true, offer, busy?} | {ok:false, error}
   `api.answer(body)`      → {supported:false} | {ok:true, task?} | {ok:false, error, stale?}
   `track(event, props)`   → analytics, fixed words only. */
function createPostReplyOffer(api, track) {
  const st = {offer: null, itemId: null, sessionId: null, busy: false, supported: null, serial: 0, hour: PRO_DEFAULT_HOUR};
  const send = (event, props) => { try { track(event, props); } catch (e) { /* analytics never breaks the chat */ } };
  function clear() { st.offer = null; st.itemId = null; st.sessionId = null; st.busy = false; st.hour = PRO_DEFAULT_HOUR; st.serial++; }
  return {
    state: st,
    clear,
    /* The hour picked in the line's select, 0 to 23, local time. */
    setHour(h) { if (proHourOk(h)) st.hour = h; },
    /* A turn of the chat on screen ended. Any standing offer goes; a turn
       the model finished itself (not a pause at a ceiling, `finish:'length'`)
       with nothing queued behind it asks for the next one. */
    async turnDone(input) {
      clear();
      const i = input || {};
      if (i.kind !== 'done' || !i.sessionId || !i.itemId || i.queued || i.placeholder || i.finish === 'length' || st.supported === false) return null;
      const mine = st.serial;
      const ask = () => Promise.resolve().then(() => api.next(i.sessionId)).catch(() => null);
      let res = await ask();
      // The end frame can beat the agent letting go of the chat: it then
      // says busy and counts nothing, so ask once more a moment later.
      if (res && res.ok && res.busy && mine === st.serial) {
        await new Promise((r) => setTimeout(r, i.retryMs ?? 600));
        if (mine === st.serial) res = await ask();
      }
      if (mine !== st.serial || !res) return null;
      if (res.supported === false) { st.supported = false; return null; }
      if (!res.ok || !res.offer) return null;
      st.offer = res.offer; st.itemId = i.itemId; st.sessionId = i.sessionId;
      st.hour = proHourOk(res.offer.hour) ? res.offer.hour : PRO_DEFAULT_HOUR;
      send('post_reply_offer_shown', {offer: res.offer.kind});
      return st.offer;
    },
    /* Drawn under reply `itemId` of chat `sessionId`, and only while no turn runs. */
    visibleFor(itemId, sessionId, busy) {
      return !!st.offer && !busy && st.itemId === itemId && st.sessionId === sessionId;
    },
    /* `later` (✕) and accepting Telegram need no answer from the agent:
       nothing is remembered for "not now", and Telegram's own setup takes
       over. `no_thanks` and a schedule are recorded by the agent. */
    async answer(answer, cadence) {
      const offer = st.offer;
      if (!offer || st.busy) return {ok: false};
      if (answer === 'later' || (answer === 'accept' && offer.kind === 'connect_channel')) {
        clear();
        if (answer === 'later') send('post_reply_offer_dismissed', {offer: offer.kind, reason: 'later'});
        else send('post_reply_offer_accepted', {offer: offer.kind});
        return {ok: true, offer};
      }
      st.busy = true;
      const repeat = answer === 'accept' && offer.kind === 'repeat_task';
      const body = {offer: offer.kind, answer, sessionId: st.sessionId, ...(cadence ? {cadence} : {}), ...(repeat ? {hour: st.hour} : {})};
      const res = await Promise.resolve().then(() => api.answer(body)).catch((e) => ({ok: false, error: String(e)}));
      st.busy = false;
      if (res && res.stale) {
        // The agent no longer knows this offer (it restarted since): put
        // the line away quietly; there is nothing the person can fix.
        clear();
        return {...res, offer};
      }
      if (answer === 'no_thanks') {
        // Put away whatever the agent said: asking twice to stop is worse.
        clear();
        send('post_reply_offer_dismissed', {offer: offer.kind, reason: 'no_thanks'});
        return {...(res || {ok: false}), offer};
      }
      if (res && res.ok) {
        clear();
        send('post_reply_offer_accepted', {offer: offer.kind, ...(cadence ? {cadence} : {})});
      }
      return {...(res || {ok: false}), offer};
    },
  };
}

/* The line's markup. `offer` as the agent sent it; `busy` while an answer is
   on its way; `hour` the one picked in the select. The suggested cadence
   comes first and is the main button. */
function proLineHTML(offer, busy, esc, hour) {
  if (!offer) return '';
  const off = busy ? ' disabled' : '';
  const no = '<button class="pro-no" data-act="pro:no"' + off + '>No thanks</button>'
    + '<button class="iconbtn pro-x" data-act="pro:later" title="Not now" aria-label="Not now"' + off + '>✕</button>';
  if (offer.kind === 'connect_channel') {
    return '<div class="pro-line" role="note" title="' + esc(offer.detail || '') + '">'
      + '<span class="pro-q">' + esc(offer.question) + '</span>'
      + '<button class="btn sm btn-p" data-act="pro:accept"' + off + '>Set up Telegram</button>' + no + '</div>';
  }
  const first = offer.cadence || 'daily';
  const order = PRO_CADENCES.filter(([id]) => id === first).concat(PRO_CADENCES.filter(([id]) => id !== first));
  const at = proHourOk(hour) ? hour : PRO_DEFAULT_HOUR;
  const hours = Array.from({length: 24}, (_, h) => '<option value="' + h + '"' + (h === at ? ' selected' : '') + '>' + proHourText(h) + '</option>').join('');
  return '<div class="pro-line" role="note" title="' + esc(offer.detail || '') + '">'
    + '<span class="pro-q">Repeat this at</span>'
    + '<select class="tk-inp pro-hour" data-pro-hour aria-label="Hour, local time"' + off + '>' + hours + '</select>'
    + order.map(([id, label], i) => '<button class="btn sm ' + (i === 0 ? 'btn-p' : 'btn-s') + '" data-act="pro:accept:' + id + '"' + off + '>'
      + esc(label) + '</button>').join('')
    + no + '</div>';
}

/* ---- the window's glue: globals of renderer.js (BR, S, render, act,
   telegramAct, toast, esc) and analytics.js (ANX), read when called ---- */
const PRO = createPostReplyOffer({
  next: (sid) => (typeof BR !== 'undefined' && BR && BR.postReplyOffer ? BR.postReplyOffer(sid) : {supported: false}),
  answer: (body) => (typeof BR !== 'undefined' && BR && BR.postReplyOfferAnswer ? BR.postReplyOfferAnswer(body) : {supported: false}),
}, (event, props) => { if (typeof ANX !== 'undefined') ANX.track(event, props); });

/* renderer.js calls this from a turn's end frame, for the chat on screen. */
function proTurnDone(kind, item, queued) {
  PRO.turnDone({kind, sessionId: S.agentSession, itemId: item && item.id, finish: item && item.finish, placeholder: !!(item && item.placeholder), queued})
    .then((offer) => { if (offer) render(); });
}

/* Under reply `m` of the chat on screen, like the plan bar. */
function proOfferHTML(m) {
  return PRO.visibleFor(m.id, S.agentSession, S.busy) ? proLineHTML(PRO.state.offer, PRO.state.busy, esc, PRO.state.hour) : '';
}

/* The hour select: kept in PRO so a repaint before the click keeps it. */
if (typeof document !== 'undefined') {
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t && t.hasAttribute && t.hasAttribute('data-pro-hour')) PRO.setHour(Number(t.value));
  });
}

/* `pro:accept[:cadence]`, `pro:no`, `pro:later`. */
async function proAct(v) {
  const [verb, cadence] = String(v || '').split(':');
  const hour = PRO.state.hour;
  const answer = verb === 'accept' ? 'accept' : verb === 'no' ? 'no_thanks' : 'later';
  const pending = PRO.answer(answer, answer === 'accept' ? cadence : undefined);
  render();
  const res = await pending;
  if (answer === 'accept' && res.offer && res.offer.kind === 'connect_channel') {
    // The same one step as `/telegram pair`: Settings › Telegram, then pairing (or what to do first).
    act('settings:telegram'); telegramAct('pair');
    return;
  }
  if (res.stale) { render(); return; }
  if (answer === 'accept' && res.ok) {
    const label = (PRO_CADENCES.find(([id]) => id === cadence) || PRO_CADENCES[0])[1];
    toast('Scheduled', label + ' at ' + proHourText(hour) + ', local time. It runs as a scheduled task.', 'info', {label: 'Open', act: 'settings:tasks'});
  } else if (answer === 'accept' && res.supported !== false) {
    toast('Could not schedule it', String(res.error || 'the agent did not answer'), 'bad');
  }
  render();
}

if (typeof module !== 'undefined') module.exports = {createPostReplyOffer, proLineHTML, PRO_CADENCES, proHourText};
