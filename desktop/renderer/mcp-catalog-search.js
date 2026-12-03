/* ATO-3916: an address, a command or JSON typed into the Add MCP server
   search is a server to add, not words to look for.

   Before this, `https://mcp.example.com/mcp` in the search answered "No
   server matches" and the user had to find "Add a custom server" and paste
   it again. Now the search shows one card above the results:
   - the catalog's own card when the address, package or name is a catalog
     server and the catalog form would not drop anything pasted
     (mcpCatalogOfferMatch), so a plain GitHub or Exa address still gets
     the short catalog form;
   - otherwise "Add <host or name>", which opens the custom step with the
     text already in the box (renderer.js mcpAct `custom:search`). The box's
     parser (mcp-smart-add.js mcpParseAddInput) and mcpAddSubmit stay the
     only read and write path.

   Loaded after mcp-smart-add.js and mcp-catalog.js, before renderer.js, and
   required by the Node checks. Pure: no DOM, no IPC, no config access. */

function mcpSearchDeps() {
  if (typeof mcpParseAddInput === 'function' && typeof mcpCatalogList === 'function') {
    return {mcpDetectAddInput, mcpSplitCommand, mcpTakeEnv, mcpParseAddInput, MCP_RUNNERS, mcpCatalogList, mcpCatalogCardHTML};
  }
  return Object.assign({}, require('./mcp-smart-add.js'), require('./mcp-catalog.js'));
}

/* The search text read as a server: mcpParseAddInput's result, or null when
   it is a plain search. A command counts only when it starts with a known
   runner (npx, uvx, docker…) and names something to run, or is
   `claude mcp add`, so "notion" or "web search" stays a search. */
function mcpSearchAsServer(q, home) {
  const d = mcpSearchDeps();
  const t = String(q || '').trim();
  const kind = d.mcpDetectAddInput(t);
  if (!kind) return null;
  if (kind === 'command') {
    const split = d.mcpSplitCommand(t.split(/\r?\n/).map((l) => l.replace(/^\s*[$>]\s+/, '')).join('\n'));
    if (!split.ok) return null;
    const rest = d.mcpTakeEnv(split.tokens).rest;
    const base = String(rest[0] || '').split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
    const claudeAdd = rest[0] === 'claude' && rest[1] === 'mcp' && (rest[2] === 'add' || rest[2] === 'add-json');
    if (!claudeAdd && !(d.MCP_RUNNERS[base] && rest.length > 1)) return null;
  }
  return d.mcpParseAddInput(t, {home});
}

/* The package a stdio server runs: its first argument that is not a flag,
   without a trailing @version (`@playwright/mcp@latest` → `@playwright/mcp`). */
function mcpServerPackage(t) {
  const args = Array.isArray(t && t.args) ? t.args : [];
  const a = args.map(String).find((x) => x && !x.startsWith('-') && !x.startsWith('<'));
  return a ? a.replace(/^(@[^/@]+\/[^@]+|[^@]+)@.*$/, '$1').toLowerCase() : '';
}
function mcpServerHost(t) {
  try { return new URL(t && t.url).hostname.toLowerCase(); } catch (e) { return ''; }
}

/* The catalog entry a server is, or null: same address host, else same
   package, else the same name as the entry's id (a catalog pick is added
   under its id). `server` is a config entry ({name, transport}) or a
   catalog-shaped one ({url} / {command, args}). */
function mcpCatalogMatch(server) {
  if (!server || typeof server !== 'object') return null;
  const d = mcpSearchDeps();
  const t = server.transport && typeof server.transport === 'object' ? server.transport : server;
  const list = d.mcpCatalogList();
  const host = mcpServerHost(t);
  if (host) return list.find((e) => mcpServerHost(e.server) === host) || null;
  const pkg = mcpServerPackage(t);
  if (pkg) { const hit = list.find((e) => mcpServerPackage(e.server) === pkg); if (hit) return hit; }
  const name = typeof server.name === 'string' ? server.name : '';
  return (name && list.find((e) => e.id === name)) || null;
}

/* The catalog entry whose short form can stand in for the pasted server, or
   null. The catalog form only knows the catalog's own config, so it must not
   take a paste it would cut down: a different transport (GitHub's docker
   command is not GitHub's hosted address, even under the name `github`), an
   address with a query string (`?exaApiKey=…`), or an env or header value.
   Those open the custom step with the text kept. mcpCatalogMatch stays the
   loose match for logos (ATO-3917), where nothing is lost. */
function mcpCatalogOfferMatch(server) {
  const hit = mcpCatalogMatch(server);
  if (!hit) return null;
  const t = server.transport && typeof server.transport === 'object' ? server.transport : server;
  const remote = typeof t.url === 'string' && t.url !== '';
  const local = typeof t.command === 'string' && t.command !== '';
  if ((remote || local) && remote !== Boolean(hit.server && hit.server.url)) return null;
  if (remote) { try { if (new URL(t.url).search) return null; } catch (e) { return null; } }
  const real = (o) => o && typeof o === 'object' && Object.values(o).some((v) => !/^<[^>]*>$/.test(String(v).trim()) && !/<your [^>]*>/i.test(String(v)));
  if (real(server.env) || real(t.env) || real(t.headers)) return null;
  return hit;
}

const MCP_SEARCH_KIND_WORDS = {url:'Remote server at this address', command:'Command that runs on this computer', json:'Server config (JSON)'};

/* The card above the results, or '' for a plain search. h: {esc, mark?, home?}. */
function mcpCatalogOfferHTML(q, h) {
  const res = mcpSearchAsServer(q, h.home);
  if (!res) return '';
  const hit = res.ok ? mcpCatalogOfferMatch(res.server) : null;
  if (hit) return mcpSearchDeps().mcpCatalogCardHTML(hit, h);
  const host = res.kind === 'url' ? mcpServerHost({url:String(q).trim()}) : '';
  const label = host || (res.ok && res.server.name) || 'this server';
  return '<button class="sd-cat-card sd-cat-offer" data-act="mcp:custom:search">'
    + '<span class="sd-cat-ic"><span class="sd-cat-letter">+</span></span>'
    + '<span class="sd-cat-t">' + h.esc('Add ' + label) + '</span>'
    + '<span class="sd-cat-d">' + h.esc(MCP_SEARCH_KIND_WORDS[res.kind] || '') + '</span></button>';
}

if (typeof module !== 'undefined') {
  module.exports = {mcpSearchAsServer, mcpServerPackage, mcpCatalogMatch, mcpCatalogOfferMatch, mcpCatalogOfferHTML};
}
