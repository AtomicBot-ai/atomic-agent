import { MESSAGE_ERROR_CATEGORIES } from "./message-error-category.js";
import { isNavigationAction, isUiActionWord } from "./ui-action-words.js";

/**
 * The last actions of a run, for `app_closed.last_actions` (ATO-4755):
 * an in-memory ring of the newest {@link RECENT_ACTIONS_LIMIT} words,
 * oldest first. Only words built by the helpers below go in, each from a
 * closed list, in the desktop's vocabulary (desktop
 * `main/analytics/last-actions.ts`, #2303): `cmd:<name>` for a slash
 * command (no leading slash), a navigation `ui_action` word as sent
 * (`tab:` / `menu:` / `backend:`), `onb:<step>`, `turn:<outcome>` with
 * `/<error_category>` on a failed turn, and `download:<result>`. The
 * terminal's turn outcomes are `message_sent`'s; the desktop's are
 * `chat_turn_ui`'s. Never text, never an id. Nothing is written to disk.
 */
export const RECENT_ACTIONS_LIMIT = 15;

export interface RecentActions {
  /** Add a word; `null` (a word outside its list) is ignored. */
  push(word: string | null): void;
  /** The kept words, oldest first. */
  list(): readonly string[];
}

export function createRecentActions(limit = RECENT_ACTIONS_LIMIT): RecentActions {
  const words: string[] = [];
  return {
    push(word) {
      if (word === null) return;
      words.push(word);
      if (words.length > limit) words.splice(0, words.length - limit);
    },
    list: () => [...words],
  };
}

const MESSAGE_OUTCOMES = ["reply", "finish", "max_steps", "cancelled", "failed"];
const DOWNLOAD_RESULTS = ["ok", "failed", "cancelled"];
const STEP = /^[a-z][a-z_]{0,31}$/;

/**
 * `cmd:<name>` for a slash command `ui_action` (`/report` -> `cmd:report`),
 * a navigation word as sent, else `null`.
 */
export function uiActionWord(action: string): string | null {
  if (!isUiActionWord(action)) return null;
  return isNavigationAction(action) ? action : `cmd:${action.slice(1)}`;
}

/** `onb:<step>` for a step-shaped word, else `null`. */
export function onboardingStepWord(step: string): string | null {
  return STEP.test(step) ? `onb:${step}` : null;
}

/**
 * `turn:<outcome>` for a `message_sent` outcome, else `null`; a failed
 * turn with a known category reads `turn:failed/<error_category>`.
 */
export function messageOutcomeWord(outcome: string | undefined, errorCategory?: string): string | null {
  if (outcome === undefined || !MESSAGE_OUTCOMES.includes(outcome)) return null;
  const category =
    outcome === "failed" && errorCategory !== undefined &&
    (MESSAGE_ERROR_CATEGORIES as readonly string[]).includes(errorCategory)
      ? `/${errorCategory}`
      : "";
  return `turn:${outcome}${category}`;
}

/** `download:<result>` for a `model_download_finished` result, else `null`. */
export function downloadResultWord(result: string): string | null {
  return DOWNLOAD_RESULTS.includes(result) ? `download:${result}` : null;
}
