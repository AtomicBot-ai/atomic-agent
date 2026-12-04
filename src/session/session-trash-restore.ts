import { readSessionArchived } from "./session-archived.js";
import type { SessionState } from "./session-state.js";
import type { SessionStore } from "./session-store.js";
import { putChatBackInFolder } from "./session-trash-folder.js";
import { readTrashPlace, type TrashPlace } from "./session-trash-place.js";

type RestoreStore = Pick<SessionStore, "load" | "setSessionTrashed" | "setSessionArchived">;

export interface TrashRestoreOutcome {
  /** The restored session. */
  state: SessionState;
  /** Where it sat when it went to Trash (`{}` when nothing was kept). */
  place: TrashPlace;
  /** Put back in its chat folder. */
  folder: boolean;
  /** Archived again. */
  archived: boolean;
}

/**
 * ATO-3925: take chat `id` out of Trash and put it back where it sat, the
 * way the desktop's Restore does (ATO-2747, Finder's Put Back): back in its
 * chat folder when that folder still exists, and archived again when it
 * was. The pin is the caller's to put back, since each client keeps its
 * own pins (`place.pinned`).
 *
 * `null` when there is no such session. The store throws through.
 */
export function restoreSessionFromTrash(
  store: RestoreStore,
  stateDir: string,
  id: string,
  now: number = Date.now(),
): TrashRestoreOutcome | null {
  const before = store.load(id);
  if (before === null) return null;
  const place = readTrashPlace(before.metadata);
  let state = store.setSessionTrashed(id, false, now);
  if (state === null) return null;
  const folder = place.folder !== undefined && putChatBackInFolder(stateDir, id, place.folder);
  let archived = false;
  if (place.archived === true && !readSessionArchived(state.metadata)) {
    state = store.setSessionArchived(id, true, now) ?? state;
    archived = readSessionArchived(state.metadata);
  }
  return { state, place, folder, archived };
}
