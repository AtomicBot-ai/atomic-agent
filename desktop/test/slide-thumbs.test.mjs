// ATO-2444: a deck's slides as thumbnails under its os.fs.write_pptx card (renderer/slide-thumbs.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const T = require('../renderer/slide-thumbs.js');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const frame = (slide) => ({object: 'atomic.tool_update', tool: 'os.fs.write_pptx', fraction: 0.5, label: 'x', slide});
const base = {index: 0, count: 3, layout: 'bullets', title: 'Goals', bullets: ['Ship', '  Beta'], moved: 0, theme: 'dark'};

test('a frame\'s slide is read only when its shape is whole; an older agent sends none', () => {
  assert.deepEqual(T.slideOfUpdate(frame(base)), {index: 0, count: 3, title: 'Goals', layout: 'bullets', subtitle: '', bullets: ['Ship', '  Beta'], visual: '', moved: 0, theme: 'dark', accent: ''});
  assert.equal(T.slideOfUpdate({tool: 'video.generate', fraction: 0.4}), null);
  assert.equal(T.slideOfUpdate(frame({...base, index: 3})), null, 'index past the count');
  assert.equal(T.slideOfUpdate(frame({...base, title: ''})), null);
  assert.equal(T.slideOfUpdate(frame({...base, theme: 'neon'})).theme, 'light');
  assert.equal(T.slideOfUpdate(frame({...base, layout: 'x" onclick="y'})).layout, 'bullets');
  assert.equal(T.slideOfUpdate(frame({...base, accent: 'red;background:url(x)'})).accent, '');
  assert.equal(T.slideOfUpdate(frame({...base, accent: '2F6FEB'})).accent, '#2F6FEB');
});

test('the card keeps each slide by index and draws a strip of them, escaped', () => {
  const card = {k: 'tool', name: 'os.fs.write_pptx', ok: null};
  assert.equal(T.slideThumbsHTML(card, esc), '', 'nothing before the first slide');
  assert.equal(T.slideThumbsAdd(card, {tool: 'video.generate'}), false);
  T.slideThumbsAdd(card, frame({...base, index: 1, title: '<b>Plan</b>', layout: 'timeline', bullets: ['2024: Build', '2025: Ship']}));
  T.slideThumbsAdd(card, frame({...base, index: 0, layout: 'title', subtitle: 'Team'}));
  let html = T.slideThumbsHTML(card, esc);
  assert.match(html, /Laid out 2 of 3 slides/);
  assert.equal((html.match(/class="st-thumb /g) || []).length, 2);
  assert.ok(html.indexOf('st-title') < html.indexOf('st-timeline'), 'in slide order');
  assert.ok(html.includes('&lt;b&gt;Plan&lt;/b&gt;') && !html.includes('<b>Plan'));
  assert.match(html, /--st-bg:#111827/);
  T.slideThumbsAdd(card, frame({...base, index: 2, layout: 'chart', visual: 'chart', moved: 2}));
  card.ok = true;
  html = T.slideThumbsHTML(card, esc);
  assert.match(html, /<div class="st-head tnum" role="status">3 slides<\/div>/);
  assert.match(html, /<div class="st-visual">Chart<\/div>/);
  assert.match(html, /2 points moved to the speaker notes/);
  card.ok = false;
  assert.equal(T.slideThumbsHTML(card, esc), '', 'a failed or denied deck shows no strip');
});

test('a comparison draws both columns: split at its second heading, or at the middle when the frame has none', () => {
  const cols = (bullets) => {
    const card = {k: 'tool', name: 'os.fs.write_pptx', ok: null};
    T.slideThumbsAdd(card, frame({...base, layout: 'comparison', bullets}));
    const m = /<div class="st-row st-cols"><div>(.*?)<\/div><div>(.*?)<\/div><\/div>/.exec(T.slideThumbsHTML(card, esc));
    return m && [m[1], m[2]];
  };
  const [l1, r1] = cols(['Before', '  a', '  b', 'After', '  f']);
  assert.match(l1, /Before/);
  assert.match(r1, /After/);
  const [l2, r2] = cols(['Before', '  a', '  b', '  c', '  d', '  e']);
  assert.match(l2, /Before/);
  assert.notEqual(r2, '', 'the second column is not empty');
});

test('the renderer keeps a tool_update\'s slide and draws the strip on the card; the page loads it first', () => {
  const src = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  const from = src.indexOf("if (ev.kind === 'tool_update') {");
  const update = src.slice(from, src.indexOf("if (ev.kind === 'delta') {", from));
  assert.match(update, /if \(typeof slideThumbsAdd === 'function'\) slideThumbsAdd\(card, ev\.payload\);/);
  assert.match(src, /\+ \(running && !m\.slides \? toolProgressHTML\(m, esc\) : ''\)/);
  assert.match(src, /\+ \(typeof slideThumbsHTML === 'function' \? slideThumbsHTML\(m, esc\) : ''\)/);
  const html = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
  const at = html.indexOf('src="slide-thumbs.js"');
  assert.ok(at > 0 && at < html.indexOf('src="renderer.js"'));
  assert.ok(html.includes('href="css/slide-thumbs.css"'));
});

// ATO-3039: a reopened chat has no tool_update, only the call's stored arguments.
const deck = {path: '/tmp/q3.pptx', theme: 'Dark', accentColor: '#2f6feb', slides: [
  {title: 'Q3 review', subtitle: 'Team', layout: 'title'},
  {title: 'Revenue', chart: {type: 'column', categories: ['Jul'], series: [{name: 'A', values: [1]}]}, bullets: ['Up 12%', '  EU first']},
  {title: 'x'.repeat(300), table: [['a', 'b'], [1, 2]], layout: 'table'},
]};

test('a deck\'s stored arguments give the thumbnails its frames gave, in order', () => {
  const list = T.slideThumbsOfArgs(deck);
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((s) => [s.index, s.count, s.layout, s.visual]), [[0, 3, 'title', ''], [1, 3, 'bullets', 'chart'], [2, 3, 'table', 'table']]);
  assert.deepEqual(list[1].bullets, ['Up 12%', '  EU first']);
  assert.equal(list[2].title.length, 120, 'the same clipping as a frame');
  assert.ok(list.every((s) => s.theme === 'dark' && s.accent === '#2F6FEB' && s.moved === 0));
  assert.equal(T.slideThumbsOfArgs({slides: Array.from({length: T.SLIDE_THUMBS_MAX + 5}, () => ({title: 't'}))}).length, T.SLIDE_THUMBS_MAX);
  const card = {k: 'tool', name: 'os.fs.write_pptx', ok: true, slides: list, slideCount: 3};
  assert.match(T.slideThumbsHTML(card, esc), /role="status">3 slides<\/div>/);
});

test('arguments that are not a deck give an empty strip and never throw', () => {
  for (const bad of [undefined, null, 0, 'slides', [], {}, {slides: 'x'}, {slides: [null, 7, 'a', [], {title: 5}, {bullets: ['no title']}]},
    {slides: [{title: 'ok', layout: '<b>', bullets: 'not a list', image: null}], theme: 42, accentColor: 'red'}]) {
    const list = T.slideThumbsOfArgs(bad);
    assert.ok(Array.isArray(list), JSON.stringify(bad));
  }
  assert.deepEqual(T.slideThumbsOfArgs({slides: [null, {title: 5}]}), []);
  const [one] = T.slideThumbsOfArgs({slides: [{title: 'ok', layout: '<b>', bullets: 'not a list', image: null}], theme: 42, accentColor: 'red'});
  assert.deepEqual([one.layout, one.bullets, one.visual, one.theme, one.accent], ['bullets', [], '', 'light', '']);
});

test('sessionTurnsToLog puts the strip back on a reopened os.fs.write_pptx card, and only there', () => {
  const ts = require('typescript');
  const src = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('renderer.js', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const fn = ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name.text === 'sessionTurnsToLog');
  const c = vm.createContext({
    nid: (() => { let i = 0; return () => 'n' + (++i); })(), summariseArgs: () => '', reasonStepAt: () => 0,
    replyFilesOf: () => [], apprIsPersonAnswer: () => true, CATEGORY_LABEL: {}, autoApprovedOf: () => [],
    securityRecordsOf: () => [], revalidateChatImages() {},
  });
  vm.runInContext(readFileSync(new URL('../renderer/slide-thumbs.js', import.meta.url), 'utf8'), c);
  vm.runInContext(fn.getText(ast), c);
  const call = (tool, args) => [{kind: 'assistant_tool_call', tool, args, at: 1}, {kind: 'tool_result', tool, status: 'ok', summary: 'done'}];
  const [card] = c.sessionTurnsToLog(call('os.fs.write_pptx', deck));
  assert.equal(card.slides.length, 3);
  assert.equal(card.slideCount, 3);
  assert.equal(card.ok, true);
  for (const args of [undefined, null, 'garbage', {slides: [{}]}, {slides: 3}]) {
    const [plain] = c.sessionTurnsToLog(call('os.fs.write_pptx', args));
    assert.equal(plain.slides, undefined, JSON.stringify(args));
  }
  const [other] = c.sessionTurnsToLog(call('os.fs.write_docx', deck));
  assert.equal(other.slides, undefined, 'another tool keeps its card as it was');
});
