/**
 * What a terminal `ui_action` may carry. Same property names and `via`
 * words as the desktop's `ui_action` (`desktop/main/analytics/catalog.ts`,
 * `UI_VIA` in `catalog-values.ts`), so the two surfaces union on
 * `action` + `via`.
 *
 * `action` is either a built-in slash command (`/report`, ATO-1465) or a
 * navigation act (ATO-4756): `tab:<id>`, `menu:<id>`, `backend:<id>`,
 * where the TUI takes every tail from a registry in code. Anything else
 * is dropped here as a second guard.
 */
export type UiActionVia = "slash" | "palette" | "menu" | "click" | "shortcut" | "other";

export const UI_ACTION_VIA: readonly UiActionVia[] = [
  "slash",
  "palette",
  "menu",
  "click",
  "shortcut",
  "other",
];

/** A built-in slash command name: `/report`, `/discord`, `/runmode`. */
const SLASH_ACTION = /^\/[a-z][a-z0-9-]{0,31}$/;

/** `tab:models`, `menu:go.manage.tasks`, `backend:fusion`. */
const NAV_ACTION = /^(tab|menu|backend):[a-z][a-z0-9._-]{0,47}$/;

export function isUiActionWord(action: string): boolean {
  return SLASH_ACTION.test(action) || NAV_ACTION.test(action);
}

/** A navigation act (`tab:` / `menu:` / `backend:`), the only words the cap counts. */
export function isNavigationAction(action: string): boolean {
  return NAV_ACTION.test(action);
}

/**
 * The desktop caps `ui_action` at 200 per app session
 * (desktop/ANALYTICS.md); the terminal caps its navigation acts at 200
 * per process. Slash commands stay uncapped, as before ATO-4756.
 */
export const UI_ACTION_CAP_PER_RUN = 200;

export interface UiActionCap {
  /** True while another `ui_action` may be sent. */
  allows(): boolean;
  /** One `ui_action` was sent. */
  count(): void;
}

export function createUiActionCap(limit = UI_ACTION_CAP_PER_RUN): UiActionCap {
  let sent = 0;
  return {
    allows: () => sent < limit,
    count() {
      sent += 1;
    },
  };
}
