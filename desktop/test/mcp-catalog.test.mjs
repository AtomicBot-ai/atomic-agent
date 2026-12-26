// ATO-1131 / ATO-1133: the built-in MCP server catalog in the Add MCP server
// box. The data is a copy of src/mcp/mcp-catalog-data.ts; this file checks the
// copy's schema, that every entry goes through the box's own parser, and that
// the copy still matches the agent's data when src/ is in the checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../renderer/mcp-catalog.js');
const A = require('../renderer/mcp-smart-add.js');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;
const https = (u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };

function fill(entry) {
  let json = C.mcpCatalogJson(entry.id);
  for (const i of entry.inputs) json = json.split(i.placeholder).join(i.secret ? 'test-key-123' : '/tmp/x');
  return json;
}

test('schema: required fields, unique ids, known shelves, https links', () => {
  const shelves = new Set(C.MCP_CATALOG.shelves.map((s) => s.id));
  assert.equal(shelves.size, C.MCP_CATALOG.shelves.length);
  const ids = new Set();
  for (const e of C.MCP_CATALOG.entries) {
    assert.ok(!ids.has(e.id), 'duplicate id ' + e.id);
    ids.add(e.id);
    assert.match(e.id, NAME_RE);
    for (const k of ['title', 'description', 'homepage']) assert.ok(typeof e[k] === 'string' && e[k].trim(), e.id + ' ' + k);
    assert.ok(shelves.has(e.shelf), e.id + ' shelf');
    assert.ok(https(e.homepage), e.id + ' homepage');
    assert.ok((typeof e.server.command === 'string') !== (typeof e.server.url === 'string'), e.id + ' command xor url');
    if (e.server.url) assert.ok(https(e.server.url) && !C.mcpCatalogPlaceholders(e.server.url).length, e.id + ' url');
    const used = C.mcpCatalogPlaceholders(JSON.stringify(e.server)).sort();
    assert.deepEqual(e.inputs.map((i) => i.placeholder).sort(), used, e.id + ' inputs match placeholders');
    for (const i of e.inputs) {
      assert.ok(i.label.trim(), e.id + ' input label');
      if (i.secret) assert.ok(https(i.getUrl), e.id + ' key link');
    }
  }
  assert.equal(C.mcpCatalogList().length, C.MCP_CATALOG.entries.length);
});

test('every entry, filled in, is read by the box as JSON under its id', () => {
  for (const e of C.MCP_CATALOG.entries) {
    const json = fill(e);
    assert.equal(C.mcpCatalogUnfilled(json), null, e.id);
    const r = A.mcpParseAddInput(json, {home:'/home/someone'});
    assert.equal(r.ok, true, e.id + ': ' + r.error);
    assert.equal(r.kind, 'json');
    assert.equal(r.server.name, e.id);
    assert.equal(r.server.transport.kind, e.server.command ? 'stdio' : 'streamable_http');
  }
});

test('an unfilled pick is refused with the placeholder named', () => {
  const json = C.mcpCatalogJson('firecrawl');
  assert.ok(json.includes('"FIRECRAWL_API_KEY": "<your Firecrawl API key>"'));
  assert.equal(C.mcpCatalogUnfilled(json), 'Replace <your Firecrawl API key> with your own value first.');
  assert.equal(C.mcpCatalogJson('no-such-server'), null);
});

test('the Web & growth shelf (ATO-1133)', () => {
  assert.deepEqual(C.mcpCatalogList().filter((e) => e.shelf === 'web-growth').map((e) => e.id),
    ['tinyfish', 'exa', 'firecrawl', 'apify', 'brightdata', 'tavily', 'brave-search', 'monid']);
});

test('the catalog block: a chip per server, and the picked one says what to replace and where', () => {
  const plain = C.mcpCatalogHTML({catalogId:null}, {esc});
  for (const e of C.MCP_CATALOG.entries) assert.ok(plain.includes('data-act="mcp:catalog:' + e.id + '"'), e.id);
  assert.ok(!plain.includes('Replace'));
  const picked = C.mcpCatalogHTML({catalogId:'github'}, {esc});
  assert.ok(picked.includes('&lt;your GitHub token&gt;'));
  assert.ok(picked.includes('data-url="https://github.com/settings/personal-access-tokens/new"'));
});

test('new user-facing text has no em dashes', () => {
  const src = readFileSync(new URL('../renderer/mcp-catalog.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('—'));
});

test('the copy matches src/mcp/mcp-catalog-data.ts when src/ is in the checkout', (t) => {
  const core = new URL('../../src/mcp/mcp-catalog-data.ts', import.meta.url);
  if (!existsSync(core)) { t.skip('src/mcp/mcp-catalog-data.ts is not in this checkout yet'); return; }
  const src = readFileSync(core, 'utf8');
  const start = src.indexOf('/* catalog-json-start */');
  const end = src.indexOf('/* catalog-json-end */');
  assert.ok(start > 0 && end > start);
  assert.deepEqual(JSON.parse(src.slice(start + '/* catalog-json-start */'.length, end)), C.MCP_CATALOG);
});

test('renderer: the box shows the catalog, a chip fills it, a submit checks placeholders, index.html loads it first', () => {
  const index = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
  const helper = index.indexOf('<script src="mcp-catalog.js">');
  assert.ok(helper > 0 && helper < index.indexOf('<script src="renderer.js">'));
  const src = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes('mcpCatalogGridHTML(m.q'));
  assert.ok(src.includes('mcpCatalogFormHTML(entry, m'));
  assert.ok(src.includes("if (verb === 'catalog')"));
  assert.ok(src.includes('mcpCatalogUnfilled(json)'));
  const acts = readFileSync(new URL('../renderer/analytics-acts.js', import.meta.url), 'utf8');
  assert.ok(acts.includes('catalog:L'), 'mcp:catalog:<id> is reported as mcp:catalog');
});

test('W2 QA: two steps: cards with a search, then only the fields a server needs', () => {
  const cards = C.mcpCatalogCardsHTML('', {esc});
  for (const e of C.MCP_CATALOG.entries) assert.ok(cards.includes('data-act="mcp:catalog:' + e.id + '"'), e.id);
  const found = C.mcpCatalogFilter('brave');
  assert.ok(found.some((e) => e.id === 'brave-search') && !found.some((e) => e.id === 'git'));
  assert.match(C.mcpCatalogCardsHTML('zzzz-nothing', {esc}), /sd-cat-none/);

  const gh = C.mcpCatalogEntry('github');
  const ph = gh.inputs[0].placeholder;
  assert.deepEqual(C.mcpCatalogMissing('github', {}), [gh.inputs[0].label]);
  const form = C.mcpCatalogFormHTML(gh, {vals: {}}, {esc});
  assert.match(form, /type="password"/);
  assert.match(form, /Show config/);
  assert.doesNotMatch(form, /<pre/, 'the config is folded');

  const json = C.mcpCatalogFill('github', {[ph]: 'ghp_a"b'});
  assert.equal(C.mcpCatalogUnfilled(json), null);
  assert.ok(JSON.parse(json).mcpServers.github, 'a typed quote stays valid JSON');
  assert.match(JSON.stringify(JSON.parse(json)), /ghp_a\\"b/);
  assert.doesNotMatch(C.mcpCatalogPreview('github', {[ph]: 'ghp_secret'}), /ghp_secret/, 'the preview hides the token');
  assert.deepEqual(C.mcpCatalogMissing('fetch', {}), [], 'a server with nothing to fill connects at once');
});

test('Monid signs in through the browser: no fields, a sign-in note on the card and the form', () => {
  const monid = C.mcpCatalogEntry('monid');
  assert.equal(monid.auth, 'oauth');
  assert.deepEqual(monid.inputs, []);
  assert.equal(monid.server.url, 'https://mcp.monid.ai/v1');
  assert.deepEqual(C.mcpCatalogMissing('monid', {}), []);
  assert.match(C.mcpCatalogCardsHTML('monid', {esc}), /Sign in after adding/);
  const form = C.mcpCatalogFormHTML(monid, {vals: {}}, {esc});
  assert.match(form, /Sign in after adding/);
  assert.doesNotMatch(form, /Nothing to fill in/);
  for (const e of C.MCP_CATALOG.entries) {
    if (e.auth !== undefined) assert.ok(e.auth === 'oauth' && typeof e.server.url === 'string', e.id + ' auth only on a url server');
  }
  assert.doesNotMatch(C.mcpCatalogFormHTML(C.mcpCatalogEntry('fetch'), {vals: {}}, {esc}), /Sign in after adding/);
});

test('ATO-3915: an empty search is one full-width line, and "Add a custom server" shows once', () => {
  const none = C.mcpCatalogCardsHTML('zzzz-nothing', {esc});
  assert.match(none, /class="tk-help sd-cat-none">No server matches\.<\/p>/);
  assert.doesNotMatch(none, /mcp:custom/, 'the button under the grid is the only way to the custom step');
  const css = readFileSync(new URL('../renderer/css/settings-data.css', import.meta.url), 'utf8');
  assert.match(css, /\.sd-cat-none\{[^}]*grid-column:1 \/ -1/, 'the message spans every grid column');
  const src = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  const modal = src.slice(src.indexOf('function mcpAddModalHTML()'), src.indexOf('function mcpCatalogMark('));
  assert.equal(modal.split('data-act="mcp:custom"').length - 1, 1, 'one custom button in the add box');
});

test('ATO-3916: an address or command in the search offers to add it, a catalog address shows its card', () => {
  const S = require('../renderer/mcp-catalog-search.js');
  const url = 'https://mcp.aimlapi.com/mcp';
  const parsed = S.mcpSearchAsServer(url, '');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.server.transport.url, url);
  const offer = S.mcpCatalogOfferHTML(url, {esc});
  assert.match(offer, /data-act="mcp:custom:search"/);
  assert.match(offer, /Add mcp\.aimlapi\.com/);
  const cards = C.mcpCatalogCardsHTML(url, {esc, offer});
  assert.ok(cards.startsWith(offer), 'the offer comes first');
  assert.doesNotMatch(cards, /No server matches/, 'an address is not reported as a failed search');

  assert.match(S.mcpCatalogOfferHTML('npx -y @acme/mcp-server-widgets', {esc}), /Add widgets/);
  assert.match(S.mcpCatalogOfferHTML('{"mcpServers":{"x1":{"url":"https://x.example/mcp"}}}', {esc}), /mcp:custom:search/);
  for (const plain of ['notion', 'web search', 'brave', 'npx', '']) assert.equal(S.mcpCatalogOfferHTML(plain, {esc}), '', plain + ' stays a search');

  const exa = S.mcpCatalogOfferHTML('https://mcp.exa.ai/mcp', {esc});
  assert.match(exa, /data-act="mcp:catalog:exa"/, 'a catalog address opens the catalog form');
  assert.doesNotMatch(exa, /mcp:custom:search/);
  assert.equal(S.mcpCatalogMatch({name: 'pw', transport: {kind: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@1.2.0']}}).id, 'playwright');
  assert.equal(S.mcpCatalogMatch({name: 'aiml', transport: {kind: 'streamable_http', url}}), null);

  const src = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  assert.ok(src.includes("json: arg === 'search' ? String(MCP.addModal.q || '').trim() : ''"), 'the card opens the custom step with the text in the box');
  const index = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
  const at = index.indexOf('<script src="mcp-catalog-search.js">');
  assert.ok(at > index.indexOf('<script src="mcp-catalog.js">') && at < index.indexOf('<script src="renderer.js">'));
});

test('ATO-3916 review: a paste the catalog form would cut down opens the custom step instead', () => {
  const S = require('../renderer/mcp-catalog-search.js');
  // GitHub's own README config: same name as the catalog id, but a docker command with an env token.
  const dockerJson = '{"mcpServers":{"github":{"command":"docker","args":["run","-i","--rm","-e","GITHUB_PERSONAL_ACCESS_TOKEN","ghcr.io/github/github-mcp-server"],"env":{"GITHUB_PERSONAL_ACCESS_TOKEN":"ghp_x"}}}}';
  const json = S.mcpCatalogOfferHTML(dockerJson, {esc});
  assert.match(json, /data-act="mcp:custom:search"/, 'the docker config keeps its command and token');
  assert.doesNotMatch(json, /mcp:catalog:github/);
  assert.match(json, /Add github/);

  const bare = S.mcpCatalogOfferHTML('docker run -i --rm ghcr.io/github/github-mcp-server', {esc});
  assert.match(bare, /data-act="mcp:custom:search"/, 'a local command is not the hosted GitHub server');
  assert.doesNotMatch(bare, /mcp:catalog:github/);

  const exaKey = S.mcpCatalogOfferHTML('https://mcp.exa.ai/mcp?exaApiKey=k', {esc});
  assert.match(exaKey, /data-act="mcp:custom:search"/, 'the key in the query string is kept');
  assert.doesNotMatch(exaKey, /mcp:catalog:exa/);

  // The loose match still names the entry, for logos (ATO-3917).
  assert.equal(S.mcpCatalogMatch({name: 'github', transport: {kind: 'stdio', command: 'docker', args: ['run', 'ghcr.io/github/github-mcp-server']}}).id, 'github');
  // A paste that is the catalog's own config, placeholder and all, still gets the catalog card.
  assert.match(S.mcpCatalogOfferHTML('{"mcpServers":{"github":{"url":"https://api.githubcopilot.com/mcp/","headers":{"Authorization":"Bearer <your GitHub token>"}}}}', {esc}), /mcp:catalog:github/);
  assert.match(S.mcpCatalogOfferHTML('npx -y @playwright/mcp@latest', {esc}), /mcp:catalog:playwright/);
});
