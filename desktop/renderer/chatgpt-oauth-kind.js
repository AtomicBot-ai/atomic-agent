/* ---------------- ATO-1738: "ChatGPT (subscription)" as its own wizard row ----------------
   Loaded before renderer.js (after chatgpt-oauth-step.js); declares only.
   Shared by the renderer and the Node checks (test/chatgpt-oauth-kind.test.mjs).

   The bundled agent's ChatGPT sign-in (ATO-1747, chatgpt-oauth-step.js) used
   to be reachable only from inside the Codex row, under a CLI the person may
   not have. Nadya's decision (03.12, variant A): a row of its own in the Add
   provider list, "ChatGPT (subscription)", beside the Codex one, under "Use
   your subscription", labelled Experimental, as the agent itself calls this
   way in (src/cli/login-command.ts). Its id is the one `atag login chatgpt`
   writes (CHATGPT_PROVIDER_ID `chatgpt-sub`), so the row reads "Added" once
   signed in, and its mark is OpenAI's (subscription-oauth-row.js).

   The step has one way in: the browser sign-in, the same call and the same
   states as the Codex row's (running, remote, error). Main does the work and
   writes the entry; the wizard only activates it. Precedent: the Codex CLI's
   own login screen offers "Sign in with ChatGPT" as its own choice, apart
   from an API key. */

/** The step's one line before the button. */
const CHATGPT_KIND_LEAD = 'No API key and no Codex CLI needed. Sign in with your ChatGPT account (Plus, Pro or Team) in the browser, and the agent answers on your plan.';
/** The agent in this app has no `atag login chatgpt` (main's chatgptOauth:status). */
const CHATGPT_KIND_UNSUPPORTED = 'This version of the agent cannot sign in with ChatGPT. Update the app, or use the Codex subscription with the Codex CLI.';

/**
 * The step's body: checking, not supported, remote, signing in, adding, or
 * the button. `st` is CHATGPT_OAUTH; `compact` the composer popover's sizes;
 * `warnCls` the screen's warning class; `adding` the wizard's verifying phase;
 * `wizError` is WIZ.error, the wizard's own line (an activation that failed
 * after a good sign-in: "not activated while a turn is running", "could not
 * activate it: ..."), drawn under the body as the Codex row draws it.
 */
function chatgptKindBodyHTML(st, esc, compact, warnCls, adding, wizError) {
  if (adding) return '<div class="ob-help" role="status"><span class="tk-spin"></span>Adding ChatGPT…</div>';
  const wizErr = wizError ? '<div class="ob-err" role="alert">' + esc(wizError) + '</div>' : '';
  if (!st || st.supported === null) return '<div class="ob-help" role="status"><span class="tk-spin"></span>Checking the ChatGPT sign-in…</div>' + wizErr;
  if (st.supported !== true) return '<div class="ob-help ' + warnCls + '">' + esc(CHATGPT_KIND_UNSUPPORTED) + '</div>' + wizErr;
  if (st.remote) return chatgptOauthRemoteHTML(esc) + wizErr;   // ATO-2512: the command to run on that computer
  if (st.running) return chatgptOauthBlockHTML(st, esc, compact, null);   // the wait line, reopen, Cancel
  return '<div class="ob-help">' + esc(CHATGPT_KIND_LEAD)
    + ' <span class="tk-chip tk-chip--sm tk-chip--amber">Experimental</span></div>'
    + '<div class="ob-help wiz-chatgpt-oauth"><button class="btn btn-p' + (compact ? ' xs' : '') + '" data-act="wiz:chatgptOauth">'
    + esc(CHATGPT_OAUTH_BUTTON) + '</button></div>'
    + (st.error ? '<div class="ob-err">' + esc(st.error) + '</div>' : '')
    + wizErr;
}

if (typeof module !== 'undefined') {
  module.exports = {CHATGPT_KIND_LEAD, CHATGPT_KIND_UNSUPPORTED, chatgptKindBodyHTML};
}
