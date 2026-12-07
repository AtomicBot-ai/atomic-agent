/* ---------------- ATO-4569 / ATO-4570: the post-reply offers ----------------
   One quiet line under a good answer: "Repeat this at 9:00?" (a scheduled
   task) after a request whose tools all ran fine, or "Get results like this
   in Telegram?" while no channel is paired. Loaded before renderer.js;
   declares only. Shared by the renderer and the Node checks
   (test/post-reply-offer.test.mjs).

   WHETHER an offer may show is the agent's call (src/runtime/offers,
   `POST /api/offers/post-reply`), the same rules and the same file in
   ~/.atomic-agent the terminal uses: per offer at most once a week, 3 times
   in total, never after "No thanks", one per chat, never two after one
   reply. This half asks after a finished turn, draws the line under the
   reply and acts on the buttons. An agent without the route shows nothing. */

const PRO_CADENCES = [['daily', 'Every morning'], ['weekdays', 'Weekdays'], ['weekly', 'Mondays']];

/* `api.next(sessionId)`   → {supported:false} | {ok:true, offer} | {ok:false, error}
   `api.answer(body)`      → {supported:false} | {ok:true, task?} | {ok:false, error}
   `track(event, props)`   → analytics, fixed words only. */
function createPostReplyOffer(api, track) {
  const st = {offer: null, itemId: null, sessionId: null, busy: false, supported: null, serial: 0};
  const send = (event, props) => { try { track(event, props); } catch (e) { /* analytics never breaks the chat */ } };
  function clear() { st.offer = null; st.itemId = null; st.sessionId = null; st.busy = false; st.serial++; }
  return {
    state: st,
    clear,
    /* A turn of the chat on screen ended. Any standing offer goes; a turn
       the model finished itself (not a pause at a ceiling, `finish:'length'`)
       with nothing queued behind it asks for the next one. */
    async turnDone(input) {
      clear();
      const i = input || {};
      if (i.kind !== 'done' || !i.sessionId || !i.itemId || i.queued || i.placeholder || i.finish === 'length' || st.supported === false) return null;
      const mine = st.serial;
      const res = await Promise.resolve().then(() => api.next(i.sessionId)).catch(() => null);
      if (mine !== st.serial || !res) return null;
      if (res.supported === false) { st.supported = false; return null; }
      if (!res.ok || !res.offer) return null;
      st.offer = res.offer; st.itemId = i.itemId; st.sessionId = i.sessionId;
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
      const body = {offer: offer.kind, answer, sessionId: st.sessionId, ...(cadence ? {cadence} : {})};
      const res = await Promise.resolve().then(() => api.answer(body)).catch((e) => ({ok: false, error: String(e)}));
      st.busy = false;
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
   on its way. The suggested cadence comes first and is the main button. */
function proLineHTML(offer, busy, esc) {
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
  return '<div class="pro-line" role="note" title="' + esc(offer.detail || '') + '">'
    + '<span class="pro-q">Repeat this at 9:00?</span>'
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
  return PRO.visibleFor(m.id, S.agentSession, S.busy) ? proLineHTML(PRO.state.offer, PRO.state.busy, esc) : '';
}

/* `pro:accept[:cadence]`, `pro:no`, `pro:later`. */
async function proAct(v) {
  const [verb, cadence] = String(v || '').split(':');
  const answer = verb === 'accept' ? 'accept' : verb === 'no' ? 'no_thanks' : 'later';
  const pending = PRO.answer(answer, answer === 'accept' ? cadence : undefined);
  render();
  const res = await pending;
  if (answer === 'accept' && res.offer && res.offer.kind === 'connect_channel') {
    // The same one step as `/telegram pair`: Settings › Telegram, then pairing (or what to do first).
    act('settings:telegram'); telegramAct('pair');
    return;
  }
  if (answer === 'accept' && res.ok) {
    const label = (PRO_CADENCES.find(([id]) => id === cadence) || PRO_CADENCES[0])[1];
    toast('Scheduled', label + ' at 9:00. It runs as a scheduled task.', 'info', {label: 'Open', act: 'settings:tasks'});
  } else if (answer === 'accept' && res.supported !== false) {
    toast('Could not schedule it', String(res.error || 'the agent did not answer'), 'bad');
  }
  render();
}

if (typeof module !== 'undefined') module.exports = {createPostReplyOffer, proLineHTML, PRO_CADENCES};
