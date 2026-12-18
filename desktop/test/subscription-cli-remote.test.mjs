// ATO-2788: the Codex / Claude Code subscription step when the app drives an
// agent on another computer. The Terminal sign-in would land on this computer,
// so the step has no Sign in button and names the command to run there.
// The remote signal is the ChatGPT sign-in's (ATO-2512, chatgpt-oauth-step.js).
// renderer.js is read as text and the pieces run in a vm.
// Run: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const renderer = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
const oauthStep = readFileSync(new URL('../renderer/chatgpt-oauth-step.js', import.meta.url), 'utf8');
function slice(start, end) {
  const i = renderer.indexOf(start);
  assert.ok(i >= 0, start);
  const j = renderer.indexOf(end, i);
  assert.ok(j > i, end);
  return renderer.slice(i, j);
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const plain = (x) => JSON.parse(JSON.stringify(x));

function load(remote) {
  const logins = [];
  const ctx = createContext({
    THIS_MACHINE: 'this Mac',
    WIZ: { row: null, phase: 'configure', stepping: false },
    OB: { open: false },
    navigator: { platform: 'MacIntel' },
    render() {},
    setInterval: () => 1,
    clearInterval() {},
    Date,
    // This computer's CLI is still being checked: on a remote agent that line is not shown.
    subLiveLine: () => ({ small: true, text: 'Checking that the CLI is signed in' }),
    ANX: { subscriptionLoginClicked() {}, subscriptionTerminalOpened() {}, subscriptionLoginSucceeded() {} },
    BR: {
      subscriptionStatus: (cli) => Promise.resolve({ ok: true, status: { cli, installed: true, binPath: '/usr/local/bin/' + cli, signedIn: false } }),
      subscriptionLogin: () => { logins.push(1); return Promise.resolve({ ok: true, terminal: 'terminal_app' }); },
      chatgptOauthStatus: () => Promise.resolve(remote
        ? { ok: true, signedIn: false, plan: null, supported: true, remote: true }
        : { ok: true, signedIn: false, plan: null, supported: true }),
    },
  });
  runInContext(oauthStep + '\n'
    + slice('const KIND_ROWS = [', '];') + '];'
    + slice('function wizService(row)', '\n') + '\n'
    + slice('const WIZ_BILLING = new Map();', 'async function wizSubscriptionStep(k)')
    + ';this.rows = KIND_ROWS; this.lines = wizSubscriptionLines; this.needsLogin = wizSubNeedsLogin; this.ready = wizSubReady;'
    + 'this.login = wizSubLogin; this.entry = wizSubscriptionEntry;', ctx);
  return { ctx, logins };
}

for (const [i, cli, cmd] of [[3, 'claude', 'claude'], [4, 'codex', 'codex login']]) {
  test(`${cli} on a remote agent: no Terminal sign-in, the line names ${cmd} on that computer`, async () => {
    const { ctx, logins } = load(true);
    const k = ctx.rows[i];
    ctx.WIZ.row = k;
    ctx.lines(k); await tick(); await tick();
    assert.equal(ctx.needsLogin(k), false, 'the main button is not Sign in');
    assert.equal(ctx.ready(k), true, 'this computer\'s CLI does not hold the step');
    const lines = plain(ctx.lines(k));
    assert.match(lines[0].text, /connected to an agent on another computer/);
    assert.match(lines[0].text, /On that computer, run the command below/);
    assert.doesNotMatch(lines.map((l) => l.text).join(' '), /Terminal window opens|did not open/);
    assert.doesNotMatch(lines.map((l) => l.text).join(' '), /—/);
    assert.deepEqual(lines.filter((l) => l.code).map((l) => [l.text, l.copy]), [[cmd, true]]);
    assert.equal(lines.length, 2, 'nothing about this computer\'s CLI follows the line');
    await ctx.login(k);
    assert.equal(logins.length, 0, 'nothing is opened on this computer');
    assert.equal(ctx.entry(k).subscriptionCli.binPath, undefined, 'this computer\'s path is not saved');
  });
}

test('on this computer the step is as before: Sign in opens the Terminal', async () => {
  const { ctx, logins } = load(false);
  const k = ctx.rows[4];
  ctx.WIZ.row = k;
  ctx.lines(k); await tick(); await tick();
  assert.equal(ctx.needsLogin(k), true);
  assert.match(plain(ctx.lines(k))[1].text, /A Terminal window opens/);
  assert.equal(ctx.entry(k).subscriptionCli.binPath, '/usr/local/bin/codex');
  await ctx.login(k);
  assert.equal(logins.length, 1);
});
