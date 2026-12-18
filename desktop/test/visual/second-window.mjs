/**
 * second-window.mjs: drive a second window of the same app over CDP.
 *
 * drive.mjs's App attaches to the main window (index.html). A screen that
 * lives in another window (the chat window on mini-chat.html) finds that
 * window's page target on the same debugging port and gets its own App
 * on it, sharing the process. Closing it closes the socket only: the app
 * keeps running, and the window itself is closed by the screen's `after`.
 */

import { App, sleep } from '../drive.mjs';

/** Pure: the first page target whose url matches `re` and is not in `skip`. */
export function pickTarget(list, re, skip = []) {
  return (Array.isArray(list) ? list : []).find((t) => t && t.type === 'page' && re.test(String(t.url || '')) && !skip.includes(t.id)) || null;
}

/** Wait for a page target whose url matches `re`, attach to it, return its App. */
export async function attachWindow(app, re, { timeout = 15000 } = {}) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    let list = [];
    try { list = await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json(); } catch { /* not listening yet */ }
    const t = pickTarget(list, re);
    if (t && t.webSocketDebuggerUrl) {
      const other = new App(app.proc, { ...app.opts, verbose: false });
      await other._attach(t.webSocketDebuggerUrl);
      return other;
    }
    await sleep(250);
  }
  throw new Error(`no window matching ${re} within ${timeout}ms`);
}

/** Let go of a second window's socket, never the app's process. */
export function detachWindow(other) {
  if (!other) return;
  other.closed = true;
  try { other.ws?.close(); } catch { /* already gone */ }
}
