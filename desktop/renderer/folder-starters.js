/* ---------------- ATO-4566: starter cards from the working folder ----------------
   Loaded before renderer.js; declares only. Shared by the renderer and the
   Node checks (test/folder-starters.test.mjs).

   The empty chat's four starter cards (EMPTY_STARTERS in renderer.js) are
   general: "Summarise this folder", "Write code". Here the agent's builder
   (src/starter-suggestions/, GET /api/starter-suggestions) turns the
   working folder into three concrete tasks, "Sort the 214 files in
   Downloads", "Explain this project", "Summarise the 12 PDFs here", the
   same three the terminal shows on its empty chat. The agent reads only
   the names at the top of the folder, never the home folder and never a
   file's contents, and calls no model.

   When the folder gives something specific, the cards are those three and
   the "Create an image" starter (it opens Studio, which nothing here
   replaces). Otherwise (home folder, empty folder, an older agent) the
   four general cards stay. Asked once per folder, as suggestion-cards.js
   asks for ideas: on a paint of the empty chat, no timer. */

const FOLDER_RETRY_MS = 30 * 1000;

const FSTART = {dir: '', view: null, pending: null, askedDir: '', askedAt: 0};

/* Lucide outline paths, the starters' own stroke (renderer.js EMPTY_STARTERS). */
const FOLDER_STARTER_ICONS = {
  doc: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
  code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M12 3v18"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
};

/* Each kind the builder answers: its icon and the card's muted hint. */
const FOLDER_STARTER_KINDS = {
  project: {ic: 'code', d: 'What it does and how to run it'},
  sort: {ic: 'folder', d: 'Into subfolders, plan first'},
  pdf: {ic: 'doc', d: 'The main points of each'},
  spreadsheet: {ic: 'table', d: 'Totals, trends and anything odd'},
  document: {ic: 'doc', d: 'One short paragraph each'},
  image: {ic: 'image', d: 'Grouped by date, plan first'},
  cleanup: {ic: 'archive', d: 'Nothing is deleted'},
  folder: {ic: 'doc', d: 'What is in here and what stands out'},
  code: {ic: 'code', d: 'Build, fix or explain a script'},
  research: {ic: 'globe', d: 'Search the web and sum it up'},
};

/* An agent answer as cards, or null when it is not a specific one. */
function folderStartersOf(data) {
  if (!data || data.specific !== true || !Array.isArray(data.suggestions)) return null;
  const cards = data.suggestions
    .filter((s) => s && typeof s.title === 'string' && s.title && typeof s.prompt === 'string' && s.prompt)
    .slice(0, 3)
    .map((s) => {
      const k = FOLDER_STARTER_KINDS[s.kind] || FOLDER_STARTER_KINDS.folder;
      return {ic: FOLDER_STARTER_ICONS[k.ic], t: s.title, d: k.d, fill: s.prompt};
    });
  return cards.length === 3 ? cards : null;
}

/* Ask the agent about `dir`. Resolves when done; never rejects. */
function folderStartersRefresh(dir, br, now) {
  const b = br || (typeof BR !== 'undefined' ? BR : null);
  if (FSTART.pending) return FSTART.pending;
  if (!dir || !b || typeof b.starterSuggestions !== 'function') return Promise.resolve(null);
  FSTART.askedDir = dir;
  FSTART.askedAt = typeof now === 'number' ? now : Date.now();
  FSTART.pending = Promise.resolve().then(() => b.starterSuggestions(dir)).then((res) => {
    if (res && (res.ok || res.unsupported)) {
      FSTART.dir = dir;
      FSTART.view = res.ok ? folderStartersOf(res.data) : null;
      if (typeof render === 'function' && typeof S !== 'undefined' && S && S.room === 'chat' && !(S.log && S.log.length)) render();
    }
    // Any other failure (agent still starting): ask again on a later paint.
    return FSTART.view;
  }, () => null).finally(() => { FSTART.pending = null; });
  return FSTART.pending;
}

/* The empty chat's cards for `dir`: three from the folder plus the image
   starter when the agent found something specific, `base` otherwise. */
function folderStarterCards(base, dir, now) {
  const t = typeof now === 'number' ? now : Date.now();
  if (dir && FSTART.dir !== dir && !FSTART.pending
      && (FSTART.askedDir !== dir || t - FSTART.askedAt >= FOLDER_RETRY_MS)) folderStartersRefresh(dir, null, t);
  if (!dir || FSTART.dir !== dir || !FSTART.view) return base;
  const image = base.find((c) => c.studio === 'images');
  return image ? FSTART.view.concat([image]) : FSTART.view;
}

if (typeof module !== 'undefined') module.exports = {FSTART, FOLDER_RETRY_MS, FOLDER_STARTER_KINDS, folderStartersOf, folderStartersRefresh, folderStarterCards};
