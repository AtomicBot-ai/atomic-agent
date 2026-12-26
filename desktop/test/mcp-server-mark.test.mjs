// ATO-3917: a server added from the MCP catalog wears the catalog card's logo
// in the server list and its detail head; a server outside the catalog wears
// the first letter of its name instead of the grey plug badge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('../renderer/mcp-server-mark.js');
const C = require('../renderer/mcp-catalog.js');
const A = require('../renderer/mcp-smart-add.js');

test('every catalog server with a logo keeps it once added (the config the box writes)', () => {
  for (const e of C.MCP_CATALOG.entries) {
    let json = C.mcpCatalogJson(e.id);
    for (const i of e.inputs) json = json.split(i.placeholder).join(i.secret ? 'test-key-123' : '/tmp/x');
    const parsed = A.mcpParseAddInput(json, {});
    assert.ok(parsed.ok, e.id);
    const mark = M.mcpServerMarkOf(parsed.server);
    assert.deepEqual(mark, M.mcpCatalogEntryMark(e), e.id + ' row mark = card mark');
    if (C.MCP_CATALOG_LOGOS[e.id]) assert.equal(mark.logo, C.MCP_CATALOG_LOGOS[e.id], e.id);
  }
});

test('a renamed catalog server is still known by its address or package', () => {
  assert.equal(M.mcpServerMarkOf({name: 'my-search', transport: {kind: 'streamable_http', url: 'https://mcp.exa.ai/mcp?exaApiKey=k'}}).logo, 'exa');
  assert.equal(M.mcpServerMarkOf({name: 'browser', transport: {kind: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@0.0.40']}}).logo, 'playwright');
});

test('a custom server wears its first letter; an older GitHub server keeps GitHub', () => {
  assert.deepEqual(M.mcpServerMarkOf({name: 'aimlapi', transport: {kind: 'streamable_http', url: 'https://mcp.aimlapi.com/mcp'}}), {logo: '', letter: 'A'});
  assert.equal(M.mcpServerMarkOf({name: 'gh', transport: {kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github']}}).logo, 'github');
  assert.equal(M.mcpServerMarkOf(null).letter, '?');
});

test('renderer: rows, the detail head and catalog cards draw the same mark; index.html loads it in order', () => {
  const src = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
  const mark = src.slice(src.indexOf('function mcpMark(cfg)'), src.indexOf('function mcpListHTML('));
  assert.match(mark, /mcpServerMarkOf\(cfg\)/);
  assert.doesNotMatch(mark, /\/github\//, 'no second copy of the match in the renderer');
  assert.match(src, /function mcpCatalogMark\(e\) \{\n\s+return mcpMarkHTML\(/);
  assert.ok(src.includes("'<div class=\"sd-srvhead\">' + mcpMark(cfg)"), 'the detail head uses the same mark');
  const index = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
  const at = index.indexOf('<script src="mcp-server-mark.js">');
  assert.ok(at > index.indexOf('<script src="mcp-catalog-search.js">') && at < index.indexOf('<script src="renderer.js">'));
  const css = readFileSync(new URL('../renderer/css/settings-data.css', import.meta.url), 'utf8');
  assert.match(css, /\.sd-srv-letter\.tk-ico\{[^}]*color:var\(--ink-2\)/);
});
