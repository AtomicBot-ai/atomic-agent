import { basename, dirname, resolve, sep } from "node:path";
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

/**
 * Whether `dir` is too broad to list: the home folder itself, a folder
 * above it (`/Users`), or a filesystem root. Those get the generic
 * suggestions without a single name being read (ATO-4566: never scan the
 * whole home folder).
 */
export function isBroadFolder(dir: string, homeDir: string): boolean {
  const d = resolve(dir);
  if (dirname(d) === d) return true;
  if (homeDir.length === 0) return false;
  const home = resolve(homeDir);
  return d === home || home.startsWith(d.endsWith(sep) ? d : d + sep);
}

/** Three first tasks for the empty chat in `dir`. Never throws. */
export async function suggestStartersForFolder(
  input: SuggestStartersInput,
): Promise<StarterSuggestionsResult> {
  const dir = resolve(input.dir);
  const folderName = dirname(dir) === dir ? "" : basename(dir);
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
