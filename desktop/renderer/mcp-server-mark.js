/* ATO-3917: one mark per MCP server, the same on its catalog card, its row in
   the server list and its detail head.

   Before this the catalog cards wore brand logos (MCP_CATALOG_LOGOS,
   ATO-1634) while a server added from them showed the grey plug badge in the
   list: only GitHub was recognised, by a word match in renderer.js.
   Now a server is matched to its catalog entry (mcpCatalogMatch: address
   host, package, or a name equal to the entry id) and wears that entry's
   logo. A server outside the catalog wears the first letter of its name;
   site icons are not fetched, because the renderer's CSP allows images only
   from the app itself (img-src 'self' data:). An older GitHub server that
   runs its own package keeps GitHub's logo.

   Loaded after mcp-catalog.js and mcp-catalog-search.js, before
   renderer.js, and required by the Node checks. Pure: returns
   {logo, letter}; renderer.js mcpMarkHTML draws it. */

function mcpMarkDeps() {
  if (typeof mcpCatalogMatch === 'function' && typeof MCP_CATALOG_LOGOS !== 'undefined') return {mcpCatalogMatch, MCP_CATALOG_LOGOS};
  return Object.assign({}, require('./mcp-catalog.js'), require('./mcp-catalog-search.js'));
}

/* A catalog entry's mark: its logo key (renderer.js LOGO_FILES) or '' and its first letter. */
function mcpCatalogEntryMark(e) {
  const d = mcpMarkDeps();
  return {logo: (e && d.MCP_CATALOG_LOGOS[e.id]) || '', letter: String((e && e.title) || '?').slice(0, 1).toUpperCase()};
}

/* A configured server's mark ({name, transport} from config.mcp.servers). */
function mcpServerMarkOf(cfg) {
  const d = mcpMarkDeps();
  const hit = cfg ? d.mcpCatalogMatch(cfg) : null;
  if (hit) return mcpCatalogEntryMark(hit);
  const t = (cfg && cfg.transport) || {};
  const name = String((cfg && cfg.name) || '');
  const hay = [name, t.command, Array.isArray(t.args) ? t.args.join(' ') : '', t.url].join(' ').toLowerCase();
  return {logo: /github/.test(hay) ? 'github' : '', letter: (name.match(/[a-z0-9]/i) || ['?'])[0].toUpperCase()};
}

if (typeof module !== 'undefined') {
  module.exports = {mcpCatalogEntryMark, mcpServerMarkOf};
}
