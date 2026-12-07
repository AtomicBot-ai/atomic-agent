/**
 * ATO-4566 — the empty chat's starter cards made specific to the working
 * folder, from the running agent (src/http/route-starter-suggestions.ts):
 *
 *   agent:starterSuggestions  GET /api/starter-suggestions?dir=<folder>
 *
 * The agent reads only the names at the top of that folder, never the
 * home folder, never a file's contents, and calls no model. The answer is
 * `{ok, data}` or `{ok:false, error, unsupported}` like the idea routes
 * (ideas-ipc.ts): `unsupported` is an agent from before the route, and
 * the window then keeps its generic cards.
 */

import { ipcMain } from "electron";
import { ideaCall, type IdeaAnswer } from "./ideas-ipc.js";

export interface StarterSuggestionsIpcDeps {
  client: { starterSuggestions: (dir: string) => Promise<unknown> };
}

/** An absolute folder path the window may ask about, or null. */
export function cleanStarterDir(dir: unknown): string | null {
  if (typeof dir !== "string" || dir.length === 0 || dir.length > 4096) return null;
  if (/[\r\n\x00]/.test(dir)) return null;
  return dir.startsWith("/") || /^[A-Za-z]:[\\/]/.test(dir) || dir.startsWith("\\\\") ? dir : null;
}

export function wireStarterSuggestionsIpc(deps: StarterSuggestionsIpcDeps): void {
  const refuse: IdeaAnswer = { ok: false, error: "an absolute folder is required", unsupported: false };
  ipcMain.handle("agent:starterSuggestions", (_event, dir: unknown) => {
    const clean = cleanStarterDir(dir);
    return clean ? ideaCall(() => deps.client.starterSuggestions(clean)) : refuse;
  });
}
