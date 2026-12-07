import type { UiActionVia } from "../analytics/index.js";
import type { ComposerBackendKind } from "./composer-switch/composer-switch-state.js";
import { menuNodeById } from "./menu/menu-registry.js";
import type { TuiTab, TuiUiMode } from "./tui-state.js";

/**
 * TUI navigation counted as `ui_action` (ATO-4756): a tab or pane opened,
 * a menu node activated, a backend picked in the composer switch. Action
 * words follow the desktop's `sanitizeAct` style, `prefix:tail`:
 *
 *  - `tab:<tab>` for a Manage / Observe tab, `tab:chat` for the chat;
 *  - `menu:<node id>` for a menu node that runs no slash command (one
 *    that does is already counted as its `/command`);
 *  - `backend:<cloud|local|custom|fusion>`.
 *
 * Every tail comes from a registry in code (the `TuiTab` union, the menu
 * registry, `ComposerBackendKind`); anything else sends nothing.
 */

/** Every `TuiTab`, checked complete by the compiler. */
const TAB_IDS: Record<TuiTab, true> = {
  feed: true,
  world: true,
  reasoning: true,
  logs: true,
  tasks: true,
  skills: true,
  memory: true,
  llm: true,
  models: true,
  "llm-logs": true,
  mcp: true,
  providers: true,
  import: true,
  privacy: true,
  integrations: true,
  swarm: true,
  plugins: true,
};

const BACKENDS: Record<ComposerBackendKind, true> = {
  cloud: true,
  local: true,
  custom: true,
  fusion: true,
};

const has = (record: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

/** The act for the surface on screen: `tab:<tab>` in Manage / Observe, `tab:chat` otherwise. */
export function tabAction(mode: TuiUiMode, tab: TuiTab): string | null {
  if (mode !== "debug") return "tab:chat";
  return has(TAB_IDS, tab) ? `tab:${tab}` : null;
}

/** `menu:<id>` for a node of the menu registry, else `null`. */
export function menuNodeAction(id: string): string | null {
  return menuNodeById(id) ? `menu:${id}` : null;
}

/** `backend:<mode>` for a composer backend, else `null`. */
export function backendAction(backend: string): string | null {
  return has(BACKENDS, backend) ? `backend:${backend}` : null;
}

/** How long after a key or a click a navigation still counts as that input. */
export const NAV_INPUT_WINDOW_MS = 1_000;

/**
 * Who caused a navigation, and whether it was already counted. The TUI
 * feeds it every key and click; any `ui_action` sent for that input
 * (a slash command, a menu node, a backend pick) marks it counted, so the
 * tab change the same input causes is not sent a second time.
 *
 * One key reaches several `useInput` listeners in one synchronous pass,
 * in whatever order they were registered: the editor's Enter can submit
 * `/tasks` (marking it counted) before TuiApp's own listener notes the
 * same key. So a new input only clears a mark set in an earlier pass;
 * a pass ends at the next microtask. The tab change the command causes
 * consumes the mark, so it suppresses exactly one change.
 */
export interface NavUiActionTracker {
  /** A key (`shortcut`) or a mouse press (`click`) arrived. */
  noteInput(via: "shortcut" | "click"): void;
  /** A `ui_action` was sent for the current input. */
  noteActed(): void;
  /** True when the current input already sent a `ui_action`. */
  acted(): boolean;
  /** The current input's tab change was skipped as already counted. */
  consumeActed(): void;
  /** `via` for a navigation now: the last input's, or `other` once it is stale. */
  via(): UiActionVia;
}

export function createNavUiActionTracker(
  now: () => number = Date.now,
  defer: (task: () => void) => void = queueMicrotask,
): NavUiActionTracker {
  let last: { via: "shortcut" | "click"; at: number } | null = null;
  let actedForInput = false;
  // Which synchronous pass we are in; bumped once per pass, after it.
  let pass = 0;
  let passEnding = false;
  let actedPass = -1;
  const currentPass = (): number => {
    if (!passEnding) {
      passEnding = true;
      defer(() => {
        pass += 1;
        passEnding = false;
      });
    }
    return pass;
  };
  return {
    noteInput(via) {
      last = { via, at: now() };
      if (actedPass !== currentPass()) actedForInput = false;
    },
    noteActed() {
      actedForInput = true;
      actedPass = currentPass();
    },
    acted: () => actedForInput,
    consumeActed() {
      actedForInput = false;
    },
    via: () => (last !== null && now() - last.at <= NAV_INPUT_WINDOW_MS ? last.via : "other"),
  };
}
