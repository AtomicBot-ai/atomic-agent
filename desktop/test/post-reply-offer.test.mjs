// ATO-4569 / ATO-4570: the desktop's post-reply offers (renderer/post-reply-offer.js)
// and their wiring. The rules are the agent's (src/runtime/offers).
// Run: npm run build && npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {createPostReplyOffer, proLineHTML, proHourText} = require('../renderer/post-reply-offer.js');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const repeat = {kind: 'repeat_task', question: 'Repeat this every Monday at 09:00?', detail: 'It runs as a scheduled task in local time.', cadence: 'weekly', hour: 9, request: 'weekly report'};
const telegram = {kind: 'connect_channel', question: 'Get results like this in Telegram?', detail: 'Pair a bot once.'};

function harness(nexts, answers = []) {
  const asked = []; const posted = []; const tracked = [];
  const pro = createPostReplyOffer({
    next: async (sid) => { asked.push(sid); return nexts.shift(); },
    answer: async (body) => { posted.push(body); return answers.shift(); },
  }, (event, props) => tracked.push([event, props]));
  return {pro, asked, posted, tracked};
}

const done = {kind: 'done', sessionId: 's1', itemId: 7, finish: '', queued: false};

test('asks after a finished turn and draws the line under that reply only', async () => {
  const {pro, asked, tracked} = harness([{ok: true, offer: repeat}]);
  assert.equal(await pro.turnDone(done), repeat);
  assert.deepEqual(asked, ['s1']);
  assert.deepEqual(tracked, [['post_reply_offer_shown', {offer: 'repeat_task'}]]);
  assert.equal(pro.visibleFor(7, 's1', false), true);
  assert.equal(pro.visibleFor(8, 's1', false), false);
  assert.equal(pro.visibleFor(7, 's2', false), false);
  assert.equal(pro.visibleFor(7, 's1', true), false, 'hidden while a turn runs');
});

test('does not ask after a stop, a failure, a pause at a ceiling, a queued message or an empty reply', async () => {
  const {pro, asked} = harness([]);
  for (const input of [
    {...done, kind: 'aborted'}, {...done, kind: 'error'}, {...done, finish: 'length'},
    {...done, queued: true}, {...done, placeholder: true},
  ]) assert.equal(await pro.turnDone(input), null);
  assert.deepEqual(asked, []);
});

test('the next turn end puts a standing offer away', async () => {
  const {pro} = harness([{ok: true, offer: telegram}, {ok: true, offer: null}]);
  await pro.turnDone(done);
  await pro.turnDone({...done, itemId: 9});
  assert.equal(pro.visibleFor(7, 's1', false), false);
});

test('an agent without the route is never asked again', async () => {
  const {pro, asked} = harness([{supported: false}]);
  await pro.turnDone(done);
  await pro.turnDone(done);
  assert.equal(asked.length, 1);
});

test('scheduling posts the cadence and the chat, and reports the acceptance', async () => {
  const {pro, posted, tracked} = harness([{ok: true, offer: repeat}], [{ok: true, task: {id: 't1'}}]);
  await pro.turnDone(done);
  const res = await pro.answer('accept', 'daily');
  assert.equal(res.ok, true);
  assert.deepEqual(posted, [{offer: 'repeat_task', answer: 'accept', sessionId: 's1', cadence: 'daily', hour: 9}]);
  assert.deepEqual(tracked.at(-1), ['post_reply_offer_accepted', {offer: 'repeat_task', cadence: 'daily'}]);
  assert.equal(pro.visibleFor(7, 's1', false), false);
});

test('sends the hour picked in the select, and ignores a bad one', async () => {
  const {pro, posted} = harness([{ok: true, offer: repeat}], [{ok: true, task: {id: 't2'}}]);
  await pro.turnDone(done);
  pro.setHour(7);
  pro.setHour(24);
  pro.setHour(Number('x'));
  await pro.answer('accept', 'weekdays');
  assert.deepEqual(posted, [{offer: 'repeat_task', answer: 'accept', sessionId: 's1', cadence: 'weekdays', hour: 7}]);
  assert.equal(proHourText(7), '07:00');
});

test('asks once more when the agent still holds the chat, and counts nothing meanwhile', async () => {
  const {pro, asked} = harness([{ok: true, offer: null, busy: true}, {ok: true, offer: repeat}]);
  assert.equal(await pro.turnDone({...done, retryMs: 0}), repeat);
  assert.equal(asked.length, 2);
  const again = harness([{ok: true, offer: null, busy: true}, {ok: true, offer: null, busy: true}, {ok: true, offer: repeat}]);
  assert.equal(await again.pro.turnDone({...done, retryMs: 0}), null, 'only one retry');
  assert.equal(again.asked.length, 2);
});

test('an offer the agent no longer knows (restarted, 409) is put away quietly', async () => {
  const {pro, tracked} = harness([{ok: true, offer: repeat}], [{ok: false, error: 'no such offer was shown in that chat', stale: true}]);
  await pro.turnDone(done);
  const res = await pro.answer('accept', 'daily');
  assert.equal(res.stale, true);
  assert.equal(pro.visibleFor(7, 's1', false), false, 'the line is gone');
  assert.deepEqual(tracked, [['post_reply_offer_shown', {offer: 'repeat_task'}]], 'no accept or dismiss is reported');
  const src = readFileSync(new URL('../renderer/post-reply-offer.js', import.meta.url), 'utf8');
  assert.match(src, /if \(res\.stale\) \{ render\(\); return; \}/, 'no "Could not schedule it" toast for a stale offer');
  assert.match(readFileSync(new URL('../main/agent-client.ts', import.meta.url), 'utf8'), /res\.status === 409\) return \{ ok: false, error: errorMessage\(text, res\.status\), stale: true \}/);
});

test('a failed schedule keeps the offer up', async () => {
  const {pro} = harness([{ok: true, offer: repeat}], [{ok: false, error: 'tasks subsystem disabled'}]);
  await pro.turnDone(done);
  const res = await pro.answer('accept', 'daily');
  assert.equal(res.ok, false);
  assert.equal(pro.visibleFor(7, 's1', false), true);
});

test('no thanks is recorded by the agent; not now and Telegram are local', async () => {
  const a = harness([{ok: true, offer: telegram}], [{ok: true}]);
  await a.pro.turnDone(done);
  await a.pro.answer('no_thanks');
  assert.deepEqual(a.posted, [{offer: 'connect_channel', answer: 'no_thanks', sessionId: 's1'}]);
  assert.deepEqual(a.tracked.at(-1), ['post_reply_offer_dismissed', {offer: 'connect_channel', reason: 'no_thanks'}]);
  const b = harness([{ok: true, offer: telegram}]);
  await b.pro.turnDone(done);
  const res = await b.pro.answer('accept');
  assert.equal(res.offer.kind, 'connect_channel');
  assert.deepEqual(b.posted, []);
  assert.deepEqual(b.tracked.at(-1), ['post_reply_offer_accepted', {offer: 'connect_channel'}]);
  const c = harness([{ok: true, offer: repeat}]);
  await c.pro.turnDone(done);
  await c.pro.answer('later');
  assert.deepEqual(c.posted, []);
  assert.deepEqual(c.tracked.at(-1), ['post_reply_offer_dismissed', {offer: 'repeat_task', reason: 'later'}]);
});

test('the line puts the suggested cadence first and escapes the agent\'s words', () => {
  const html = proLineHTML(repeat, false, esc);
  assert.ok(html.indexOf('pro:accept:weekly') < html.indexOf('pro:accept:daily'));
  assert.match(html, /btn-p" data-act="pro:accept:weekly"/);
  assert.match(html, /data-act="pro:no"/);
  assert.match(html, /data-act="pro:later"/);
  assert.match(proLineHTML({...telegram, question: '<b>x</b>'}, true, esc), /&lt;b&gt;x&lt;\/b&gt;.*disabled/);
  // One select of 24 hours next to the days, the picked one selected.
  const at = proLineHTML(repeat, false, esc, 18);
  assert.equal((at.match(/<option /g) || []).length, 24);
  assert.match(at, /<option value="18" selected>18:00<\/option>/);
  assert.ok(at.indexOf('data-pro-hour') < at.indexOf('pro:accept:weekly'));
  assert.match(proLineHTML(repeat, false, esc), /<option value="9" selected>09:00/);
  assert.doesNotMatch(proLineHTML(telegram, false, esc), /pro-hour/);
  assert.equal(proLineHTML(null, false, esc), '');
});

test('is wired: script, styles, the three renderer hooks, the bridge and the analytics allowlist', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const renderer = read('../renderer/renderer.js');
  const html = read('../renderer/index.html');
  assert.ok(html.indexOf('post-reply-offer.js') < html.indexOf('renderer.js"'));
  assert.match(html, /css\/post-reply-offer\.css/);
  assert.match(renderer, /proOfferHTML\(m\)/);
  assert.match(renderer, /if \(k === 'pro'\) \{ proAct\(v \|\| ''\); return; \}/);
  assert.match(renderer, /proTurnDone\(ev\.kind, item, S\.queued\.length > 0\)/);
  assert.match(read('../preload/preload.ts'), /postReplyOffer: \(sessionId: string\) => ipcRenderer\.invoke\("agent:postReplyOffer", sessionId\)/);
  assert.match(read('../main/agent-client.ts'), /\/api\/offers\/post-reply\/answer/);
  const catalog = read('../main/analytics/catalog.ts');
  for (const e of ['post_reply_offer_shown', 'post_reply_offer_accepted', 'post_reply_offer_dismissed']) assert.match(catalog, new RegExp(e + ': \\{'));
});
