/* ATO-3938 — Back in the Settings provider wizard.

   Back from the model step goes to the key screen of the SAME row, so the
   entry the wizard is editing (`WIZ.forId`, set when it was opened for an
   existing provider) stays: it used to be cleared here, and the next Next
   rebuilt the id from the preset row (`k.id`, or `customProviderId(url)`),
   so the provider was saved a second time beside the entry being edited
   (`openai-work` and `openai`). Only Back off the row (key screen to the
   provider list) lets go of it, where another row may be picked. The
   first-run wizard's Back (renderer.js, OB cloud step) never cleared it. */

/** The wizard state after Back: its phase one step up, the edited entry kept while the row is. */
function wizBack(w) {
  w.phase = w.phase === 'pick_model' ? 'configure' : w.phase === 'configure' ? 'pick_kind' : null;
  w.error = null; w.uncheckedFor = null; w.acceptUnchecked = false;
  if (w.phase !== 'configure') w.forId = null;
  return w;
}

if (typeof module !== 'undefined' && module.exports) module.exports = {wizBack};
