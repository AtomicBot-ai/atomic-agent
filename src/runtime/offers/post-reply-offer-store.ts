import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  POST_REPLY_OFFERS_FILE,
  mergePostReplyOfferStates,
  parsePostReplyOfferState,
  type PostReplyOfferState,
} from "./post-reply-offer-policy.js";

/**
 * `<stateDir>/post-reply-offers.json`: when each post-reply offer was
 * shown and whether "no thanks" was pressed (ATO-4569, ATO-4570). The
 * terminal and the desktop share the state dir, so every write re-reads
 * the file and merges (a refusal on either side wins). Never throws.
 * Same shape and rules as the interview invite's file (ATO-1467).
 */
export function postReplyOffersPath(stateDir: string): string {
  return join(stateDir, POST_REPLY_OFFERS_FILE);
}

export function readPostReplyOfferState(stateDir: string): PostReplyOfferState {
  try {
    return parsePostReplyOfferState(JSON.parse(readFileSync(postReplyOffersPath(stateDir), "utf8")));
  } catch {
    // Missing until the first show or refusal.
    return parsePostReplyOfferState(null);
  }
}

/**
 * Apply `change` to the state as it is on disk now and write it back
 * (temp file + rename). Returns the written state, or null when it could
 * not be written: a show that cannot be recorded must not happen, since
 * an offer repeated after every reply is worse than none.
 */
export function updatePostReplyOfferState(
  stateDir: string,
  change: (state: PostReplyOfferState) => PostReplyOfferState,
): PostReplyOfferState | null {
  const current = readPostReplyOfferState(stateDir);
  const next = mergePostReplyOfferStates(current, change(current));
  const path = postReplyOffersPath(stateDir);
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
    return next;
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Nothing was written, or nothing can be removed.
    }
    return null;
  }
}
