import type { SessionState } from "../../session/session-state.js";
import {
  choosePostReplyOffer,
  recordOfferDeclined,
  recordOfferShown,
  type PostReplyOfferKind,
} from "./post-reply-offer-policy.js";
import { readPostReplyOfferState, updatePostReplyOfferState } from "./post-reply-offer-store.js";
import { readPostReplyTurnFacts } from "./post-reply-turn-facts.js";
import { repeatCadenceLabel, suggestRepeatCadence, type RepeatCadence } from "./repeat-cadence.js";

/** One offer, ready to show: the question, one line under it, and what accepting needs. */
export interface PostReplyOffer {
  kind: PostReplyOfferKind;
  question: string;
  detail: string;
  /** `repeat_task` only: the cadence suggested first. */
  cadence?: RepeatCadence;
  /** `repeat_task` only: the request a scheduled task would repeat. */
  request?: string;
}

export interface PostReplyOfferServiceDeps {
  /** The shared state dir (`~/.atomic-agent`), read on every call. */
  stateDir(): string;
  /** `tasks.enabled`. */
  tasksEnabled(): boolean;
  /** A Telegram or Discord owner is paired. */
  channelConnected(): boolean;
  /** The Telegram owner is paired: a repeat task reports there. */
  telegramPaired(): boolean;
  now?: () => number;
}

export interface PostReplyOfferNextInput {
  /** The chat the reply belongs to; at most one offer per chat. */
  chatId: string;
  session: Pick<SessionState, "turns" | "status">;
  /** A turn is running or messages are queued for this chat. */
  busy: boolean;
  /** A step or time ceiling wrote the reply (`RunTurnResult.stopCause`). */
  stoppedByCeiling?: boolean;
}

export interface PostReplyOfferService {
  /**
   * The offer to show after the reply that just ended, or null. A show is
   * recorded before it is returned; one that cannot be recorded does not
   * happen.
   */
  next(input: PostReplyOfferNextInput): PostReplyOffer | null;
  /** "No thanks": never offered again (shared with the other surface). */
  decline(kind: PostReplyOfferKind): boolean;
}

/**
 * The post-reply offers (ATO-4569, ATO-4570), shared by the terminal and
 * `POST /api/offers/post-reply` for the desktop. Every rule lives in
 * `post-reply-offer-policy.ts`; this reads the live facts, records the
 * show and words the offer.
 */
export function createPostReplyOfferService(deps: PostReplyOfferServiceDeps): PostReplyOfferService {
  const now = deps.now ?? Date.now;
  // At most one offer per chat for this process's life.
  const offeredChats = new Set<string>();
  return {
    next(input) {
      const turn = readPostReplyTurnFacts(input.session, input.stoppedByCeiling ?? false);
      const at = now();
      const kind = choosePostReplyOffer({
        now: at,
        state: readPostReplyOfferState(deps.stateDir()),
        turn,
        busy: input.busy,
        shownInChat: offeredChats.has(input.chatId),
        channelConnected: safe(deps.channelConnected),
        tasksEnabled: safe(deps.tasksEnabled),
      });
      if (kind === null) return null;
      if (updatePostReplyOfferState(deps.stateDir(), (s) => recordOfferShown(s, kind, at)) === null) {
        return null;
      }
      offeredChats.add(input.chatId);
      return kind === "repeat_task"
        ? describeRepeatOffer(turn.request.trim(), safe(deps.telegramPaired))
        : describeConnectOffer();
    },
    decline(kind) {
      return updatePostReplyOfferState(deps.stateDir(), (s) => recordOfferDeclined(s, kind, now())) !== null;
    },
  };
}

export function describeRepeatOffer(request: string, telegramPaired: boolean): PostReplyOffer {
  const cadence = suggestRepeatCadence(request);
  return {
    kind: "repeat_task",
    question: `Repeat this ${repeatCadenceLabel(cadence)}?`,
    detail: telegramPaired
      ? "It runs at 9:00 as a scheduled task and sends the result to Telegram."
      : "It runs at 9:00 as a scheduled task; results wait in its own chat.",
    cadence,
    request,
  };
}

export function describeConnectOffer(): PostReplyOffer {
  return {
    kind: "connect_channel",
    question: "Get results like this in Telegram?",
    detail: "Pair a bot once; then you can message the agent and get scheduled results on your phone.",
  };
}

function safe(read: () => boolean): boolean {
  try {
    return read();
  } catch {
    return false;
  }
}
