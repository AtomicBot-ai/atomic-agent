/* ---------------- The facts import's pure helpers (ATO-1629, ATO-1061) ----------------
   Split out of import-facts.js (ATO-3922). Loaded before import-facts-view.js
   and import-facts.js (index.html); declares only. Those files look these up
   at run time and, in Node (test/import-facts.test.mjs), require this file. */


/** `/api/capabilities` → `agent.importFacts`: an older agent has no step to offer. */
function ifactSupported(caps) {
  return !!(caps && caps.agent && caps.agent.importFacts === true);
}
function ifactEnded(job) { return !!job && (job.state === 'done' || job.state === 'stopped' || job.state === 'failed'); }
/** Which screen a job's state belongs on. */
function ifactStageFor(job) {
  if (!job) return 'choose';
  if (job.state === 'failed') return 'error';
  if (job.state === 'done' || job.state === 'stopped') return 'review';
  return 'running';
}
/** "Reading part 3 of 12"; before the export is open, what it is doing. */
function ifactProgressLine(job) {
  if (!job || job.state === 'reading') return 'Opening your export…';
  const total = Number(job.chunksTotal) || 0;
  if (!total) return 'Reading your chats…';
  const n = Math.min(total, (Number(job.chunksDone) || 0) + 1);
  return 'Reading part ' + n + ' of ' + total;
}
/** 0..100 for the bar. */
function ifactProgressPct(job) {
  const total = job ? Number(job.chunksTotal) || 0 : 0;
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round(((Number(job.chunksDone) || 0) / total) * 100)));
}
function ifactCloudLabel(info, id) {
  const hit = info && Array.isArray(info.cloud) ? info.cloud.find((c) => c.id === id) : null;
  return hit ? hit.label : (id || 'the cloud model');
}
/** Which model reads, in words, for the running and the review screens. */
function ifactModelLine(job, info) {
  if (!job) return '';
  return job.local ? 'The local model is reading your chats. They are not sent to a cloud provider.'
    : ifactCloudLabel(info, job.providerId) + ' is reading your chats in the cloud.';
}
/** Every candidate ticked: the default. */
function ifactTicksFor(candidates) {
  const t = {};
  (candidates || []).forEach((c) => { t[c.id] = true; });
  return t;
}
function ifactToggle(ticks, id) {
  const t = Object.assign({}, ticks);
  t[id] = !t[id];
  return t;
}
function ifactSetAll(candidates, on) {
  const t = {};
  (candidates || []).forEach((c) => { t[c.id] = !!on; });
  return t;
}
/** The ids to save, in the list's order. */
function ifactApproved(candidates, ticks) {
  return (candidates || []).filter((c) => ticks && ticks[c.id] === true).map((c) => c.id);
}
/** "Saved 4, skipped 2 (already known)", then anything that did not go in. */
function ifactResultLine(r) {
  if (!r) return '';
  let s = 'Saved ' + (r.saved || 0) + ', skipped ' + (r.skipped || 0) + ' (already known)';
  if (r.conflicts > 0) s += ', ' + r.conflicts + ' left as they were (you already have a different answer)';
  if (r.failed > 0) s += ', ' + r.failed + ' could not be saved';
  return s + '.';
}
/** Poll only while the step is on screen, running, and the window can be seen. */
function ifactShouldPoll(st, hidden) {
  return !!st && st.open && st.stage === 'running' && !!st.job && !ifactEnded(st.job) && !hidden;
}
/** "work_role" → "Work role": a profile key in plain words. */
function ifactKeyWords(key) {
  const k = String(key || '').replace(/[._-]+/g, ' ').trim();
  return k ? k.charAt(0).toUpperCase() + k.slice(1) : '';
}
/** "Try again" after a failed run (ATO-1655): back to the model choice (or the file pick),
   with the cloud box unticked. The tick is consent for one run; a new run starts without it,
   the way ifactOpen starts every entry to the step. */
function ifactRetryState(st) {
  return {job: null, error: null, errorDetail: null, asking: false, cloudOn: false, stage: st && st.path ? 'choose' : 'pick'};
}
/** What start sends: the cloud object only with this run's tick. */
function ifactStartInput(st) {
  const input = {source: st.source, path: st.path};
  if (st.cloudOn && st.cloudProvider) input.cloud = {provider: st.cloudProvider, consent: true};
  return input;
}

if (typeof module !== 'undefined') {
  module.exports = {ifactSupported, ifactEnded, ifactStageFor, ifactProgressLine, ifactProgressPct, ifactCloudLabel, ifactModelLine, ifactTicksFor, ifactToggle, ifactSetAll, ifactApproved, ifactResultLine, ifactShouldPoll, ifactKeyWords, ifactRetryState, ifactStartInput};
}
