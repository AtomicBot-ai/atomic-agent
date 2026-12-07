/* ATO-3037 / ATO-3038 — a reopened chat draws its canvas.render pages and
   ui.render cards again.

   Live, both reach the window on the call's `tool_result` frame (`canvas`,
   `ui`) and go into that turn's reply (renderer.js onChatEvent). A reopened
   chat had nothing to draw them from: the agent kept them on the stream
   only. Since ATO-3036 the stored `tool_result` row keeps the same two
   fields, so the history is replayed through the same two functions the
   live frame uses (chatArtifactCanvas, chatUiRender), with the same checks
   (canvasFromToolResult, uiSpecFromToolResult): the window trusts stored
   data no more than a live frame. A row comes before its reply in the
   store, so it waits for the next reply of the same turn; a new user
   message drops what is still waiting. An older chat, without the fields,
   opens as before.

   Which option a card's click already chose is not restored (ATO-3038: a
   separate question). */

/** The stored row as the live frame's payload, or null when it carries neither field. */
function historyCardOf(t) {
  if (!t || typeof t !== 'object' || t.kind !== 'tool_result' || t.status !== 'ok') return null;
  if (!t.canvas && !t.ui) return null;
  return {tool: t.tool, status: t.status, ...(t.canvas ? {canvas: t.canvas} : {}), ...(t.ui ? {ui: t.ui} : {})};
}

/** Draws the waiting payloads into the reply `entry`, the way the live frames would have; empties the list. */
function historyCardsAttach(entry, waiting, scope, log) {
  if (!entry || !Array.isArray(waiting) || !waiting.length) return;
  for (const p of waiting) {
    if (p.canvas && typeof chatArtifactCanvas === 'function') chatArtifactCanvas(entry, p, scope, log);
    if (p.ui && typeof chatUiRender === 'function') chatUiRender(entry, p);
  }
  waiting.length = 0;
}

if (typeof module !== 'undefined' && module.exports) module.exports = {historyCardOf, historyCardsAttach};
