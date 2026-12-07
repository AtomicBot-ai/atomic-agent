import {
  foldersFilePath,
  readFoldersFile,
  writeGroupingFile,
} from "../import/grouping.js";

/**
 * ATO-3925: the chat-folder half of a Trash place.
 *
 * Chat folders live in `<stateDir>/chat-folders.json`, the file the
 * desktop and the terminal share (ATO-1034). The desktop takes a chat out
 * of it when the chat goes to Trash (`folderForget`), so the folder has to
 * be read before that, and written back on a restore.
 *
 * Read and written with the import grouping's own reader and writer
 * (`src/import/grouping.ts`), the one other place the agent writes this
 * file: whole-file through a temp file, owner-only, a file that does not
 * parse is never written over.
 */

/** The folder `sessionId` is in now, or undefined (none, no file, unreadable). */
export function readChatFolderOf(stateDir: string, sessionId: string): string | undefined {
  try {
    const fid = readFoldersFile(stateDir).chats[sessionId];
    return typeof fid === "string" ? fid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Put `sessionId` back in folder `folderId`. Done only when that folder
 * still exists and the chat has no place in the file now: a folder deleted
 * meanwhile is skipped, as the desktop's Put Back skips it, and a chat the
 * person filed again (or took out of every folder, `null`) is theirs.
 * Returns whether the file changed. Never throws.
 */
export function putChatBackInFolder(stateDir: string, sessionId: string, folderId: string): boolean {
  try {
    const file = readFoldersFile(stateDir);
    if (!file.folders.some((folder) => folder.id === folderId)) return false;
    if (sessionId in file.chats) return false;
    file.chats[sessionId] = folderId;
    writeGroupingFile(foldersFilePath(stateDir), file);
    return true;
  } catch {
    return false;
  }
}
