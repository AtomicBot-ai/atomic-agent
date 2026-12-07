/** One name at the top of a folder, and whether it is a folder itself. */
export interface FolderEntry {
  name: string;
  kind: "file" | "dir";
}

/**
 * The names at the top of a folder. `truncated` is true when the listing
 * stopped at its cap, so a count built from it is a lower bound.
 */
export interface FolderListing {
  entries: readonly FolderEntry[];
  truncated: boolean;
}

/** A suggested first task for the empty chat (ATO-4566). */
export interface StarterSuggestion {
  /** Stable per rule (`explain-project`, `sort-files`, ...), for keys and tests. */
  id: string;
  /** Which icon a surface draws for it. */
  kind: StarterSuggestionKind;
  /** The short line shown on the card or row. */
  title: string;
  /** What picking it puts in the composer. Never sent by itself. */
  prompt: string;
  /** `folder` when built from the folder's names, `generic` for the fallback. */
  source: "folder" | "generic";
}

export type StarterSuggestionKind =
  | "project"
  | "sort"
  | "pdf"
  | "spreadsheet"
  | "document"
  | "image"
  | "cleanup"
  | "folder"
  | "code"
  | "research";
