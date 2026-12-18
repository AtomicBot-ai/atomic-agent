// ATO-3943: the composer's control row in a narrow chat column (Files panel
// open, Goal mode, "Bypass", a long model name, a cost). Nothing leaves the
// frame; the chips give way in a fixed order, read here from
// renderer/css/composer-fit.css, and every label that goes is a `.cval` the
// chip markup really carries. The Goal form's notice is a line of its own.
// Run: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const src = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const css = src('../renderer/css/composer-fit.css').replace(/\/\*[\s\S]*?\*\//g, '');

/** [{max, body}] for each `@container cfoot (max-width:Npx){…}`, widest first as written. */
function steps(text) {
  const out = [];
  const re = /@container\s+cfoot\s*\(max-width:\s*(\d+)px\)\s*\{/g;
  let m;
  while ((m = re.exec(text))) {
    let depth = 1;
    let i = re.lastIndex;
    for (; i < text.length && depth; i++) depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
    out.push({max: Number(m[1]), body: text.slice(re.lastIndex, i - 1)});
  }
  return out;
}
/** The selectors of the rules in a block that set display:none. */
function hidden(body) {
  const sel = [];
  for (const r of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (/display\s*:\s*none/.test(r[2])) sel.push(...r[1].split(',').map((s) => s.trim()));
  return sel;
}
/** The width at which `selector` (exact) is hidden, or null. */
function hidesAt(list, selector) {
  const s = list.find((x) => hidden(x.body).includes(selector));
  return s ? s.max : null;
}

const ALL = steps(css);

test('the row is a size container and the steps narrow monotonically', () => {
  assert.match(css, /\.cfoot\s*\{\s*container\s*:\s*cfoot\s*\/\s*inline-size\s*\}/);
  assert.ok(ALL.length >= 5, 'five steps');
  for (let i = 1; i < ALL.length; i++) assert.ok(ALL[i].max < ALL[i - 1].max, 'steps are written widest first');
});

test('the chips give way in the fixed order: cost, labels, reasoning, permission label, model name', () => {
  const cost = hidesAt(ALL, '.cfoot .usagechip');
  const where = hidesAt(ALL, '.cfoot .cchip.modechip > .cval');
  const provider = hidesAt(ALL, '.cfoot .cchip.providerchip > .cval');
  const mode = hidesAt(ALL, '.cfoot .cchip.cmodepick > .cval');
  const reasoning = hidesAt(ALL, '.cfoot .cchip.reasonchip > .cval');
  const permission = hidesAt(ALL, '.cfoot .cchip.cmodechip > .cval');
  const model = hidesAt(ALL, '.cfoot .cchip.modelchip > .cval');
  for (const [name, w] of Object.entries({cost, where, provider, mode, reasoning, permission, model})) assert.equal(typeof w, 'number', name + ' has a step');
  assert.ok(cost > where && where === provider && provider === mode, 'the cost chip goes first, then Where / Provider / Mode together');
  assert.ok(mode > reasoning && reasoning > permission && permission > model, 'reasoning, then the permission label, the model name last');
});

test('the permission chip keeps its shield and never shrinks; only labels and chevrons go', () => {
  for (const s of ALL) {
    for (const sel of hidden(s.body)) {
      assert.ok(/ > \.cval$| > svg\.chev$|^\.cfoot \.usagechip$/.test(sel), sel + ' hides a whole chip or its icon');
    }
  }
  assert.match(css, /\.cfoot \.cchip\.cmodechip,\.cfoot \.cchip\.fzswap\{flex:none\}/);
  // The chips that give way shrink to an icon, never below, and keep their icon whole.
  assert.match(css, /\.cfoot \.cchip > svg,\.cfoot \.cchip > \.logo,\.cfoot \.cchip > \.tk-ico\{flex:none\}/);
  assert.match(css, /flex:0 1 auto;min-width:30px;overflow:hidden/);
  // The model name truncates with an ellipsis (composer.css) and keeps a few letters until its step.
  assert.match(src('../renderer/css/composer.css'), /\.cfoot \.cval\{min-width:0;overflow:hidden;text-overflow:ellipsis\}/);
  assert.match(css, /\.cfoot \.cchip\.modelchip \.cval\{min-width:5ch\}/);
});

test('every chip that goes icon-only carries its label in a .cval and a tooltip that names it', () => {
  const r = src('../renderer/renderer.js');
  const chip = (fn) => { const at = r.indexOf('function ' + fn + '('); assert.ok(at >= 0, fn); return r.slice(at, r.indexOf('\n}\n', at)); };
  // The permission chip (Ask first / Plan / Auto / Bypass): the word was bare text before ATO-3943.
  assert.match(chip('codingModeChip'), /ic\('shield'\) \+ '<span class="cval">' \+ esc\(look\.word\) \+ '<\/span>'/);
  assert.match(chip('codingModeChip'), /title="' \+ esc\(title\)/);
  assert.match(chip('routeChipsHtml'), /cchip modechip[\s\S]*title="Where it runs[\s\S]*<span class="cval">/);
  assert.match(chip('routeChipsHtml'), /cchip providerchip[\s\S]*title="[\s\S]*<span class="cval">/);
  assert.match(chip('modelChipHtml'), /title="' \+ esc\(tip\)[\s\S]*<span class="cval">/);
  assert.match(src('../renderer/reasoning-switch.js'), /cchip reasonchip[\s\S]*title="' \+ esc\(tip\)[\s\S]*<span class="cval">/);
  assert.match(src('../renderer/composer-engines.js'), /cchip providerchip enginechip[\s\S]*title="[\s\S]*<span class="cval">/);
  const M = require('../renderer/composer-mode.js');
  const html = M.cmodePickChipHTML({esc: (s) => String(s), ic: (n) => '<svg data-i="' + n + '"></svg>'});
  assert.match(html, /^<button class="cchip cmodepick[^"]*"[^>]* title="Mode: [^"]+"[^>]*><svg data-i="[^"]+"><\/svg><span class="cval">[^<]+<\/span><svg data-i="chevD"><\/svg><\/button>$/);
});

test('the window loads the row\'s fit rules after composer.css', () => {
  const html = src('../renderer/index.html');
  const a = html.indexOf('href="css/composer.css"');
  const b = html.indexOf('href="css/composer-fit.css"');
  assert.ok(a > 0 && b > a, 'composer-fit.css comes after composer.css, so its equal-specificity rules win');
});

test('the Goal form\'s notice is a full-width line above the buttons, not squeezed between them', () => {
  const G = require('../renderer/goal-card.js');
  Object.assign(G.GOAL_FORM, {open: true, text: 'ship it', rounds: '', error: 'Wait for the reply to finish, then start the goal.', busy: false});
  const html = G.goalFormHTML({esc: (s) => String(s), ic: (n) => '<svg data-ic="' + n + '"></svg>'});
  const err = html.indexOf('class="gf-err"');
  const row = html.indexOf('class="gf-row"');
  assert.ok(err > 0 && row > err, 'the notice comes before the Rounds / Cancel / Start goal row');
  const rowHtml = html.slice(row);
  assert.ok(!rowHtml.includes('gf-err'), 'the button row holds no notice');
  assert.match(html, /<p class="gf-err" role="alert">Wait for the reply to finish, then start the goal\.<\/p>/);
  Object.assign(G.GOAL_FORM, {error: ''});
  assert.ok(!G.goalFormHTML({esc: String, ic: () => ''}).includes('gf-err'));
  Object.assign(G.GOAL_FORM, {open: false, text: '', rounds: '', error: ''});
  // A block of its own in the column the form already is (goal-card.css), wrapping instead of overflowing.
  assert.match(src('../renderer/css/goal-card.css'), /\.gf-err\{margin:0;[^}]*overflow-wrap:anywhere\}/);
});

test('the screenshot suite shoots the narrow composer and the Goal notice (test/visual/screens-composer.mjs)', async () => {
  const { SCREENS } = await import('./visual/screens.mjs');
  const C = await import('./visual/screens-composer.mjs');
  const ids = SCREENS.map((s) => s.id);
  for (const id of ['composer-narrow-files', 'composer-files', 'goal-notice-narrow']) assert.ok(ids.includes(id), id);
  // The narrowest window the app allows (main/main.ts BrowserWindow minWidth).
  assert.match(src('../main/main.ts'), new RegExp('minWidth: ' + C.NARROW_WINDOW.width + ','));
  const both = C.composerStateExpr({ files: true, notice: true });
  for (const bit of ["mode: 'bypass'", C.LONG_MODEL, 'costUsd: 0.15', 'filePreviewShowList()', C.GOAL_NOTICE]) assert.ok(both.includes(bit), bit);
  const plain = C.composerStateExpr({ files: false, notice: false });
  assert.ok(!plain.includes('filePreviewShowList()') && !plain.includes(C.GOAL_NOTICE));
  assert.equal(C.GOAL_NOTICE, src('../renderer/goal-actions.js').match(/fail\('(Wait for the reply[^']+)'\)/)[1]);
});
