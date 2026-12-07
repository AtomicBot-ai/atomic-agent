import { realpathSync } from "node:fs";
import { basename, dirname, posix, resolve, win32 } from "node:path";
import { displayName } from "./display-name.js";
import { buildStarterSuggestions } from "./build-starter-suggestions.js";
import { GENERIC_STARTER_SUGGESTIONS } from "./generic-starter-suggestions.js";
import { listFolderNames } from "./list-folder-names.js";
import type { FolderListing, StarterSuggestion } from "./folder-listing.js";

/** What the empty chat offers for one working folder. */
export interface StarterSuggestionsResult {
  /** The folder the suggestions are for, resolved. */
  dir: string;
  /** Its last path segment, for "Try in Downloads". Empty for a root. */
  folderName: string;
  /** True when at least one suggestion came from the folder's own names. */
  specific: boolean;
  suggestions: StarterSuggestion[];
}

export interface SuggestStartersInput {
  dir: string;
  homeDir: string;
  /** Injected in tests; the real one reads names only, bounded. */
  list?: (dir: string) => Promise<FolderListing>;
}

/** The real path when it can be read, the lexical one otherwise. */
function canonical(path: string, p: typeof posix): string {
  const lexical = p.resolve(path);
  try {
    return p.resolve(realpathSync.native(lexical));
  } catch {
    return lexical;
  }
}

/**
 * Whether `dir` is too broad to list: the home folder itself, a folder
 * above it (`/Users`), or a filesystem root. Those get the generic
 * suggestions without a single name being read (ATO-4566: never scan the
 * whole home folder). Both sides are resolved through symlinks first, so
 * a link to the home folder is the home folder; on Windows the compare
 * ignores case and separator style (`c:/users/bob` is `C:\Users\Bob`).
 */
export function isBroadFolder(
  dir: string,
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const p = platform === "win32" ? win32 : posix;
  const fold = (s: string): string => (platform === "win32" ? s.replace(/\//g, "\\").toLowerCase() : s);
  const d = fold(canonical(dir, p));
  if (p.dirname(d) === d) return true;
  if (homeDir.length === 0) return false;
  const home = fold(canonical(homeDir, p));
  return d === home || home.startsWith(d.endsWith(p.sep) ? d : d + p.sep);
}

/** Three first tasks for the empty chat in `dir`. Never throws. */
export async function suggestStartersForFolder(
  input: SuggestStartersInput,
): Promise<StarterSuggestionsResult> {
  const dir = resolve(input.dir);
  // Sanitised here: "Try in …" draws it, so an OSC or bidi character in a
  // folder name must never reach the terminal.
  const folderName = dirname(dir) === dir ? "" : displayName(basename(dir));
  if (isBroadFolder(dir, input.homeDir)) {
    return { dir, folderName, specific: false, suggestions: [...GENERIC_STARTER_SUGGESTIONS] };
  }
  const listing = await (input.list ?? listFolderNames)(dir).catch(
    (): FolderListing => ({ entries: [], truncated: false }),
  );
  const suggestions = buildStarterSuggestions(folderName, listing);
  return {
    dir,
    folderName,
    specific: suggestions.some((s) => s.source === "folder"),
    suggestions,
  };
}
