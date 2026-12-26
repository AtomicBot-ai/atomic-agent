/* ---------------- ATO-4205: the mode chip belongs to the chat ----------------
   The composer's mode chip (Ask first · Plan · Auto · Bypass) used to set one
   stance for the whole agent, so Bypass picked in one chat ran every chat in
   Bypass. Now each POST carries the chat's id and the agent keeps the stance
   for that chat alone; switching chats reads that chat's own mode back, and a
   new chat starts at the default (Claude Code: a new session starts in the
   default mode).

   A fresh chat has no id until its first turn. A mode picked there is held
   here (`CCM.pending`) and rides on that turn (BR.chat's `codingMode`): main
   fixes the chat's id and sets the mode on it before the turn runs.

   Loaded before renderer.js; its MODE and S are passed in, never read here. */

const CCM = {pending: null, lastSid: ''};

/* ---------- pure ---------- */

/** The chat a stance belongs to: the selected chat, else the session the agent holds; '' for a fresh chat. */
function chatModeTarget(st) {
  if (!st) return '';
  return st.sessionId || st.agentSession || '';
}

/**
 * Whether a reconnect should put back the mode last chosen: only in the chat
 * it was chosen in. Re-asserting it in whatever chat is open now would carry
 * one chat's Bypass into another.
 */
function chatModeReassertHere(lastSid, sid) {
  return (lastSid || '') === (sid || '');
}

/**
 * The answer a fresh chat's pick gets without a round trip: the mode, at the
 * level the agent reported last. `mode` carries the route's own fields.
 */
function chatModeLocalAnswer(id, mode) {
  if (mode && mode.supported === false) return {ok: false, supported: false};
  return {ok: true, supported: true, mode: id,
    approvalLevel: mode ? mode.approvalLevel : null, baseLevel: mode ? mode.baseLevel : null};
}

/* ---------- with the bridge ---------- */

/** Set `id` as the mode of chat `sid`; a fresh chat ('') holds it for its first turn. */
function chatModePost(br, id, sid, mode) {
  CCM.lastSid = sid || '';
  if (sid) return br.codingMode(id, sid);
  CCM.pending = id;
  return Promise.resolve(chatModeLocalAnswer(id, mode));
}

/** Read chat `sid`'s mode; a fresh chat holding a pick answers with it. */
function chatModeRead(br, sid, mode) {
  if (!sid && CCM.pending) return Promise.resolve(chatModeLocalAnswer(CCM.pending, mode));
  return br.codingMode(undefined, sid || undefined);
}

/** The mode a fresh chat picked, handed to its first turn once. */
function chatModeForNewTurn() {
  const id = CCM.pending;
  CCM.pending = null;
  return id;
}

/** Leaving a fresh chat (another chat opened, or a new one started) drops what it held. */
function chatModeReset() {
  CCM.pending = null;
}

if (typeof module !== 'undefined') {
  module.exports = {CCM, chatModeTarget, chatModeReassertHere, chatModeLocalAnswer, chatModePost, chatModeRead, chatModeForNewTurn, chatModeReset};
}
