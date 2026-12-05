import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

// ATO-3935: a running turn's finished steps fold into one line, like Claude;
// reasoning rows between calls no longer break a fold.

const require = createRequire(import.meta.url);
const {stepKindsLabel, toolRunOf, liveFoldOf, turnFoldsWithLive} = require('../renderer/live-fold.js');
const {turnFoldsOf, turnSumLabel} = require('../renderer/turn-summary.js');
const {quietToolFailures} = require('../renderer/tool-failures.js');

const user = (id) => ({id, k: 'user', text: 'q'});
const reply = (id, text = '') => ({id, k: 'assistant', text});
const reason = (id) => ({id, k: 'reason', text: 'thinking', open: false});
const sh = (id, ok = true, extra) => Object.assign({id, k: 'tool', name: 'os.shell.run', ok}, extra);
const call = (id, name, ok = true, extra) => Object.assign({id, k: 'tool', name, ok}, extra);

/* ---------------- the summary by kind ---------------- */

test('the calls by kind, in the order each kind first ran', () => {
  const names = ['os.shell.run', 'os.fs.edit', 'os.shell.run', 'os.web.search', 'os.shell.run', 'os.fs.patch',
    'os.shell.run', 'os.shell.run', 'verify.run'];
  assert.equal(stepKindsLabel(names), 'Ran 6 commands, edited 2 files, searched the web');
  assert.equal(stepKindsLabel(['os.web.search', 'os.web.search']), 'Searched the web 2 times');
  assert.equal(stepKindsLabel(['os.fs.read']), 'Read 1 file');
  assert.equal(stepKindsLabel(['os.fs.grep', 'os.fs.glob']), 'Searched for 2 patterns');
});

test('past three kinds, "and N more"; unknown tools are "other"', () => {
  assert.equal(stepKindsLabel(['os.shell.run', 'os.fs.read', 'os.fs.write', 'os.fs.list', 'os.fs.list']),
    'Ran 1 command, read 1 file, wrote 1 file, and 2 more');
  assert.equal(stepKindsLabel(['os.shell.run', 'mcp.x.y']), 'Ran 1 command, used 1 other tool');
  assert.equal(stepKindsLabel(['mcp.x.y', 'memory.notes.store']), 'Used 2 tools');
  assert.equal(stepKindsLabel([]), '');
});

test('a finished turn\'s line reads the same way', () => {
  const log = [user('u'), sh('a'), reason('ra'), call('b', 'os.fs.edit'), reply('r', 'Done')];
  assert.equal(turnSumLabel(turnFoldsOf(log, {}).get(1)), 'Ran 1 command, edited 1 file');
  // Without the names (an older caller), the old words.
  assert.equal(turnSumLabel({tools: 2, reasons: 0}), 'Used 2 tools');
});

/* ---------------- reasoning rows do not break a same-tool run ---------------- */

test('a reasoning row between two calls of one tool is inside the run', () => {
  const log = [sh('a'), reason('ra'), sh('b'), reason('rb'), sh('c'), reason('rc')];
  const r = toolRunOf(log, 0, true);
  assert.deepEqual(r.tools.map((m) => m.id), ['a', 'b', 'c']);
  assert.equal(r.end, 4, 'the run ends at its last call, not at the thought after it');
  // Always show steps: a thought stays a row and ends the run, as before.
  assert.deepEqual(toolRunOf(log, 0, false).tools.map((m) => m.id), ['a']);
  // Another tool ends it; so does a row folded away.
  assert.deepEqual(toolRunOf([sh('a'), call('x', 'os.fs.read'), sh('b')], 0, true).tools.map((m) => m.id), ['a']);
  assert.deepEqual(toolRunOf(log, 0, true, (x) => x === 2).tools.map((m) => m.id), ['a']);
});

/* ---------------- the running turn folds ---------------- */

test('the running turn: finished steps fold, the step still going stays a row', () => {
  const log = [user('u'), reason('ra'), sh('a'), reason('rb'), call('b', 'os.fs.edit'), reason('rc'), sh('c', null), reply('r')];
  assert.equal(turnFoldsOf(log, {runningId: 'r'}).size, 0, 'ATO-464 alone leaves a running turn as rows');
  const f = liveFoldOf(log, {runningId: 'r'});
  assert.ok(f && f.live);
  assert.deepEqual(f.rows, [1, 2, 3, 4, 5]);
  assert.equal(f.replyId, 'r', 'keyed by the streaming reply: an opened group stays open when the turn ends');
  assert.equal(turnSumLabel(f), 'Ran 1 command, edited 1 file');
  // When it ends, the turn folds as a finished one under the same key.
  log[6].ok = true;
  assert.equal(turnFoldsOf(log, {}).get(1).replyId, f.replyId);
});

test('the reasoning row still streaming stays a row', () => {
  const log = [user('u'), sh('a'), sh('b'), reason('ra'), reply('r')];
  const f = liveFoldOf(log, {runningId: 'r', runningOf: (m) => m.id === 'ra'});
  assert.deepEqual(f.rows, [1, 2]);
});

test('a failure not moved past and an approval waiting stay out of the group', () => {
  const log = [user('u'), sh('a'), call('e', 'os.fs.read', false), {id: 'ap', k: 'approval', state: null}, sh('b'),
    call('q', 'os.fs.read', false), sh('c', null), reply('r')];
  const f = liveFoldOf(log, {runningId: 'r', failedOf: (m) => m.ok === false && m.id === 'e'});   // q: moved past (quiet)
  assert.deepEqual(f.rows.map((x) => log[x].id), ['a', 'b', 'q']);
});

test('nothing folds with Always show steps, with one finished step, or with no turn running', () => {
  const log = [user('u'), sh('a'), sh('b'), sh('c', null), reply('r')];
  assert.equal(liveFoldOf(log, {runningId: 'r', always: true}), null);
  assert.equal(liveFoldOf([user('u'), sh('a'), sh('b', null), reply('r')], {runningId: 'r'}), null);
  assert.equal(liveFoldOf(log, {runningId: null}), null);
  assert.equal(liveFoldOf(log, {runningId: 'nope'}), null);
  assert.equal(turnFoldsWithLive(log, {runningId: 'r', always: true}).size, 0);
  assert.equal(turnFoldsWithLive(log, {runningId: 'r'}).size, 1);
});

/* ---------------- renderer.js wiring: renderItems ---------------- */

const ts = require('typescript');
const rsrc = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
const rast = ts.createSourceFile('renderer.js', rsrc, ts.ScriptTarget.Latest, true);
const rfn = new Map(rast.statements.filter(ts.isFunctionDeclaration).map((n) => [n.name.text, n.getText(rast)]));

function wired(log, S0, always = false) {
  const c = vm.createContext({
    S: Object.assign({log, turnId: null, streamId: null, reasonId: null}, S0 || {}), OPEN_GROUPS: new Set(), TOOL_QUIET: new Set(),
    quietToolFailures, failRunHTML: (run) => '<fold ' + run.map((m) => m.id).join(',') + '>',
    toolState: (m) => (m.ok === null ? 'run' : m.ok ? 'ok' : 'err'), esc: (s) => String(s), ic: () => '', dur: () => '',
    exaKeyHost: () => null, STEPS: {always}, TURN_OPEN: new Set(), toolLine: () => '',
    turnFoldsWithLive, toolRunOf,
    turnSumHTML: (f, open) => '<sum ' + f.replyId + ':' + f.rows.map((x) => log[x].id).join(',') + (open ? ' open' : '') + '>',
    turnSumMs: () => null,
    item: (m) => '<row ' + m.id + '>', groupCard: (run) => '<group ' + run.map((m) => m.id).join(',') + '>',
    systemRun: () => '', render() {}, document: {getElementById: () => null}, $: () => null,
  });
  vm.runInContext(rfn.get('renderItems'), c);
  return c;
}

test('renderItems: calls of one tool with thoughts between them are one group line', () => {
  const log = [user('u'), sh('a'), reason('ra'), sh('b'), reason('rb'), sh('c')];
  assert.equal(wired(log).renderItems(), '<row u><group a,b,c>');
  // Opened, every call and thought is drawn in order.
  const c = wired(log); c.OPEN_GROUPS.add('a');
  assert.equal(c.renderItems(), '<row u><row a><row ra><row b><row rb><row c>');
  // Always show steps: every thought stays a row, as before.
  assert.equal(wired(log, null, true).renderItems(), '<row u><row a><row ra><row b><row rb><row c>');
});

test('renderItems: an opened run of four calls with thoughts between stays open, its tail does not regroup', () => {
  const log = [user('u'), sh('a'), reason('ra'), sh('b'), reason('rb'), sh('c'), reason('rc'), sh('d')];
  assert.equal(wired(log).renderItems(), '<row u><group a,b,c,d>');
  const c = wired(log); c.OPEN_GROUPS.add('a');
  assert.equal(c.renderItems(), '<row u><row a><row ra><row b><row rb><row c><row rc><row d>');
});

test('renderItems: a running turn is one line plus the step still going', () => {
  const log = [user('u'), reason('ra'), call('a', 'os.fs.read'), reason('rb'), sh('b'), reason('rc'), call('c', 'os.web.search', null), reply('r')];
  const S0 = {turnId: 't', streamId: 'r'};
  assert.equal(wired(log, S0).renderItems(), '<row u><sum r:ra,a,rb,b,rc><row c><row r>');
  const c = wired(log, S0); c.TURN_OPEN.add('r');
  assert.equal(c.renderItems(), '<row u><sum r:ra,a,rb,b,rc open><row ra><row a><row rb><row b><row rc><row c><row r>');
  assert.equal(wired(log, S0, true).renderItems(), '<row u><row ra><row a><row rb><row b><row rc><row c><row r>');
});

test('renderItems: a failure that needs the person and an approval waiting stay in sight', () => {
  const log = [user('u'), sh('a'), sh('b'), call('e', 'os.fs.read', false, {out: 'needs Accessibility permission'}),
    {id: 'ap', k: 'approval', state: null}, call('c', 'os.fs.write', null), reply('r')];
  assert.equal(wired(log, {turnId: 't', streamId: 'r'}).renderItems(), '<row u><sum r:a,b><row e><row ap><row c><row r>');
});

test('the window loads live-fold.js after turn-summary.js and before renderer.js', () => {
  const html = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
  const at = (s) => html.indexOf('<script src="' + s + '"></script>');
  assert.ok(at('live-fold.js') > at('turn-summary.js') && at('turn-summary.js') >= 0);
  assert.ok(at('live-fold.js') < at('renderer.js'));
});
