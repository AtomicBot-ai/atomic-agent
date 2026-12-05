// ATO-2285 (desktop part of core #2181): an own slash command's frontmatter
// `model:` picks the model for the turn the command starts, and only that
// turn. The agent resolves it in POST /api/commands/render as
// `turnModel: {provider_id, provider_model}` (or `modelRefused`); the window
// carries it on BR.chat for that message, and main lets it win over the
// project's model for that one turn.
// Run: npm run build && npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {ownCommandTurnModel, createOwnCommands} = require('../renderer/own-commands.js');

test('the render answer\'s turnModel becomes BR.chat\'s {providerId, model}', () => {
  assert.deepEqual(ownCommandTurnModel({text: 'x', turnModel: {provider_id: 'openrouter', provider_model: 'anthropic/claude-haiku-4-5'}}),
    {providerId: 'openrouter', model: 'anthropic/claude-haiku-4-5'});
  for (const data of [{text: 'x'}, {text: 'x', turnModel: {provider_id: '', provider_model: 'm'}}, {turnModel: {provider_id: 'p'}}, null]) {
    assert.equal(ownCommandTurnModel(data), null);
  }
});

test('the rendered text\'s turn runs on the command\'s model; other texts keep the current one', async () => {
  const own = createOwnCommands({read: async () => ({supported: true, ok: true, data: {commands: []}}),
    render: async (body) => body.name === 'fast'
      ? {ok: true, data: {text: 'Summarise the diff', source: 'profile', model: 'openrouter/gpt-5-mini',
          turnModel: {provider_id: 'openrouter', provider_model: 'gpt-5-mini'}}}
      : {ok: true, data: {text: 'Plain', source: 'profile'}}});
  const res = await own.run('fast', '', 's1');
  assert.deepEqual(res, {ok: true, text: 'Summarise the diff', turnModel: {providerId: 'openrouter', model: 'gpt-5-mini'}});
  assert.deepEqual(own.turnModelFor('Summarise the diff'), {providerId: 'openrouter', model: 'gpt-5-mini'});
  assert.equal(own.turnModelFor('Something I typed'), null);
  assert.deepEqual(await own.run('plain', '', 's1'), {ok: true, text: 'Plain'});
  assert.equal(own.turnModelFor('Plain'), null);
});

test('a refused model says why and the turn keeps the current model', async () => {
  const own = createOwnCommands({read: async () => ({}),
    render: async () => ({ok: true, data: {text: 'Go', source: 'profile', model: 'qwen3-8b', modelRefused: 'a local llama.cpp server serves the one model it loaded'}})});
  const res = await own.run('local', '', 's1');
  assert.equal(res.ok, true);
  assert.equal(res.modelRefused, 'a local llama.cpp server serves the one model it loaded');
  assert.equal(res.model, 'qwen3-8b');
  assert.equal(res.turnModel, undefined);
  assert.equal(own.turnModelFor('Go'), null);
});

test('the window sends it, preload passes it and main lets it win for that turn', () => {
  const renderer = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  const preload = readFileSync(new URL('../preload/preload.ts', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../main/main.ts', import.meta.url), 'utf8');
  assert.match(renderer, /BR\.chat\(\[\{role:'user', content:text\}\], session, forProject, reasoningTurnLevel\(session\), projectTurnModel\(session, forProject\), OWNCMD\.turnModelFor\(text\), chatModeForNewTurn\(\)\)/);
  assert.match(preload, /\.\.\.\(commandModel \? \{ commandModel \} : \{\}\)/);
  assert.match(main, /commandModel: commandModelRaw/);
  assert.match(main, /const turnModel = commandModel \?\? \(askedModel/);
  // Shape only: the agent already checked the pick against its own config (a remote agent included).
  const { validPick } = require('../out/main/project-model.js');
  assert.deepEqual(validPick({providerId: 'openrouter', model: 'gpt-5-mini'}), {providerId: 'openrouter', model: 'gpt-5-mini'});
  assert.equal(validPick({providerId: 'x\n', model: ''}), null);
});

test('a ready attachment chip keeps the command\'s model: the pick follows the composed text', async () => {
  const own = createOwnCommands({read: async () => ({}),
    render: async () => ({ok: true, data: {text: 'Summarise the diff', source: 'profile',
      turnModel: {provider_id: 'openrouter', provider_model: 'gpt-5-mini'}}})});
  await own.run('fast', '', 's1');
  const composed = 'Summarise the diff\n\n[attachments]\n- /tmp/a.png (image/png, 1 KB)';
  own.rekeyTurnModel('Summarise the diff', composed);
  assert.deepEqual(own.turnModelFor(composed), {providerId: 'openrouter', model: 'gpt-5-mini'});
  assert.equal(own.turnModelFor('Summarise the diff'), null);
  own.rekeyTurnModel('Never rendered', 'x');
  assert.equal(own.turnModelFor('x'), null);
  const renderer = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  // ATO-4206 wraps the typed words in qrComposeMessage first (quotes from a reply); the rekey line is the same.
  assert.match(renderer, /const text = withFiles \? attComposeMessage\((?:typeof qrComposeMessage === 'function' \? qrComposeMessage\(typed\) : typed|typed)\) : typed;\n  if \(typeof preparedSkillText === 'string' && text !== typed && typeof OWNCMD !== 'undefined'\) OWNCMD\.rekeyTurnModel\(typed, text\);/);
});
