/**
 * screens-mcp.mjs: Settings › Connections › MCP servers in its edge states,
 * and the cloud wizard's key step with an error line.
 *
 * The "Add MCP server" catalog is bundled (mcp-catalog.js), so nothing is
 * fetched. A server row is added through the same live call the smoke
 * suite uses (window.__mcpAddSubmit) and removed again in `after`, so the
 * next screen and the next theme start from an empty list. Order matters
 * within one theme: the empty list is shot before any server is added.
 *
 * The no-match search is ATO-3915's state ("No server matches" squeezed
 * into one 150px grid column): it stays a shot so the fix shows as a change
 * and any return of the bug does too.
 */

import { sleep } from '../drive.mjs';
import { MCP_AUTH_SERVER, MCP_FIXTURE_SERVER, MCP_NO_MATCH_QUERY, MCP_URL } from './fixtures.mjs';
import { backToChat, call, fillInput, leaveOnboarding, openPane, walkToApiKey } from './screen-helpers.mjs';

const MCP_HOOKS = ['__settingsOpen', '__settingsPane', '__settingsClose', '__mcp', '__mcpAct', '__mcpRefresh'];
const json = (v) => JSON.stringify(v);

/** Close the add box and the remove modal, drop the notice line, back to the list. */
async function mcpReset(app) {
  await call(app, "MCP.addModal = null; MCP.removeConfirm = null; MCP.msg = null; MCP.lastError = null; MCP.mode = 'list'; MCP.detailName = null; render()").catch(() => null);
}

async function mcpLeave(app) {
  await mcpReset(app);
  await backToChat(app);
}

/** The MCP pane with the add box open on the catalog. */
async function openCatalog(app) {
  await openPane(app, 'mcp');
  await mcpReset(app);
  await app.eval("window.__mcpAct('add')");
  await app.waitFor("document.querySelectorAll('#mcp-cat-list .sd-cat-card').length > 0", 'the MCP catalog', { timeout: 8000 });
}

/** Add a server through the live route, then wait for the list to show it. */
async function addServer(app, server) {
  await app.eval(`window.__mcpAddSubmit(${json(server.json)})`);
  await app.eval('window.__mcpRefresh()');
  await app.waitFor(`window.__mcp().servers.includes(${json(server.name)})`, `the ${server.name} row`, { timeout: 15000 });
  await mcpReset(app);
}

async function removeServer(app, name) {
  await app.eval(`window.__mcp().servers.includes(${json(name)}) ? window.__mcpRemove(${json(name)}) : null`).catch(() => null);
  await mcpReset(app);
}

export const MCP_SCREENS = [
  {
    id: 'mcp-empty', label: 'MCP servers: none set up', phase: 'app',
    hooks: MCP_HOOKS, globals: ['MCP'],
    async run(app) {
      await openPane(app, 'mcp');
      await mcpReset(app);
      await app.eval('window.__mcpRefresh()');
      await app.waitFor("window.__mcp().rows === 0 && !!document.querySelector('#settings .sd-mcp .tk-empty h4')", 'the empty server list', { timeout: 10000 });
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    after: mcpLeave,
  },
  {
    id: 'mcp-catalog', label: 'MCP: Add server catalog', phase: 'app',
    hooks: MCP_HOOKS, globals: ['MCP'],
    async run(app) {
      await openCatalog(app);
      await app.waitSteady('#mcp-cat-list', { quietMs: 500 });
    },
    after: mcpLeave,
  },
  {
    id: 'mcp-catalog-no-match', label: 'MCP: catalog search with no match', phase: 'app',
    hooks: MCP_HOOKS, globals: ['MCP'],
    async run(app) {
      await openCatalog(app);
      await fillInput(app, '#mcp-cat-q', MCP_NO_MATCH_QUERY);
      await app.waitFor("!!document.querySelector('#mcp-cat-list .sd-cat-none')", 'the no-match line', { timeout: 8000 });
    },
    after: mcpLeave,
  },
  {
    id: 'mcp-catalog-url', label: 'MCP: catalog search with a URL', phase: 'app',
    hooks: MCP_HOOKS, globals: ['MCP'],
    async run(app) {
      await openCatalog(app);
      /* The catalog search does not read URLs (mcpCatalogFilter matches
         names only): today this is the no-match line with a long query. */
      await fillInput(app, '#mcp-cat-q', MCP_URL);
      await app.waitSteady('#mcp-cat-list', { quietMs: 500 });
    },
    after: mcpLeave,
  },
  {
    id: 'mcp-custom', label: 'MCP: custom server box', phase: 'app',
    hooks: MCP_HOOKS, globals: ['MCP'],
    async run(app) {
      await openCatalog(app);
      await app.eval("window.__mcpAct('custom')");
      await app.waitFor("!!document.querySelector('#mcp-json')", 'the custom server box', { timeout: 8000 });
    },
    after: mcpLeave,
  },
  {
    id: 'mcp-custom-url', label: 'MCP: custom server box with a URL', phase: 'app',
    hooks: MCP_HOOKS, globals: ['MCP'],
    async run(app) {
      await openCatalog(app);
      await app.eval("window.__mcpAct('custom')");
      await app.waitFor("!!document.querySelector('#mcp-json')", 'the custom server box', { timeout: 8000 });
      await fillInput(app, '#mcp-json', MCP_URL);
      await app.waitFor("!!document.querySelector('#mcp-detect #mcp-name')", 'the detected server', { timeout: 8000 });
    },
    after: mcpLeave,
  },
  {
    id: 'mcp-needs-auth', label: 'MCP: a server that needs sign-in', phase: 'app',
    hooks: [...MCP_HOOKS, '__mcpAddSubmit', '__mcpRemove', '__mcpAuth'], globals: ['MCP'],
    async run(app) {
      await openPane(app, 'mcp');
      /* "monid" is the catalog's OAuth entry; at a loopback port nothing
         answers, the agent reads no token file and says signed_out. */
      await addServer(app, MCP_AUTH_SERVER);
      await app.waitFor(`(window.__mcpAuth()[${json(MCP_AUTH_SERVER.name)}] || {}).state === 'signed_out'
        && !!document.querySelector('[data-act="mcp:signin:${MCP_AUTH_SERVER.name}"]')`, 'the Sign in button', { timeout: 15000 });
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    after: async (app) => { await removeServer(app, MCP_AUTH_SERVER.name); await backToChat(app); },
  },
  {
    id: 'mcp-remove-confirm', label: 'MCP: remove server, danger buttons', phase: 'app',
    hooks: [...MCP_HOOKS, '__mcpAddSubmit', '__mcpRemove'], globals: ['MCP'],
    async run(app) {
      await openPane(app, 'mcp');
      await addServer(app, MCP_FIXTURE_SERVER);
      await app.eval(`window.__mcpAct('detail:${MCP_FIXTURE_SERVER.name}')`);
      await app.waitFor("!!document.querySelector('#settings .btn-danger[data-act=\"mcp:remove\"]')", 'the Remove button', { timeout: 8000 });
      await app.eval("window.__mcpAct('remove')");
      await app.waitFor("!!document.querySelector('.tk-modal--danger .btn-df')", 'the remove confirm', { timeout: 8000 });
      await sleep(200);
    },
    after: async (app) => { await removeServer(app, MCP_FIXTURE_SERVER.name); await backToChat(app); },
  },
  {
    id: 'wizard-key-error', label: 'Cloud setup: API key with an error line', phase: 'onboarding',
    hooks: ['__ob', '__obOpen', '__obClose'],
    async run(app) {
      await walkToApiKey(app);
      /* A non-ASCII character is refused before any save or network check
         (keyCharsOk / KEY_CHAR_ERROR), so the line is the same offline. */
      await app.clickSel('#wiz-key');
      await app.type('sk-é');
      await app.clickSel('#onboarding .ob-foot .btn-p');
      await app.waitFor("!!document.querySelector('#onboarding .ob-err') && !document.querySelector('#onboarding .ob-field .tk-spin')", 'the key error line', { timeout: 8000 });
    },
    after: leaveOnboarding,
  },
];
