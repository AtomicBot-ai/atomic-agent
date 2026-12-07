// ATO-3981: with a project's own model (ATO-1148), the composer's provider
// and model chips show that pin, and every turn sends it. Picking a provider
// used to switch only the global one, so the chip and the turns stayed on the
// pin; and the model rows after the switch were labelled with the old
// provider, so a click stored the old provider with the new one's model.
// Now: a provider picked moves the pin (or drops it), the rows carry the
// provider whose list is loaded, and main refuses a model stored under a
// provider whose list it did not come from.
//
// renderer.js is read as text and the switcher's functions run in a vm
// context over the real renderer/project-model.js; main's check is the built
// out/main/project-model.js. Run: npm run build && npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../out/main/project-model.js');
const R = require('../renderer/project-model.js');
const source = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');

function fn(name) {
  let at = source.indexOf('\nfunction ' + name + '(');
  if (at < 0) at = source.indexOf('\nasync function ' + name + '(');
  assert.ok(at >= 0, name + ' is a top-level function in renderer.js');
  return source.slice(at + 1, source.indexOf('\n}\n', at) + 2);
}

const providers = [
  { id: 'local-llama', kind: 'llama-server', url: 'http://127.0.0.1:19091' },
  { id: 'openrouter', kind: 'openrouter', defaultChatModel: 'deepseek/deepseek-v4.1-flash' },
  { id: 'aimlapi', kind: 'aimlapi', defaultChatModel: 'openai/gpt-5-mini-2025-08-07' },
  { id: 'groq', kind: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1' },
];

async function switcher({ pin = { providerId: 'openrouter', model: 'deepseek/deepseek-v4.1-flash' }, readyIds = ['openrouter', 'aimlapi', 'groq'] } = {}) {
  let folders = pin ? { '/work/site': pin } : {};
  const calls = [];
  // main's app:setProjectModel, reduced to what this checks: the mismatch refusal, then the write.
  const BR = {
    setProjectModel: async (dir, pick) => {
      calls.push([dir, pick]);
      const refused = pick ? P.projectPickMismatch(pick.providerId, pick.listedFor) : null;
      if (refused) return { ok: false, error: refused };
      folders = Object.assign({}, folders);
      if (pick) folders[dir] = { providerId: pick.providerId, model: pick.model };
      else delete folders[dir];
      return { ok: true, folders };
    },
  };
  const ProjectModels = R.createProjectModels({ win: false });
  await ProjectModels.load({ projectModels: async () => ({ ok: true, remote: false, folders }) });
  ProjectModels.noteChatFolder('chat-1', '/work/site');
  const c = vm.createContext({
    BR, ProjectModels, projectCloudEntry: R.projectCloudEntry,
    S: { agentSession: 'chat-1', log: [] },
    SWX: { want: null },
    SEL: { kind: 'provider', cursor: 3, filter: '', models: [], modelsFor: null, open: true },
    BSW: { readyLoaded: true, readyIds },
    LIVE_CONFIG: { llm: { activeTextProvider: 'groq', providers } },
    loads: [], keys: [], toasts: [],
    liveBackend: () => 'cloud', workingDir: () => '/work/site',
    llmProviders: () => providers, llmProvider: (id) => providers.find((p) => p.id === id) || null,
    selProviders: () => providers.filter((p) => p.kind !== 'llama-server'),
    savedKeyInvalid: () => false, render: () => {}, refreshContext: () => {},
    esc: (s) => String(s), nid: () => 1, workingDirLabel: (f) => f, stampWords: (p, m) => p + '/' + m,
    modelMatches: () => true, fmtContextWindow: (n) => String(n),
  });
  vm.runInContext(
    'function closeSelector() { SEL.open = false; }\n'
    + 'function selLoadModels(id) { loads.push(id); }\n'
    + 'function bswOpenKey(id, bad) { keys.push([id, !!bad]); }\n'
    + "function toast(t, d) { toasts.push(t + ': ' + d); }\n"
    + ['selActiveProviderId', 'projectTurnModel', 'pickProjectModel', 'projectSwitcherFolder', 'pickProjectProvider', 'selCloudListProvider', 'selModelRowListedFor', 'selCloudRows'].map(fn).join('')
    + 'Object.assign(globalThis, {selActiveProviderId, projectTurnModel, pickProjectModel, pickProjectProvider, selCloudListProvider, selModelRowListedFor, selCloudRows});', c);
  return { c, calls, folders: () => folders };
}

test('a provider picked with a project model active moves the pin: the chip and the next turn are that provider', async () => {
  const { c } = await switcher();
  assert.equal(c.selActiveProviderId(), 'openrouter');
  assert.equal(await c.pickProjectProvider('aimlapi'), true);
  // What BR.chat sends as provider_id / provider_model on the next turn.
  assert.deepEqual(JSON.parse(JSON.stringify(c.projectTurnModel('chat-1'))), { providerId: 'aimlapi', model: 'openai/gpt-5-mini-2025-08-07' });
  assert.equal(c.selActiveProviderId(), 'aimlapi');
  // Its model list is the next step, as on the global pick.
  assert.equal(c.SEL.kind, 'model');
  assert.equal(c.SEL.open, true);
  assert.deepEqual([...c.loads], ['aimlapi']);
});

test('a provider with no model yet drops the pin, so the global pick is what the chip and the turn use', async () => {
  const { c, folders } = await switcher();
  assert.equal(await c.pickProjectProvider('groq'), false);
  assert.deepEqual(folders(), {});
  assert.equal(c.projectTurnModel('chat-1'), null);
  assert.equal(c.selActiveProviderId(), 'groq');
});

test('without a project model the provider pick stays the global one, and nothing is written', async () => {
  const { c, calls } = await switcher({ pin: null });
  assert.equal(await c.pickProjectProvider('aimlapi'), false);
  assert.equal(calls.length, 0);
});

test('a provider with no key opens its key window and the pin stays', async () => {
  const { c, calls } = await switcher({ readyIds: ['openrouter'] });
  assert.equal(await c.pickProjectProvider('aimlapi'), true);
  assert.deepEqual(JSON.parse(JSON.stringify([...c.keys])), [['aimlapi', false]]);
  assert.equal(calls.length, 0);
  assert.equal(c.selActiveProviderId(), 'openrouter');
});

test('model rows after a provider switch carry the provider whose list is loaded, and a click stores that pair', async () => {
  const { c, folders } = await switcher();
  c.SEL.models = [{ id: 'deepseek-chat-v4' }];
  c.SEL.modelsFor = 'aimlapi';   // the new provider's list landed; the pin still says openrouter
  assert.equal(c.selActiveProviderId(), 'openrouter');
  const pid = c.selCloudListProvider();
  assert.equal(pid, 'aimlapi');
  const [row] = c.selCloudRows(pid, c.SEL.models, null);
  assert.equal(row.provider, 'aimlapi');
  assert.equal(await c.pickProjectModel(row.provider, row.id, { listedFor: row.provider }), true);
  assert.deepEqual(folders()['/work/site'], { providerId: 'aimlapi', model: 'deepseek-chat-v4' });
});

test('a list for a provider that is not configured falls back to the chip\'s provider', async () => {
  const { c } = await switcher();
  c.SEL.modelsFor = 'gone';
  assert.equal(c.selCloudListProvider(), 'openrouter');
  c.SEL.modelsFor = null;
  assert.equal(c.selCloudListProvider(), 'openrouter');
});

test('main refuses a model from one provider\'s list stored under another', async () => {
  assert.match(P.projectPickMismatch('openrouter', 'aimlapi'), /aimlapi's list, not openrouter's/);
  assert.equal(P.projectPickMismatch('aimlapi', 'aimlapi'), null);
  assert.equal(P.projectPickMismatch('openrouter', undefined), null);   // Edit project's own picker says nothing: not refused
  const { c, folders, calls } = await switcher();
  assert.equal(await c.pickProjectModel('openrouter', 'deepseek-chat-v4', { listedFor: 'aimlapi' }), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(folders()['/work/site'], { providerId: 'openrouter', model: 'deepseek/deepseek-v4.1-flash' });   // unchanged
  assert.equal(c.toasts.length, 1);
});

test('the switcher\'s provider row asks the project first, and a model row says whose list it came from', () => {
  const at = source.indexOf("if (row.type === 'provider') {");
  assert.ok(at >= 0);
  const branch = source.slice(at, source.indexOf("if (row.type === 'cloudModel')", at));
  const project = branch.indexOf('pickProjectProvider(row.id)');
  assert.ok(project >= 0 && project < branch.indexOf('SWXBR.activateProvider'), 'the pin moves before any global switch');
  assert.match(source, /pickProjectModel\(pid, row\.id, \{listedFor: selModelRowListedFor\(row\)\}\)/);
  assert.match(source, /if \(g\.id !== current\) r\.listedFor = g\.id;/);
  assert.match(source, /const pid = selCloudListProvider\(\);/);
  assert.match(readFileSync(new URL('../preload/preload.ts', import.meta.url), 'utf8'), /listedFor: pick\?\.listedFor \?\? null/);
  assert.match(readFileSync(new URL('../main/main.ts', import.meta.url), 'utf8'), /projectPickMismatch\(providerId, listedFor\)/);
});

// Review round 1 (F4): clicking the provider that is already pinned only opens its list.
test('the pinned provider picked again keeps the project\'s model and opens its model list', async () => {
  const { c, calls } = await switcher({ pin: { providerId: 'openrouter', model: 'anthropic/claude-x' } });
  assert.equal(await c.pickProjectProvider('openrouter'), true);
  assert.equal(calls.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(c.projectTurnModel('chat-1'))), { providerId: 'openrouter', model: 'anthropic/claude-x' });
  assert.equal(c.SEL.kind, 'model');
  assert.deepEqual([...c.loads], ['openrouter']);
});

// Review round 1 (F5): a model row's list owner is read when it is clicked, not when it was drawn.
test('a model row drawn from a list since replaced is refused, and the pin stays', async () => {
  const { c, folders } = await switcher();
  c.SEL.modelsFor = 'openrouter';
  c.SEL.models = [{ id: 'deepseek-chat-v4' }];
  const [row] = c.selCloudRows(c.selCloudListProvider(), c.SEL.models, null);
  assert.equal(row.provider, 'openrouter');
  c.SEL.modelsFor = 'aimlapi';   // another provider's list landed before the click
  assert.equal(c.selModelRowListedFor(row), 'aimlapi');
  assert.equal(await c.pickProjectModel(row.provider, row.id, { listedFor: c.selModelRowListedFor(row) }), true);
  assert.deepEqual(folders()['/work/site'], { providerId: 'openrouter', model: 'deepseek/deepseek-v4.1-flash' });
  assert.equal(c.toasts.length, 1);
});

test('a row from another provider\'s group says that provider, whatever list is loaded', async () => {
  const { c, folders } = await switcher();
  c.SEL.modelsFor = 'openrouter';
  const row = Object.assign(c.selCloudRows('aimlapi', [{ id: 'gpt-x' }], null)[0], { group: 'aimlapi', listedFor: 'aimlapi' });
  assert.equal(c.selModelRowListedFor(row), 'aimlapi');
  assert.equal(await c.pickProjectModel(row.provider, row.id, { listedFor: c.selModelRowListedFor(row) }), true);
  assert.deepEqual(folders()['/work/site'], { providerId: 'aimlapi', model: 'gpt-x' });
});

test('renderer.js never redeclares the folder picker of chat-projects.js (a later classic script wins)', () => {
  const renderer = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(renderer, /function projectPickFolder\b/, 'New project and Change folder… would stop opening the folder dialog');
});
