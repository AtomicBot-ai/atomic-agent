/**
 * screens-composer.mjs: the composer's control row and the Goal form in a
 * narrow chat column (ATO-3943). The audit kept missing this class of bug
 * because every shot had a wide column and the default chips: here the
 * Files panel is open, Goal mode is on, the permission chip says Bypass, the
 * model name is long and the chat has a cost.
 *
 * The route, the stance and the cost are put into renderer state with fixed
 * values, the way screens-chat.mjs fills its cards: the real sources need a
 * cloud key, a model turn and the agent's coding-mode route. `SWX.want` is
 * the "operator's choice paints first" state the chips already read before a
 * switch lands; `MODE` gets the same stance through it so a poll of the
 * agent cannot repaint the chip mid-shot.
 *
 * Two screens pin the window to the narrowest the app allows
 * (main/main.ts minWidth 940) whatever the variant; the third keeps the
 * variant's size, so the default matrix shoots it at 1100 wide among others.
 */

import { sleep } from '../drive.mjs';
import { backToChat, call } from './screen-helpers.mjs';
import { setViewport } from './stabilize.mjs';

/** The narrowest main window (main/main.ts BrowserWindow minWidth). */
export const NARROW_WINDOW = { width: 940, height: 700 };
/** A real OpenRouter id, long enough to need an ellipsis in a wide row. */
export const LONG_MODEL = 'anthropic/claude-sonnet-4.6-extended-thinking-preview';
export const GOAL_NOTICE = 'Wait for the reply to finish, then start the goal.';
const SID = 'visual-composer';

const json = (v) => JSON.stringify(v);

/** The page statement that sets the composer up: route, stance, cost, Goal form, Files panel. */
export function composerStateExpr({ files, notice }) {
  return `window.__newSession();
    SWX.want = {backend: 'cloud', providerId: 'openrouter', model: ${json(LONG_MODEL)}, mode: 'bypass'};
    MODE.supported = true; MODE.known = true;
    S.agentSession = ${json(SID)};
    USAGE.sid = ${json(SID)}; USAGE.state = usageFromAgent({costUsd: 0.15, pricedCalls: 3}, Date.now());
    Object.assign(GOAL_FORM, {open: true, text: 'the tests pass', rounds: '', error: ${json(notice ? GOAL_NOTICE : '')}, busy: false});
    ${files ? 'filePreviewShowList()' : 'if (typeof filePreviewClose === "function") filePreviewClose()'};
    render()`;
}

/** Undo every piece of composerStateExpr, then the plain chat at the variant's size. */
async function restore(app, ret) {
  await call(app, `SWX.want = null; USAGE.sid = null; USAGE.state = null;
    Object.assign(GOAL_FORM, {open: false, text: '', rounds: '', error: '', busy: false});
    if (typeof filePreviewClose === 'function') filePreviewClose();
    window.__newSession(); render()`).catch(() => null);
  if (ret && ret.restore) await setViewport(app, ret.restore).catch(() => null);
  await backToChat(app);
}

async function shoot(app, variant, { narrow, files, notice }) {
  if (narrow) await setViewport(app, { ...NARROW_WINDOW, scale: variant ? variant.scale : 1 });
  await call(app, composerStateExpr({ files, notice }));
  await app.waitFor("!!document.querySelector('#composer .cfoot .cmodechip.tone-bypass') && !!document.querySelector('#composer .cfoot .modelchip')",
    'the composer row with Bypass and the model', { timeout: 8000 });
  if (files) await app.waitFor("!!document.querySelector('#fpreview')", 'the Files panel', { timeout: 8000 });
  if (notice) await app.waitFor("!!document.querySelector('.goalform .gf-err')", 'the Goal notice', { timeout: 8000 });
  await sleep(200);
  return narrow ? { viewport: NARROW_WINDOW, restore: variant } : { restore: null };
}

const HOOKS = ['__newSession', 'filePreviewShowList', 'filePreviewClose', 'usageFromAgent'];
const GLOBALS = ['SWX', 'MODE', 'USAGE', 'GOAL_FORM', 'S'];

export const COMPOSER_SCREENS = [
  {
    id: 'composer-narrow-files', label: 'Composer: narrowest window, Files panel open, Goal, Bypass, long model, cost', phase: 'app',
    hooks: HOOKS, globals: GLOBALS,
    run: (app, { variant } = {}) => shoot(app, variant, { narrow: true, files: true, notice: true }),
    check: "!!document.querySelector('#composer .cfoot .cmodechip.tone-bypass')",
    after: restore,
  },
  {
    id: 'composer-files', label: 'Composer: Files panel open, Goal, Bypass, long model, cost', phase: 'app',
    hooks: HOOKS, globals: GLOBALS,
    run: (app, { variant } = {}) => shoot(app, variant, { narrow: false, files: true, notice: false }),
    after: restore,
  },
  {
    id: 'goal-notice-narrow', label: 'Goal form notice in the narrowest window', phase: 'app',
    hooks: HOOKS, globals: GLOBALS,
    run: (app, { variant } = {}) => shoot(app, variant, { narrow: true, files: false, notice: true }),
    check: "!!document.querySelector('.goalform .gf-err')",
    after: restore,
  },
];
