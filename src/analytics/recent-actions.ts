import { isUiActionWord } from "./ui-action-words.js";

/**
 * The last actions of a run, for `app_closed.last_actions` (ATO-4755):
 * an in-memory ring of the newest {@link RECENT_ACTIONS_LIMIT} words,
 * oldest first. Only words built by the helpers below go in, each from a
 * closed list: a `ui_action` word (a slash command name or a
 * `tab:` / `menu:` / `backend:` act), `onboarding:<step>`,
 * `msg:<outcome>` and `download:<result>`. Never text, never an id.
 * Nothing is written to disk.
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

/** A `ui_action` word as sent, else `null`. */
export function uiActionWord(action: string): string | null {
  return isUiActionWord(action) ? action : null;
}

/** `onboarding:<step>` for a step-shaped word, else `null`. */
export function onboardingStepWord(step: string): string | null {
  return STEP.test(step) ? `onboarding:${step}` : null;
}

/** `msg:<outcome>` for a `message_sent` outcome, else `null`. */
export function messageOutcomeWord(outcome: string | undefined): string | null {
  return outcome !== undefined && MESSAGE_OUTCOMES.includes(outcome) ? `msg:${outcome}` : null;
}

/** `download:<result>` for a `model_download_finished` result, else `null`. */
export function downloadResultWord(result: string): string | null {
  return DOWNLOAD_RESULTS.includes(result) ? `download:${result}` : null;
}
