/* ATO-3919: a provider picked in the setup wizard while a turn runs switches
   on when that turn ends, instead of being refused.

   The wizard saves and checks the key first (renderer.js wizSubmit), then
   activates the provider (wizActivate). The activation used to be refused
   outright while any chat was answering (restartStopsTurn, Backlog 28), with
   a red "saved and verified, but not activated while a turn is running"
   under the key: the key looked rejected, and switching on meant waiting and
   going through the wizard again.

   Now the wizard closes as a success, says "<name> switches on when the
   current task finishes", and the switch is parked here. It runs through
   swxRun, like any other switch, once nothing holds the agent: the same rule
   as the local model's parked activation (renderer.js DL.deferred,
   obFlushDeferredSoon) and the queued ⇄ (fzSwap, fzFlushSoon). render()
   asks for the flush on every paint, so whichever path let go of the agent
   sets it off. A route switch made in between (SWX.routeSeq moved) means
   the person chose another model meanwhile: the parked one is dropped, with
   a toast that says so. The coding mode is not a route switch (it bumps
   SWX.seq, never routeSeq), so changing it mid-turn keeps the parked pick.

   Loaded before renderer.js; reads SWX, SWXBR, swxRun, restartStopsTurn,
   toast, bswReport and render when a function runs, never at load time. The
   pure part is required by the Node checks. */

const PROV_QUEUE = {pick:null, timer:null};

/* The count of route switches (renderer.js swxExecute bumps it for every
   switch that is not `route:false`). */
function provRouteSeq() {
  return (typeof SWX !== 'undefined' && SWX.routeSeq) || 0;
}

/* The neutral line the wizard leaves when it closes. */
function provQueuedLine(name) {
  return String(name || 'The provider') + ' switches on when the current task finishes.';
}

/* What to do with a parked pick now: 'none' (nothing parked), 'wait' (a turn
   or a switch still holds the agent), 'drop' (a newer route switch was made
   since it was parked) or 'run'. seqNow is provRouteSeq(). */
function provQueueStep(pick, held, switching, seqNow) {
  if (!pick) return 'none';
  if (seqNow !== pick.seq) return 'drop';
  if (held || switching) return 'wait';
  return 'run';
}

/* ---- runtime glue (uses the renderer's globals) ---- */

/* Park {id, model, name}; the toast says it was saved and when it switches. */
function provQueueSwitch(pick) {
  PROV_QUEUE.pick = Object.assign({}, pick, {seq: provRouteSeq()});
  toast('Saved', provQueuedLine(pick.name));
}

function provQueueFlushSoon() {
  if (!PROV_QUEUE.pick || PROV_QUEUE.timer !== null || restartStopsTurn() || SWX.pending > 0) return;
  PROV_QUEUE.timer = setTimeout(() => { PROV_QUEUE.timer = null; provQueueFlush(); }, 0);
}

async function provQueueFlush() {
  const p = PROV_QUEUE.pick;
  const step = provQueueStep(p, restartStopsTurn(), SWX.pending > 0, provRouteSeq());
  if (step === 'drop') {
    PROV_QUEUE.pick = null;
    toast('Not switched to ' + p.name, 'Another model was picked while the task ran. The key is saved: pick it from the model menu.');
  }
  if (step !== 'run') return;
  PROV_QUEUE.pick = null;
  let again = false;
  const sel = await swxRun('switching…', {providerId: p.id, model: p.model},
    () => p.model ? SWXBR.selectCloudModel(p.id, p.model) : SWXBR.activateProvider(p.id),
    // A turn that began on this very tick: park it again. A scheduled task that outlived the wait: give up and say so.
    (held) => { again = !(held && held.elsewhere); });
  if (again) { PROV_QUEUE.pick = Object.assign({}, p, {seq: provRouteSeq()}); render(); return; }
  if (sel && (sel.superseded || sel.cancelled)) return;
  if (sel && sel.ok) {
    bswReport(sel, p.model ? 'Selected chat model ' + p.id + '/' + p.model + '.' : 'Selected provider ' + p.id + '.');
    toast('Switched to ' + p.name, p.model || undefined);
    return;
  }
  toast('Could not switch to ' + p.name, ((sel && sel.error) || 'the switch did not finish') + '. The key is saved: pick it again from the model menu.', 'bad');
}

if (typeof module !== 'undefined') {
  module.exports = {PROV_QUEUE, provRouteSeq, provQueuedLine, provQueueStep, provQueueSwitch, provQueueFlush};
}
