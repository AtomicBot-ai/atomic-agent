/**
 * Post-reply offers (ATO-4569, ATO-4570): one quiet line after a good
 * answer that gives the person a reason to come back.
 *
 *  - `repeat_task`: "Repeat this every day at 09:00?" after a request whose
 *    tools all ran fine, turned into a scheduled task on accept;
 *  - `connect_channel`: "Get results in Telegram?" after a good answer,
 *    while no Telegram or Discord owner is paired.
 *
 * This file holds every rule about WHEN an offer may show, as pure
 * functions over plain values, so the terminal and the desktop (through
 * `POST /api/offers/post-reply`) decide the same way. Nadya's decision
 * (07.12.2026), per offer: at most once a week, at most 3 times in
 * total, never again after "no thanks". On top: never two offers in one
 * reply, at most one offer per chat, never while a turn is running.
 *
 * The state lives in `<stateDir>/post-reply-offers.json`, the folder the
 * terminal and the desktop share, so a refusal in one is respected by
 * the other.
 */

export const POST_REPLY_OFFER_KINDS = ["repeat_task", "connect_channel"] as const;
export type PostReplyOfferKind = (typeof POST_REPLY_OFFER_KINDS)[number];

/** State file name, inside the shared state dir. */
export const POST_REPLY_OFFERS_FILE = "post-reply-offers.json";

export const OFFER_COOLDOWN_DAYS = 7;
export const OFFER_MAX_SHOWS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PostReplyOfferHistory {
  /** ms epoch of every show, oldest first. */
  shownAt: number[];
  /** ms epoch of "no thanks"; null while it was never pressed. */
  declinedAt: number | null;
}

export type PostReplyOfferState = Record<PostReplyOfferKind, PostReplyOfferHistory>;

export function emptyPostReplyOfferState(): PostReplyOfferState {
  return {
    repeat_task: { shownAt: [], declinedAt: null },
    connect_channel: { shownAt: [], declinedAt: null },
  };
}

/**
 * Read the state file's JSON. Anything malformed reads as "nothing yet",
 * except that a `declinedAt` present in any truthy form counts: a
 * refusal must not be lost to a corrupt field.
 */
export function parsePostReplyOfferState(raw: unknown): PostReplyOfferState {
  const state = emptyPostReplyOfferState();
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return state;
  const obj = raw as Record<string, unknown>;
  for (const kind of POST_REPLY_OFFER_KINDS) {
    state[kind] = parseHistory(obj[kind]);
  }
  return state;
}

function parseHistory(raw: unknown): PostReplyOfferHistory {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { shownAt: [], declinedAt: null };
  }
  const obj = raw as Record<string, unknown>;
  const shownAt = Array.isArray(obj.shownAt)
    ? obj.shownAt
      .filter((t): t is number => typeof t === "number" && Number.isFinite(t))
      .sort((a, b) => a - b)
    : [];
  const declined = obj.declinedAt;
  const declinedAt =
    typeof declined === "number" && Number.isFinite(declined)
      ? declined
      : declined === null || declined === undefined || declined === false
        ? null
        : 0;
  return { shownAt, declinedAt };
}

/**
 * Fold two copies of the state (the file now, and this process's view)
 * into one: every show is kept once, and a refusal on either side wins.
 */
export function mergePostReplyOfferStates(
  a: PostReplyOfferState,
  b: PostReplyOfferState,
): PostReplyOfferState {
  const out = emptyPostReplyOfferState();
  for (const kind of POST_REPLY_OFFER_KINDS) {
    const shownAt = [...new Set([...a[kind].shownAt, ...b[kind].shownAt])].sort((x, y) => x - y);
    const declines = [a[kind].declinedAt, b[kind].declinedAt].filter((t): t is number => t !== null);
    out[kind] = { shownAt, declinedAt: declines.length ? Math.min(...declines) : null };
  }
  return out;
}

export function recordOfferShown(
  state: PostReplyOfferState,
  kind: PostReplyOfferKind,
  now: number,
): PostReplyOfferState {
  const change = emptyPostReplyOfferState();
  change[kind].shownAt.push(now);
  return mergePostReplyOfferStates(state, change);
}

export function recordOfferDeclined(
  state: PostReplyOfferState,
  kind: PostReplyOfferKind,
  now: number,
): PostReplyOfferState {
  const change = emptyPostReplyOfferState();
  change[kind].declinedAt = now;
  return mergePostReplyOfferStates(state, change);
}

/** How the turn that just ended went, as plain values. */
export interface PostReplyTurnFacts {
  /** The turn ended with a final reply (not stopped, failed or cancelled). */
  replied: boolean;
  /** A step or time ceiling wrote the reply, not the model. */
  stoppedByCeiling: boolean;
  /** Tool results that came back ok in this turn. */
  okTools: number;
  /** Tool results that came back as errors in this turn. */
  failedTools: number;
  /** The request that opened the turn; empty when there is none. */
  request: string;
}

/** Everything the rule needs, as plain values. */
export interface PostReplyOfferContext {
  now: number;
  state: PostReplyOfferState;
  turn: PostReplyTurnFacts;
  /** A turn is running or messages are queued for this chat. */
  busy: boolean;
  /** An offer was already shown in this chat. */
  shownInChat: boolean;
  /** A Telegram or Discord owner is paired. */
  channelConnected: boolean;
  /** `tasks.enabled`: scheduled tasks exist at all. */
  tasksEnabled: boolean;
}

export type PostReplyOfferBlock =
  | "busy"
  | "shown_in_chat"
  | "no_reply"
  | "ceiling"
  | "declined"
  | "max_shows"
  | "cooldown"
  | "no_tools"
  | "tool_failed"
  | "no_request"
  | "tasks_off"
  | "connected";

/** Longest request that is offered as a schedule; a longer one is a one-off job. */
export const REPEAT_REQUEST_MAX_CHARS = 2000;

/** Why `kind` may not show right now, or null when it may. */
export function postReplyOfferBlockedBy(
  kind: PostReplyOfferKind,
  ctx: PostReplyOfferContext,
): PostReplyOfferBlock | null {
  if (ctx.busy) return "busy";
  if (ctx.shownInChat) return "shown_in_chat";
  if (!ctx.turn.replied) return "no_reply";
  if (ctx.turn.stoppedByCeiling) return "ceiling";
  const history = ctx.state[kind];
  if (history.declinedAt !== null) return "declined";
  if (history.shownAt.length >= OFFER_MAX_SHOWS) return "max_shows";
  const last = history.shownAt.length ? (history.shownAt[history.shownAt.length - 1] ?? null) : null;
  // A show "in the future" (the clock went back) still counts as recent.
  if (last !== null && ctx.now - last < OFFER_COOLDOWN_DAYS * DAY_MS) return "cooldown";
  if (kind === "repeat_task") {
    if (!ctx.tasksEnabled) return "tasks_off";
    if (ctx.turn.okTools < 1) return "no_tools";
    if (ctx.turn.failedTools > 0) return "tool_failed";
    const request = ctx.turn.request.trim();
    if (request.length === 0 || request.length > REPEAT_REQUEST_MAX_CHARS) return "no_request";
    return null;
  }
  if (ctx.channelConnected) return "connected";
  return null;
}

/**
 * The one offer to show after this reply, or null. A task that worked
 * is the stronger moment, so `repeat_task` goes first; the two never
 * show together.
 */
export function choosePostReplyOffer(ctx: PostReplyOfferContext): PostReplyOfferKind | null {
  for (const kind of POST_REPLY_OFFER_KINDS) {
    if (postReplyOfferBlockedBy(kind, ctx) === null) return kind;
  }
  return null;
}
