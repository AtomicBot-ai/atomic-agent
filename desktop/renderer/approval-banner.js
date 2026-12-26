/* The "needs your approval" banner, as Claude Desktop draws it: a chat that is
   NOT on screen is waiting for an approval, so the top of the chat area says
   which one, with Review (opens that chat, where its card is drawn) and ×
   (hides the banner for that one request; a new request shows it again).

   It follows the renderer's own record of what waits (PENDING_APPROVALS:
   sessionId → approvalId, APPROVAL_CARDS: the card, with `seenAt`), so it
   goes away by the same paths the chat row's amber dot does: an answer, an
   expiry (approvalOver), Stop or the turn's end (closeChatApprovals), and
   opening the chat (it is then on screen).

   A chat is a scheduled task's when a row of the Scheduled tasks list
   (TASKS, GET /api/tasks) runs in it: `sessionId` is the task's session, and
   `t` is the name that list shows for the task (taskEntry). Otherwise the
   chat's own title (SESSIONS / the new-chat stand-ins) names it. A request
   whose chat is on neither list has nowhere to Review it, so it gets no
   banner (it is drawn in the chat on screen, approvalReachable).

   apbPending, apbModel and apbHTML are pure; apbChatHTML reads renderer.js's
   globals and is called from chatView. */

/** approvalIds whose banner was closed with ×. */
const APB_DISMISSED = new Set();

/** The waiting requests: one per chat, `at` when it came (unknown: last). */
function apbPending(pendingMap, cards) {
  const out = [];
  for (const [sid, approvalId] of pendingMap || []) {
    if (!sid || !approvalId) continue;
    const card = cards && typeof cards.get === 'function' ? cards.get(sid) : null;
    if (card && card.approvalId === approvalId && card.state) continue;   // closed, not waiting
    const at = card && card.approvalId === approvalId && Number.isFinite(card.seenAt) ? card.seenAt : Infinity;
    out.push({sid, approvalId, at});
  }
  return out;
}

/** What the banner says, or null for no banner. `tasks` is optional. */
function apbModel(pending, sessions, onScreenSid, dismissed, tasks) {
  const rows = Array.isArray(sessions) ? sessions : [];
  const taskRows = Array.isArray(tasks) ? tasks : [];
  const shown = [];
  for (const p of pending || []) {
    if (!p || !p.sid || p.sid === onScreenSid) continue;
    if (dismissed && dismissed.has(p.approvalId)) continue;
    const task = taskRows.find((t) => t && t.sessionId === p.sid) || null;
    const chat = rows.find((s) => s && s.id === p.sid) || null;
    if (!task && !chat) continue;
    shown.push({p, task, chat});
  }
  if (!shown.length) return null;
  shown.sort((a, b) => (a.p.at - b.p.at) || 0);
  const {p, task, chat} = shown[0];
  const name = task ? String(task.t || '').trim() : String((chat && chat.t) || '').trim();
  const text = task
    ? 'Scheduled task “' + (name || 'untitled') + '” needs your approval'
    : (name ? '“' + name + '” needs your approval' : 'A chat needs your approval');
  return {text, sid: p.sid, approvalId: p.approvalId, more: shown.length - 1, scheduled: !!task};
}

function apbEsc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
}

const APB_HAND = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"'
  + ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 8V3.75a1 1 0 0 1 2 0V7.5'
  + 'M7.5 7V2.75a1 1 0 0 1 2 0V7M9.5 7V3.75a1 1 0 0 1 2 0v5.5c0 2.6-1.9 4.75-4.5 4.75-1.6 0-2.7-.7-3.6-2L2 9.6'
  + 'a1 1 0 0 1 1.6-1.2L5.5 10"/></svg>';
const APB_X = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75"'
  + ' stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

/** The banner's markup; '' for none. */
function apbHTML(model) {
  if (!model) return '';
  const more = model.more > 0 ? ' <span class="apb-more">and ' + model.more + ' more</span>' : '';
  return '<div class="apb">'
    + '<span class="apb-ic">' + APB_HAND + '</span>'
    + '<span class="apb-text"><span class="apb-t">' + apbEsc(model.text) + '</span>' + more + '</span>'
    + '<button class="btn sm btn-s apb-review" data-act="ses:' + apbEsc(model.sid) + '"'
    + ' aria-label="Review: open the chat that is waiting for your approval">Review</button>'
    + '<button class="btn icon xs btn-g apb-x" data-act="apbx:' + apbEsc(model.approvalId) + '"'
    + ' aria-label="Dismiss this approval notice" title="Dismiss">' + APB_X + '</button>'
    + '</div>';
}

/* The slot is drawn on every chat render, empty or not: the chat view is
   morphed by position (dom-morph.js), and a banner that came and went as a
   bare first child would make the transcript's #scroller a new node each
   time. It is also the live region, so a screen reader hears the banner come. */
function apbSlotHTML(model) {
  return '<div class="apb-slot" id="apb-slot" role="status" aria-live="polite">' + apbHTML(model) + '</div>';
}

/** The banner for the chat view, read from renderer.js's state. */
function apbChatHTML() {
  if (typeof PENDING_APPROVALS === 'undefined' || typeof S === 'undefined') return '';
  const pending = apbPending(PENDING_APPROVALS, typeof APPROVAL_CARDS !== 'undefined' ? APPROVAL_CARDS : null);
  const waiting = new Set(pending.map((p) => p.approvalId));
  for (const id of [...APB_DISMISSED]) if (!waiting.has(id)) APB_DISMISSED.delete(id);
  const chats = (typeof SESSIONS !== 'undefined' ? SESSIONS : [])
    .concat(typeof PENDING_CHATS !== 'undefined' ? [...PENDING_CHATS.values()] : []);
  const tasks = typeof TASKS !== 'undefined' ? TASKS : [];
  return apbSlotHTML(apbModel(pending, chats, S.sessionId || S.agentSession || null, APB_DISMISSED, tasks));
}

/** × on the banner: this request's banner stays hidden. */
function apbDismiss(approvalId) {
  if (approvalId) APB_DISMISSED.add(approvalId);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {APB_DISMISSED, apbPending, apbModel, apbHTML, apbSlotHTML, apbChatHTML, apbDismiss};
}
