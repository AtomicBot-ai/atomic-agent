/*
 * ATO-3925: where a chat sat when it went to Trash, so a restore from any
 * client puts it back there, as Finder's Put Back does.
 *
 * The desktop has kept this since ATO-2747, but only in its own
 * `userData/chat-trash.json`, which the terminal cannot read. Kept here,
 * in the session's own metadata (`trashedPlace`), the terminal's
 * `/sessions --restore` can put the chat back the same way the desktop's
 * Restore does. Every field is optional: a chat trashed before this
 * carries no `trashedPlace` and restores to the main list, as an old
 * desktop entry does.
 *
 *   pinned    the chat was pinned (the client that trashed it says so)
 *   archived  the chat was archived (`session-archived.ts`)
 *   folder    the chat folder it was in (`<stateDir>/chat-folders.json`)
 */

export const SESSION_TRASH_PLACE_METADATA_KEY = "trashedPlace";

/** Where the chat sat; the same three fields as the desktop's `TrashPlace`. */
export interface TrashPlace {
  pinned?: true;
  archived?: true;
  folder?: string;
}

/** The desktop's folder ids (`desktop/main/chat-folders.ts`). */
const FOLDER_ID_RE = /^f[a-z0-9]{1,24}$/;

/** The well-formed fields of `raw`; `{}` for anything else. */
export function coerceTrashPlace(raw: unknown): TrashPlace {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const { pinned, archived, folder } = raw as Record<string, unknown>;
  const out: TrashPlace = {};
  if (pinned === true) out.pinned = true;
  if (archived === true) out.archived = true;
  if (typeof folder === "string" && FOLDER_ID_RE.test(folder)) out.folder = folder;
  return out;
}

/** Whether `place` says anything at all. */
export function isEmptyTrashPlace(place: TrashPlace): boolean {
  return place.pinned !== true && place.archived !== true && place.folder === undefined;
}

/** The place stored on a session, `{}` when none. */
export function readTrashPlace(metadata: Record<string, unknown> | undefined): TrashPlace {
  return coerceTrashPlace(metadata?.[SESSION_TRASH_PLACE_METADATA_KEY]);
}

/** Both places in one: a field either one has. */
export function mergeTrashPlaces(a: TrashPlace, b: TrashPlace): TrashPlace {
  return coerceTrashPlace({ ...b, ...a, folder: a.folder ?? b.folder });
}

/**
 * `metadata` with `place` stored, or with no `trashedPlace` key when
 * `place` is null or empty.
 */
export function withTrashPlaceMetadata(
  metadata: Record<string, unknown> | undefined,
  place: TrashPlace | null,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...metadata };
  if (place === null || isEmptyTrashPlace(place)) delete next[SESSION_TRASH_PLACE_METADATA_KEY];
  else next[SESSION_TRASH_PLACE_METADATA_KEY] = { ...coerceTrashPlace(place) };
  return next;
}
