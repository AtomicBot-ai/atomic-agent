/* ATO-4600: Gemini models Google answers with another model. Loaded before
   renderer.js; declares only. Shared by the renderer and the Node checks
   (test/gemini-redirect.test.mjs).

   Google AI Studio changelog: from 2026-12-01 a request to gemini-2.5-flash
   is served by gemini-3.5-flash-lite and one to gemini-2.5-pro by
   gemini-3.8-flash; from 2026-12-15 gemini-4-argon by gemini-4-carbon. The
   request does not fail, so a saved model keeps working and is left as it
   is; Settings › Models says which model answers and which to pick. The
   agent keeps the same table (src/llm/provider/gemini/gemini-redirected-models.ts),
   which the terminal's LLM pane and its log read. */

const GEMINI_REDIRECTS = {
  'gemini-2.5-flash': {to: 'gemini-3.5-flash-lite', since: '2026-12-01'},
  'gemini-2.5-pro': {to: 'gemini-3.8-flash', since: '2026-12-01'},
  'gemini-4-argon': {to: 'gemini-4-carbon', since: '2026-12-15'},
};

/** The hint for a Gemini model Google redirects on `now`, or null. Same words as the terminal's LLM pane, model first. */
function geminiRedirectHint(modelId, now) {
  let id = String(modelId || '').trim().toLowerCase();
  if (id.startsWith('models/')) id = id.slice('models/'.length);
  const r = Object.prototype.hasOwnProperty.call(GEMINI_REDIRECTS, id) ? GEMINI_REDIRECTS[id] : null;
  if (!r) return null;
  const day = (now instanceof Date ? now : new Date()).toISOString().slice(0, 10);
  if (day < r.since) return null;
  return 'answered by ' + r.to + ', pick it (Google redirect since ' + r.since + ')';
}

if (typeof module !== 'undefined') module.exports = { GEMINI_REDIRECTS, geminiRedirectHint };
