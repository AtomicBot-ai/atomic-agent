// ATO-1738: "ChatGPT (subscription)" is its own row in the Add provider list,
// beside the Codex one, and its step is the browser sign-in alone.
// Run: npm run build && npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';
const require = createRequire(import.meta.url);
const S = require('../renderer/chatgpt-oauth-step.js');
// The kind step calls the sign-in step's helpers as the renderer's globals.
Object.assign(globalThis, {
  chatgptOauthRemoteHTML: S.chatgptOauthRemoteHTML, chatgptOauthBlockHTML: S.chatgptOauthBlockHTML, CHATGPT_OAUTH_BUTTON: S.CHATGPT_OAUTH_BUTTON,
});
const K = require('../renderer/chatgpt-oauth-kind.js');

const renderer = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
function slice(start, end) {
  const i = renderer.indexOf(start);
  assert.ok(i >= 0, start);
  const j = renderer.indexOf(end, i);
  assert.ok(j > i, end);
  return renderer.slice(i, j);
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const fresh = (over = {}) => ({supported: true, asking: false, running: false, error: null, startedAt: 0, watch: null, byUser: false, left: false, restarting: false, remote: false, ...over});

/** KIND_ROWS, the list's words and its groups, out of renderer.js. */
function loadList() {
  const ctx = createContext({});
  runInContext(slice('const KIND_ROWS = [', '];') + '];'
    + slice('const WIZ_KIND_WORDS = {', '};') + '};'
    + slice('const WIZ_KIND_POPULAR', '\n') + '\n'
    + slice('function wizKindKey(k)', '\n') + '\n'
    + slice('function wizKindName(k)', '/** Its one line') + '\n'
    + slice('function wizKindGroups(scope)', '/** The list under the search field')
    + ';this.rows = KIND_ROWS; this.groups = wizKindGroups; this.name = wizKindName;', ctx);
  return ctx;
}

test('the list has a ChatGPT (subscription) row right after Codex, under Use your subscription', () => {
  const ctx = loadList();
  const ids = JSON.parse(JSON.stringify(ctx.rows.map((k) => k.id)));
  assert.equal(ids.indexOf('chatgpt-sub'), ids.indexOf('codex-cli') + 1);
  const row = ctx.rows.find((k) => k.id === 'chatgpt-sub');
  assert.equal(row.kind, 'subscription-oauth');
  assert.equal(row.oauthService, 'chatgpt');
  assert.equal(row.subscriptionCli, undefined, 'not a CLI row: no Codex CLI checks');
  assert.equal(ctx.name(row), 'ChatGPT (subscription)');
  const subs = JSON.parse(JSON.stringify(ctx.groups('cloud').find((g) => g.title === 'Use your subscription').ids.map((i) => ctx.rows[i].id)));
  assert.deepEqual(subs, ['claude-cli', 'codex-cli', 'chatgpt-sub']);
  assert.ok(ctx.rows[ctx.rows.length - 1].custom, 'the custom row stays last');
});

test('the step is the browser sign-in, primary and marked Experimental, with no Codex words', () => {
  const body = K.chatgptKindBodyHTML(fresh(), esc, false, 'is-warn', false);
  assert.match(body, /class="btn btn-p" data-act="wiz:chatgptOauth">Sign in with ChatGPT in the browser</);
  assert.match(body, /Experimental/);
  assert.match(body, /No API key and no Codex CLI needed/);
  assert.doesNotMatch(body, /Or sign in|No Codex CLI\?/);
  assert.match(K.chatgptKindBodyHTML(fresh(), esc, true, 'tk-help--warn', false), /class="btn btn-p xs" data-act="wiz:chatgptOauth"/);
  assert.match(K.chatgptKindBodyHTML(fresh({error: 'The sign-in was cancelled.'}), esc, false, 'is-warn', false), /class="ob-err">The sign-in was cancelled\./);
});

test('every other state of the step: checking, not supported, remote, signing in, adding', () => {
  assert.match(K.chatgptKindBodyHTML(fresh({supported: null}), esc, false, 'is-warn', false), /Checking the ChatGPT sign-in/);
  const no = K.chatgptKindBodyHTML(fresh({supported: false}), esc, false, 'is-warn', false);
  assert.match(no, /class="ob-help is-warn">This version of the agent cannot sign in with ChatGPT/);
  assert.doesNotMatch(no, /data-act="wiz:chatgptOauth"/);
  assert.equal(K.chatgptKindBodyHTML(fresh({remote: true}), esc, false, 'is-warn', false), S.chatgptOauthRemoteHTML(esc));
  const running = K.chatgptKindBodyHTML(fresh({running: true}), esc, false, 'is-warn', false);
  assert.match(running, /data-act="wiz:chatgptOauthCancel"/);
  assert.doesNotMatch(running, /data-act="wiz:chatgptOauth"/);
  assert.match(K.chatgptKindBodyHTML(fresh(), esc, false, 'is-warn', true), /Adding ChatGPT/);
});

test('renderer.js: Enter starts the sign-in, both wizard screens draw the step, index.html loads it after the sign-in step', () => {
  assert.match(slice('async function wizNextStep()', 'Read the fields only'), /if \(k\.oauthService\) return wizChatgptOauthStart\(k\);/);
  assert.equal((renderer.match(/chatgptKindBodyHTML\(CHATGPT_OAUTH, esc, (?:false|true), '(?:is-warn|tk-help--warn)', verifying, WIZ\.error\)/g) || []).length, 2,
    'both screens pass WIZ.error, so an activation that failed after the sign-in is not silent (review F1)');
  // The script tags, not the first mention: an older comment near the top already names renderer.js.
  assert.ok(html.indexOf('<script src="chatgpt-oauth-step.js"') < html.indexOf('<script src="chatgpt-oauth-kind.js"'));
  assert.ok(html.indexOf('<script src="chatgpt-oauth-kind.js"') < html.indexOf('<script src="renderer.js"'));
});

test('an activation that failed after a good sign-in is drawn, as the Codex row draws WIZ.error (review F1)', () => {
  const turn = 'saved and verified, but not activated while a turn is running';
  const body = K.chatgptKindBodyHTML(fresh(), esc, false, 'is-warn', false, turn);
  assert.match(body, /class="ob-err" role="alert">saved and verified, but not activated while a turn is running</);
  assert.match(body, /data-act="wiz:chatgptOauth"/, 'the sign-in stays offered beside the line');
  assert.match(K.chatgptKindBodyHTML(fresh(), esc, true, 'tk-help--warn', false, 'saved, but could not activate it: boom'), /saved, but could not activate it: boom/);
  assert.match(K.chatgptKindBodyHTML(fresh({remote: true}), esc, false, 'is-warn', false, turn), /not activated while a turn is running/);
  assert.doesNotMatch(K.chatgptKindBodyHTML(fresh(), esc, false, 'is-warn', false, null), /role="alert"/);
  assert.doesNotMatch(K.chatgptKindBodyHTML(fresh(), esc, false, 'is-warn', true, turn), /not activated/, 'not while adding again');
});
