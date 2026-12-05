/**
 * screen-helpers.mjs: the small moves every screen file shares.
 *
 * Kept apart from screens.mjs so the screen lists (screens-*.mjs) can use
 * them without importing each other in a circle.
 */

import { sleep } from '../drive.mjs';

/** Run a statement in the page and ignore its value. */
export const call = (app, expr) => app.eval(`(() => { ${expr}; return true; })()`);

/** Run an async body in the page and wait for it. */
export const callAsync = (app, body) => app.eval(`(async () => { ${body}; return true; })()`);

/** Close the first-run flow if it is up. act() refuses everything while it is. */
export async function leaveOnboarding(app) {
  await app.eval('window.__ob && window.__ob().open ? window.__obClose() : null').catch(() => null);
  await sleep(200);
}

/** The plain chat, nothing open over it. */
export async function backToChat(app) {
  await app.eval(`(() => {
    try { if (window.__sel && window.__sel().open) window.__selClose(); } catch (e) {}
    try { if (window.__settingsPane && window.__settingsPane()) window.__settingsClose(); } catch (e) {}
    try { if (window.__dl && window.__dl().running) window.__dlClear(); } catch (e) {}
    try { if (window.__ctxDraft) window.__ctxDraft(''); } catch (e) {}
    try { if (window.__quiesce) window.__quiesce(); } catch (e) {}
    return true;
  })()`).catch(() => null);
  await sleep(200);
}

/** Open a Settings pane and wait until its body stops moving. */
export async function openPane(app, id, { steady = true } = {}) {
  await app.eval(`window.__settingsOpen(${JSON.stringify(id)})`);
  await app.waitFor(`window.__settingsPane() === ${JSON.stringify(id)}`, `Settings, ${id}`, { timeout: 8000 });
  if (steady) await app.waitSteady('#settings .setbody', { quietMs: 800 });
}

/** Put text into an input the way a paste would: value, then one input event. */
export async function fillInput(app, selector, text) {
  await app.eval(`(() => {
    const n = document.querySelector(${JSON.stringify(selector)});
    if (!n) throw new Error('no ' + ${JSON.stringify(selector)});
    n.focus();
    n.value = ${JSON.stringify(text)};
    n.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
}

/**
 * The page-side check for globals a screen reads by bare name (top-level
 * const/let of the classic renderer scripts, which are not window
 * properties). Names are checked against an identifier pattern before they
 * are written into the expression.
 */
export function globalsPresentExpr(names) {
  const ok = names.filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
  return `[${ok.map((n) => `(typeof ${n} !== 'undefined' ? ${JSON.stringify(n)} : null)`).join(', ')}].filter(Boolean)`;
}

/** First run: the title card, then a real keypress to the setup step (as visual.drive.mjs does). */
export async function walkToSetup(app) {
  await app.eval("window.__obOpen('intro')");
  await app.waitFor("window.__ob().step === 'intro'", 'the title card', { timeout: 8000 });
  await app.press('Space');
  await app.waitFor("window.__ob().step === 'choose'", 'the setup step', { timeout: 20000 });
}

/** First run: Cloud models, Continue, the provider list. */
export async function walkToProviders(app) {
  await walkToSetup(app);
  await app.clickText('Cloud models');
  await app.clickSel('#onboarding .ob-foot .btn-p'); // select, then Continue
  await app.waitFor("!!document.querySelector('.prow')", 'the provider list', { timeout: 20000 });
}

/** First run: the first provider (OpenRouter), Continue, the API key field. */
export async function walkToApiKey(app) {
  await walkToProviders(app);
  await app.clickSel('.prow', { nth: 0, timeout: 12000 });
  await app.clickSel('#onboarding .ob-foot .btn-p');
  await app.waitFor("!!document.querySelector('#wiz-key')", 'the key screen', { timeout: 20000 });
}
