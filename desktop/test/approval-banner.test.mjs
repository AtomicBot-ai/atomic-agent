// "<chat> needs your approval": a banner at the top of the chat area while a
// chat that is not on screen waits for an approval (approval-banner.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const {apbPending, apbModel, apbHTML, apbSlotHTML} = require('../renderer/approval-banner.js');

const bannerSrc = readFileSync(new URL('../renderer/approval-banner.js', import.meta.url), 'utf8');
const renderer = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8').replace(/<!--[\s\S]*?-->/g, '');

const SESSIONS = [
  {id: 's-chat', t: 'Fix the login page'},
  {id: 's-task', t: 'Every morning, summarise my inbox'},
  {id: 's-other', t: 'Write release notes'},
];
const TASKS = [{id: 't1', t: 'Morning inbox summary', sessionId: 's-task'}];
const card = (approvalId, seenAt, extra = {}) => ({k: 'approval', approvalId, seenAt, ...extra});

test('no banner while the waiting chat is the one on screen', () => {
  const pending = [{sid: 's-chat', approvalId: 'a1', at: 1}];
  assert.equal(apbModel(pending, SESSIONS, 's-chat', new Set(), TASKS), null);
  assert.equal(apbHTML(apbModel(pending, SESSIONS, 's-chat', new Set(), TASKS)), '');
  const away = apbModel(pending, SESSIONS, 's-other', new Set(), TASKS);
  assert.ok(away, 'the same request shows from another chat');
  assert.equal(away.sid, 's-chat');
});

test('a scheduled task\'s chat is named as the task, any other chat by its title', () => {
  const task = apbModel([{sid: 's-task', approvalId: 'a1', at: 1}], SESSIONS, null, new Set(), TASKS);
  assert.equal(task.text, 'Scheduled task “Morning inbox summary” needs your approval');
  assert.equal(task.scheduled, true);
  const chat = apbModel([{sid: 's-chat', approvalId: 'a2', at: 1}], SESSIONS, null, new Set(), TASKS);
  assert.equal(chat.text, '“Fix the login page” needs your approval');
  assert.equal(chat.scheduled, false);
  // Without the Scheduled tasks list, nothing proves it is a task: plain chat wording.
  const noTasks = apbModel([{sid: 's-task', approvalId: 'a1', at: 1}], SESSIONS, null, new Set(), []);
  assert.equal(noTasks.text, '“Every morning, summarise my inbox” needs your approval');
  // A chat on no list has nowhere to Review it: no banner.
  assert.equal(apbModel([{sid: 's-gone', approvalId: 'a3', at: 1}], SESSIONS, null, new Set(), TASKS), null);
});

test('the markup: status region, Review opens the chat, x dismisses this request, text escaped', () => {
  const m = apbModel([{sid: 's-chat', approvalId: 'a<1>', at: 1}], [{id: 's-chat', t: 'a <b> & "c"'}], null, new Set(), []);
  const out = apbSlotHTML(m);
  assert.match(out, /role="status"/);
  assert.match(out, /data-act="ses:s-chat"[^>]*aria-label="Review[^"]*">Review<\/button>/);
  assert.match(out, /data-act="apbx:a&lt;1&gt;"[^>]*aria-label="Dismiss[^"]*"/);
  assert.match(out, /a &lt;b&gt; &amp; &quot;c&quot;/);
  assert.doesNotMatch(out, /<b>/);
  assert.equal(apbSlotHTML(null), '<div class="apb-slot" id="apb-slot" role="status" aria-live="polite"></div>',
    'the slot stays while empty, so the transcript is not rebuilt when the banner goes');
});

test('dismissing hides only that approvalId; a new request of the same chat shows again', () => {
  const dismissed = new Set(['a1']);
  assert.equal(apbModel([{sid: 's-chat', approvalId: 'a1', at: 1}], SESSIONS, null, dismissed, TASKS), null);
  const again = apbModel([{sid: 's-chat', approvalId: 'a2', at: 2}], SESSIONS, null, dismissed, TASKS);
  assert.ok(again);
  assert.equal(again.approvalId, 'a2');
  // With two waiting, dismissing the oldest shows the next one.
  const two = [{sid: 's-chat', approvalId: 'a1', at: 1}, {sid: 's-other', approvalId: 'b1', at: 2}];
  const next = apbModel(two, SESSIONS, null, dismissed, TASKS);
  assert.equal(next.sid, 's-other');
  assert.equal(next.more, 0);
});

test('several waiting: the oldest is shown, with "and N more", and Review opens the oldest', () => {
  const pending = apbPending(new Map([['s-other', 'c'], ['s-task', 'b'], ['s-chat', 'a']]),
    new Map([['s-other', card('c', 300)], ['s-task', card('b', 100)], ['s-chat', card('a', 200)]]));
  const m = apbModel(pending, SESSIONS, null, new Set(), TASKS);
  assert.equal(m.sid, 's-task');
  assert.equal(m.more, 2);
  const out = apbHTML(m);
  assert.match(out, /and 2 more/);
  assert.match(out, /data-act="ses:s-task"/);
  // The one on screen is not counted.
  assert.equal(apbModel(pending, SESSIONS, 's-chat', new Set(), TASKS).more, 1);
  assert.doesNotMatch(apbHTML(apbModel(pending.slice(0, 1), SESSIONS, null, new Set(), TASKS)), /more/);
});

test('the banner is gone once the request leaves the pending map, or its card is closed', () => {
  const map = new Map([['s-chat', 'a1']]);
  const cards = new Map([['s-chat', card('a1', 5)]]);
  assert.ok(apbModel(apbPending(map, cards), SESSIONS, null, new Set(), TASKS));
  map.delete('s-chat');   // answered, expired (approvalOver) or the turn ended (closeChatApprovals)
  assert.equal(apbModel(apbPending(map, cards), SESSIONS, null, new Set(), TASKS), null);
  const closed = new Map([['s-chat', card('a1', 5, {state: 'expired'})]]);
  assert.equal(apbModel(apbPending(new Map([['s-chat', 'a1']]), closed), SESSIONS, null, new Set(), TASKS), null);
});

test('apbChatHTML reads the renderer\'s state: shown, then gone when answered, then gone when the chat is opened', () => {
  const ctx = vm.createContext({
    S: {sessionId: 's-other', agentSession: null},
    PENDING_APPROVALS: new Map([['s-task', 'a1']]),
    APPROVAL_CARDS: new Map([['s-task', card('a1', 1)]]),
    SESSIONS, TASKS, PENDING_CHATS: new Map(),
  });
  vm.runInContext(bannerSrc, ctx);
  assert.match(vm.runInContext('apbChatHTML()', ctx), /Scheduled task “Morning inbox summary” needs your approval/);
  vm.runInContext("S.sessionId = 's-task'", ctx);
  assert.doesNotMatch(vm.runInContext('apbChatHTML()', ctx), /needs your approval/, 'the chat was opened');
  vm.runInContext("S.sessionId = 's-other'; apbDismiss('a1')", ctx);
  assert.doesNotMatch(vm.runInContext('apbChatHTML()', ctx), /needs your approval/, 'dismissed');
  vm.runInContext("PENDING_APPROVALS.delete('s-task')", ctx);
  vm.runInContext('apbChatHTML()', ctx);
  assert.equal(vm.runInContext('APB_DISMISSED.size', ctx), 0, 'a dismissal is forgotten once its request is over');
});

test('renderer wiring: the chat view draws the slot, x is an act, the script and its css are loaded', () => {
  assert.match(renderer, /function chatView\(\)[\s\S]{0,400}apbChatHTML\(\)[\s\S]{0,200}return apb \+ '<div class="scroller" id="scroller">'/);
  assert.match(renderer, /if \(k === 'apbx'\) \{[^\n]*apbDismiss\(v\); render\(\); return; \}/);
  assert.match(renderer, /if \(k === 'ses'\)\s+\{ close\(\); openSession\(v\); return; \}/, 'Review rides the existing ses: act');
  const scripts = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((x) => x[1]);
  assert.ok(scripts.includes('approval-banner.js'));
  assert.ok(scripts.indexOf('approval-banner.js') < scripts.indexOf('renderer.js'));
  assert.match(html, /<link rel="stylesheet" href="css\/approval-banner\.css">/);
});

test('the banner css uses tokens only', () => {
  const css = readFileSync(new URL('../renderer/css/approval-banner.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  assert.doesNotMatch(css, /var\(--[\w-]+\s*,/, 'no raw fallback inside var()');
});
