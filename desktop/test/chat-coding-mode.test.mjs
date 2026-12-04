// ATO-4205: the approval mode chip (Ask first · Plan · Auto · Bypass) belongs to
// the chat it was picked in (renderer/chat-coding-mode.js + renderer.js wiring,
// main's per-chat restore and the fresh-chat hand-off).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const M = require('../renderer/chat-coding-mode.js');
const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

/** A bridge that records calls and answers each chat with what was set on it. */
function fakeBridge() {
  const calls = [];
  const byChat = new Map();
  return {
    calls,
    codingMode(mode, sessionId) {
      calls.push([mode, sessionId]);
      if (mode !== undefined) byChat.set(sessionId, mode);
      return Promise.resolve({ok: true, supported: true, mode: byChat.get(sessionId) || 'default'});
    },
  };
}

beforeEach(() => { M.CCM.pending = null; M.CCM.lastSid = ''; });

test('the target is the open chat, or the session the agent holds; empty for a fresh chat', () => {
  assert.equal(M.chatModeTarget({sessionId: 'a', agentSession: 'x'}), 'a');
  assert.equal(M.chatModeTarget({sessionId: '', agentSession: 'b'}), 'b');
  assert.equal(M.chatModeTarget({sessionId: '', agentSession: null}), '');
  assert.equal(M.chatModeTarget(null), '');
});

test('Bypass in chat A is posted for A only; switching to B reads B, which stays at the default', async () => {
  const br = fakeBridge();
  await M.chatModePost(br, 'bypass', 'chat-a', {});
  assert.deepEqual(br.calls, [['bypass', 'chat-a']]);
  assert.equal((await M.chatModeRead(br, 'chat-b', {})).mode, 'default');
  assert.equal((await M.chatModeRead(br, 'chat-a', {})).mode, 'bypass');
  assert.deepEqual(br.calls.slice(1), [[undefined, 'chat-b'], [undefined, 'chat-a']]);
});

test('a fresh chat holds its pick, answers with it, and hands it to its first turn once', async () => {
  const br = fakeBridge();
  const res = await M.chatModePost(br, 'plan', '', {approvalLevel: 1, baseLevel: 1});
  assert.deepEqual(res, {ok: true, supported: true, mode: 'plan', approvalLevel: 1, baseLevel: 1});
  assert.equal(br.calls.length, 0, 'no POST: a fresh chat has no id the agent knows');
  assert.equal((await M.chatModeRead(br, '', {})).mode, 'plan');
  assert.equal(M.chatModeForNewTurn(), 'plan');
  assert.equal(M.chatModeForNewTurn(), null);
});

test('leaving a fresh chat drops its pick, so the next new chat starts at the default', async () => {
  const br = fakeBridge();
  await M.chatModePost(br, 'bypass', '', {});
  M.chatModeReset();
  assert.equal((await M.chatModeRead(br, '', {})).mode, 'default');
  assert.equal(M.chatModeForNewTurn(), null);
});

test('an agent without the route refuses a fresh chat pick as well', async () => {
  assert.deepEqual(await M.chatModePost(fakeBridge(), 'auto', '', {supported: false}), {ok: false, supported: false});
});

test('a reconnect re-asserts only in the chat the mode was chosen in', () => {
  assert.equal(M.chatModeReassertHere('chat-a', 'chat-a'), true);
  assert.equal(M.chatModeReassertHere('chat-a', 'chat-b'), false);
  assert.equal(M.chatModeReassertHere('', ''), true);
});

test('renderer: every mode call carries the open chat, and a chat switch reads its own mode', () => {
  const r = src('../renderer/renderer.js');
  assert.match(r, /codingMode: \(id\) => \{ SWX\.route = 'codingMode'; return chatModePost\(BR, id, chatModeTarget\(S\), MODE\); \}/);
  assert.match(r, /return chatModeRead\(BR, chatModeTarget\(S\), MODE\)\.then/);
  assert.match(r, /chatModePost\(BR, id, chatModeTarget\(S\), MODE\)\.then/);
  assert.doesNotMatch(r, /(?<![\w$])BR\.codingMode\(/, 'no bare call that would set the stance for every chat');
  assert.match(r, /  S\.sessionId = id;\n  chatModeReset\(\); loadCodingMode\(\);/);
  assert.match(r, /S\.sessionId = '';[^\n]*\n\s+chatModeReset\(\); loadCodingMode\(\);/);
  assert.match(r, /projectTurnModel\(session, forProject\), OWNCMD\.turnModelFor\(text\), chatModeForNewTurn\(\)\)/);
});

test('main: the chat id travels to the agent, every chat is restored after a restart, a fresh chat gets its id first', () => {
  const m = src('../main/main.ts');
  assert.match(m, /client\.codingMode\(want, sid\)/);
  assert.match(m, /for \(const \[sid, mode\] of chatCodingModes\)/);
  assert.match(m, /chatId \?\?= newChatSessionId\(\);\n[^\n]*\n\s+chatCodingModes\.set\(chatId, newChatMode\);\n\s+await client\.codingMode\(newChatMode, chatId\);/);
  const c = src('../main/agent-client.ts');
  assert.match(c, /\?sessionId=\$\{encodeURIComponent\(sessionId\)\}/);
  assert.match(c, /sessionId \? \{ mode, sessionId \} : \{ mode \}/);
});

test('loaded before renderer.js', () => {
  const html = src('../renderer/index.html');
  const at = html.indexOf('src="chat-coding-mode.js"');
  assert.ok(at > 0 && at < html.indexOf('src="renderer.js"'));
});
