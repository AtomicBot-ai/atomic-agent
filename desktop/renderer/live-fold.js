/* ---------------- ATO-3935: a running turn folds too, like Claude ----------------
   Loaded before renderer.js (after turn-summary.js); declares only. Shared by
   the renderer and the Node checks (test/live-fold.test.mjs).

   A long task drew dozens of "Ran bash -c ... (+7 lines)" rows with a
   "Thought for 1.6 s" between each pair: ATO-464 folds a turn only once it
   has finished, and a run of the same tool folds only when its calls stand
   side by side, so a reasoning row between two calls broke every run.

   Precedent: Claude Desktop and Claude Code. The finished steps of the turn
   still running are one group line with a summary by kind ("Ran 6 commands,
   edited 2 files, searched the web") and their time; the step still going is
   drawn live under it. A click opens the group in place and it stays open
   (TURN_OPEN, keyed by the streaming reply, which is also the key of the line
   the turn folds into when it ends).

   What stays in sight, outside the group:
   - a step still going (a call running, the reasoning row still streaming);
   - a failure the agent has not moved past (opts.failedOf: renderer.js passes
     "the card shows it as an error", toolState === 'err' and not TOOL_QUIET);
   - an approval waiting for an answer, progress notes, system rows (the same
     rule as a finished turn: turnFoldable).
   "Always show steps" (STEPS.always) folds nothing, here as there, and keeps
   reasoning rows breaking same-tool runs, so every thought stays a row. */

/** turnFoldable / turnFoldOf / turnFoldsOf: globals in the window, required in Node. */
function liveFoldDeps() {
  if (typeof turnFoldsOf === 'function') return {turnFoldable, turnFoldOf, turnFoldsOf};
  return require('./turn-summary.js');
}

/* What a call did, by kind: [test, key, verb, one, many]. many === null: a
   phrase that counts in times ("searched the web", "searched the web 3 times"). */
const STEP_KINDS = [
  [/^(os\.shell\.run|verify\.run|skill\.run_script)$/, 'cmd', 'ran', 'command', 'commands'],
  [/^os\.git\./, 'git', 'ran', 'git command', 'git commands'],
  [/^os\.fs\.(read|read_document)$/, 'read', 'read', 'file', 'files'],
  [/^os\.fs\.write$/, 'write', 'wrote', 'file', 'files'],
  [/^os\.fs\.(edit|patch)$/, 'edit', 'edited', 'file', 'files'],
  [/^os\.fs\.list$/, 'list', 'listed', 'folder', 'folders'],
  [/^os\.fs\.(glob|grep)$/, 'grep', 'searched for', 'pattern', 'patterns'],
  [/^(os\.web\.search|browser\.search|web\.search)$/, 'web', 'searched the web', null, null],
  [/^(os\.web\.fetch|browser\.navigate)$/, 'page', 'opened', 'page', 'pages'],
  [/^vision\.describe$/, 'img', 'looked at', 'image', 'images'],
];
const STEP_KINDS_SHOWN = 3;

function stepKindOf(name) {
  const n = String(name || '');
  for (const [re, key, verb, one, many] of STEP_KINDS) if (re.test(n)) return {key, verb, one, many};
  return null;
}

function stepKindPhrase(k, count) {
  if (k.many === null) return k.verb + (count > 1 ? ' ' + count + ' times' : '');
  return k.verb + ' ' + count + ' ' + (count === 1 ? k.one : k.many);
}

/** "Ran 6 commands, edited 2 files, searched the web": the calls by kind, in
    the order each kind first ran; past three kinds, "and N more". Calls of no
    known kind are "used N other tools", or "Used N tools" when that is all. */
function stepKindsLabel(names) {
  const list = Array.isArray(names) ? names : [];
  if (!list.length) return '';
  const groups = new Map();
  for (const name of list) {
    const k = stepKindOf(name) || {key: 'other'};
    const g = groups.get(k.key);
    if (g) g.count++; else groups.set(k.key, {k, count: 1});
  }
  const all = [...groups.values()];
  if (all.length === 1 && all[0].k.key === 'other') return 'Used ' + list.length + ' tool' + (list.length === 1 ? '' : 's');
  const words = all.slice(0, STEP_KINDS_SHOWN).map((g) => g.k.key === 'other'
    ? 'used ' + g.count + ' other tool' + (g.count === 1 ? '' : 's') : stepKindPhrase(g.k, g.count));
  const rest = all.slice(STEP_KINDS_SHOWN).reduce((n, g) => n + g.count, 0);
  const text = words.join(', ') + (rest ? ', and ' + rest + ' more' : '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The run of calls to the same tool that starts at `i`: {end, tools}.
    bridge: reasoning rows between two of its calls do not end it (they are
    inside the run, drawn when it is opened). stop(x): a row the walk may not
    cross (one folded away into a turn's line). `end` is the run's last call. */
function toolRunOf(items, i, bridge, stop) {
  const m = items[i];
  const tools = [m];
  let end = i;
  for (let x = i + 1; x < items.length; x++) {
    const n = items[x];
    if (!n || (typeof stop === 'function' && stop(x))) break;
    if (n.k === 'tool' && n.name === m.name) { tools.push(n); end = x; continue; }
    if (bridge && n.k === 'reason') continue;
    break;
  }
  return {end, tools};
}

/** The fold of the turn still running, or null. Same shape as turnFoldsOf's
    entries, plus `live: true`. opts: {runningId, always, failedOf, runningOf}.
    runningOf(row): the step is still going (renderer.js: a call whose state is
    'run', the reasoning row still streaming). Fewer than two finished steps
    stay rows: folding one line into one line hides it for nothing. */
function liveFoldOf(log, opts) {
  const o = opts || {};
  if (o.always || !o.runningId || !Array.isArray(log)) return null;
  const {turnFoldable: foldable, turnFoldOf: foldOf} = liveFoldDeps();
  let j = log.length - 1;
  while (j >= 0 && !(log[j] && log[j].id === o.runningId)) j--;
  if (j < 0 || log[j].k !== 'assistant') return null;
  let i = j - 1;
  while (i >= 0 && !(log[i] && log[i].k === 'user' && !log[i].steered)) i--;
  if (i < 0) return null;
  const failedOf = typeof o.failedOf === 'function' ? o.failedOf
    : (m) => m.ok === false && m.outcome !== 'denied' && m.outcome !== 'notrun';
  const runningOf = typeof o.runningOf === 'function' ? o.runningOf : (m) => m.k === 'tool' && m.ok == null;
  const rows = [];
  for (let x = i + 1; x < j; x++) {
    const m = log[x];
    if (!foldable(m) || runningOf(m) || (m.k === 'tool' && failedOf(m))) continue;
    rows.push(x);
  }
  if (rows.length < 2) return null;
  return Object.assign(foldOf(log, rows, j, failedOf), {live: true});
}

/** turnFoldsOf, plus the running turn's fold when it has one. */
function turnFoldsWithLive(log, opts) {
  const folds = liveFoldDeps().turnFoldsOf(log, opts);
  const live = liveFoldOf(log, opts);
  if (live) folds.set(live.at, live);
  return folds;
}

if (typeof module !== 'undefined') module.exports = {STEP_KINDS, stepKindOf, stepKindsLabel, toolRunOf, liveFoldOf, turnFoldsWithLive};
