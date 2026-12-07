import { homedir } from "node:os";

import { openaiError } from "./openai-errors.js";
import { sendError, sendJson, type HttpHandler } from "./request-context.js";
import { checkWorkingDir, refuseDeviceFolder } from "./session-working-dir.js";
import { suggestStartersForFolder } from "../starter-suggestions/index.js";

/**
 * `GET /api/starter-suggestions?dir=<absolute folder>` (ATO-4566): three
 * first tasks for the empty chat in that folder, for the desktop's
 * starter cards. The same builder the TUI splash uses, so both surfaces
 * offer the same tasks for the same folder.
 *
 * Answers `{ dir, folderName, specific, suggestions }`; `specific` is
 * false when every suggestion is the generic fallback (the folder is
 * empty, unreadable, the home folder or above it). Only the names at the
 * top of the folder are read (src/starter-suggestions/README.md).
 *
 * `400` for a missing, relative or absent folder. `403
 * device_cannot_change_folder` for a paired phone: the answer quotes
 * file names from this computer, and only this computer picks folders
 * (ATO-2308).
 */
export function createStarterSuggestionsHandler(
  homeDir: () => string = homedir,
): HttpHandler {
  return async (req, res, ctx) => {
    if (refuseDeviceFolder(res, ctx, "dir")) return;
    const url = new URL(req.url ?? "/", "http://localhost");
    const check = checkWorkingDir(url.searchParams.get("dir") ?? "");
    if (!check.ok) {
      sendError(res, 400, openaiError(check.error.replace(/^workingDir/, "dir"), "invalid_request_error", "dir"));
      return;
    }
    const result = await suggestStartersForFolder({ dir: check.dir, homeDir: homeDir() });
    sendJson(res, 200, result);
  };
}
