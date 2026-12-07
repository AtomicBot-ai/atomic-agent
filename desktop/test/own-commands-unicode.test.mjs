// Own commands named in any script (`~/.claude/commands/дописать.md`), as Claude Code allows,
// reach the desktop / menu and run from the composer (renderer/own-commands.js).
// Run: npm run build && npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {ownCommandSlashRows, ownCommandResolve} = require('../renderer/own-commands.js');

const BUILTINS = [['help', 'Show commands', '']];

test('lists own commands whose names are not Latin', () => {
  const rows = ownCommandSlashRows([
    {name: 'дописать', command: 'дописать', description: 'Дописать факты', source: 'claude'},
    {name: 'статья', command: 'статья', description: 'Написать статью', source: 'claude', argumentHint: '<тема>'},
    {name: 'блог:черновик', command: 'блог:черновик', description: 'Черновик', source: 'profile'},
    {name: 'review', command: 'review', description: 'Review', source: 'profile'},
  ], BUILTINS, []);
  assert.deepEqual(rows.map(r => [r[0], r[2]]), [['дописать', '~/.claude'], ['статья', '<тема>'], ['блог:черновик', 'profile'], ['review', 'profile']]);
});

test('still drops rows the agent would never send', () => {
  const rows = ownCommandSlashRows([
    {name: '😀', command: '😀', description: '', source: 'profile'},
    {name: 'bad name', command: 'x', description: '', source: 'profile'},
    {name: 'Дописать', command: 'x', description: 'not lower-cased', source: 'profile'},
    {name: 'ёлка'.normalize('NFD'), command: 'x', description: 'not composed', source: 'profile'},
    {name: '-dash', command: 'x', description: '', source: 'profile'},
    {name: 'a::b', command: 'x', description: '', source: 'profile'},
  ], BUILTINS, []);
  assert.deepEqual(rows, []);
});

test('a typed Cyrillic name finds its command in any case and composition', () => {
  const rows = ownCommandSlashRows([{name: 'ёлка', command: 'ёлка', description: '', source: 'claude'},
    {name: 'дописать', command: 'дописать', description: '', source: 'claude'}], BUILTINS, []);
  assert.equal(ownCommandResolve(rows, 'Дописать'), 'дописать');
  assert.equal(ownCommandResolve(rows, 'ЁЛКА'.normalize('NFD')), 'ёлка');
  assert.equal(ownCommandResolve(rows, 'статья'), null);
});

test('the / menu filter compares the typed word composed', () => {
  const renderer = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  assert.match(renderer, /const q = S\.draft\.replace\(\/\^\\\/\/, ''\)\.normalize\('NFC'\)\.toLowerCase\(\)/);
});
