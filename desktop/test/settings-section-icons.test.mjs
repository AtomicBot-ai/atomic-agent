// Settings › My apps showed no icon: its section asked for 'window', and the
// renderer's glyph table (P) had no such name, so ic() drew an empty SVG.
// Every Settings section must name a glyph that exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
const ast = ts.createSourceFile('renderer.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

/** The top-level `const NAME = ...` statement of renderer.js. */
function constText(name) {
  for (const n of ast.statements) {
    if (!ts.isVariableStatement(n)) continue;
    if (n.declarationList.declarations.some((d) => d.name.getText(ast) === name)) return n.getText(ast);
  }
  throw new Error('no const ' + name);
}

/** The glyph names: P's literal keys plus every top-level `P.name = ...`. */
function glyphNames() {
  const names = new Set(Object.keys(vm.runInContext(constText('P') + '; P', vm.createContext({}))));
  for (const n of ast.statements) {
    if (!ts.isExpressionStatement(n) || !ts.isBinaryExpression(n.expression)) continue;
    const left = n.expression.left;
    if (ts.isPropertyAccessExpression(left) && left.expression.getText(ast) === 'P') names.add(left.name.text);
  }
  return names;
}

test('every Settings section names a glyph that exists', () => {
  const sections = vm.runInContext(constText('SETTINGS_SECTIONS') + '; SETTINGS_SECTIONS', vm.createContext({}));
  const glyphs = glyphNames();
  const missing = sections.filter(([, , icon]) => !glyphs.has(icon)).map(([id, , icon]) => id + ' -> ' + icon);
  // The sections come from a vm context, so compare plain text rather than arrays of two realms.
  assert.equal(missing.join(', '), '');
});

test('My apps has its own glyph', () => {
  assert.ok(glyphNames().has('window'));
});
