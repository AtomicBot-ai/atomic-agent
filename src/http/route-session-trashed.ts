import { readSessionArchived } from "../session/session-archived.js";
import { readChatFolderOf } from "../session/session-trash-folder.js";
import {
  coerceTrashPlace,
  mergeTrashPlaces,
  readTrashPlace,
  type TrashPlace,
} from "../session/session-trash-place.js";
import { readSessionTrashed } from "../session/session-trashed.js";
import { openaiError } from "./openai-errors.js";
import {
  readJsonBody,
  sendError,
  sendJson,
  type HttpHandler,
} from "./request-context.js";

/**
 * `POST /api/sessions/{id}/trashed`: move a chat to the desktop's Trash or
 * out of it (ATO-2332): `{ trashed: true | false }`.
 *
 * The flag is `metadata.trashed` on the stored session (`session-trashed.ts`).
 * While it is set, `memory.sessions.search` and its hit read leave the chat
 * out, as they would a deleted one; the desktop deletes it for good after
 * 30 days in Trash. `trashed` must be a boolean (`400` otherwise); `404` for
 * a session that is not stored. `updatedAt` is not touched.
 *
 * ATO-3925: a move to Trash keeps where the chat sat (`trashedPlace`,
 * `session-trash-place.ts`): an optional `place: { pinned?, archived?,
 * folder? }` from the client, plus what the agent sees itself, the chat's
 * folder in the shared `chat-folders.json` and its archive flag. A move out
 * answers with that `place`, so the client can put the chat back; the
 * agent does not move it itself, the desktop's Restore does (ATO-2747) and
 * the terminal's `/sessions --restore` does through the same core code.
 */
export function createSetSessionTrashedHandler(): HttpHandler {
  return async (req, res, ctx) => {
    const id = ctx.params.id;
    if (!id) {
      sendError(res, 400, openaiError("session id is required"));
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody<Record<string, unknown>>(req);
    } catch (err) {
      sendError(
        res,
        400,
        openaiError(err instanceof Error ? err.message : "invalid body"),
      );
      return;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      sendError(res, 400, openaiError("body must be a JSON object"));
      return;
    }
    if (typeof body.trashed !== "boolean") {
      sendError(res, 400, openaiError("trashed must be true or false"));
      return;
    }
    const store = ctx.runtime.sessionStore;
    const current = store.load(id);
    if (current === null) {
      sendError(res, 404, openaiError(`session not found: ${id}`));
      return;
    }
    const place: TrashPlace = body.trashed
      ? mergeTrashPlaces(coerceTrashPlace(body.place), {
          ...(readSessionArchived(current.metadata) ? { archived: true } : {}),
          ...placeFolder(readChatFolderOf(ctx.runtime.config.paths.stateDir, id)),
        })
      : readTrashPlace(current.metadata);
    const saved = store.setSessionTrashed(id, body.trashed, Date.now(), place);
    if (saved === null) {
      sendError(res, 404, openaiError(`session not found: ${id}`));
      return;
    }
    sendJson(res, 200, {
      id,
      trashed: readSessionTrashed(saved.metadata),
      ...(body.trashed ? {} : { place }),
    });
  };
}

function placeFolder(folder: string | undefined): TrashPlace {
  return folder === undefined ? {} : { folder };
}
