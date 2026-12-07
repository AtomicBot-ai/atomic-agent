import type { StarterSuggestion } from "./folder-listing.js";

/**
 * The fallback when the folder says nothing (it is empty, it is the home
 * folder, or it could not be read). None of them names anything on disk:
 * the home folder is never listed (ATO-4566).
 */
export const GENERIC_STARTER_SUGGESTIONS: readonly StarterSuggestion[] = [
  {
    id: "tidy-downloads",
    kind: "sort",
    title: "Tidy up my Downloads folder",
    prompt: "Sort the files in my Downloads folder into subfolders by type. Show me the plan before moving anything.",
    source: "generic",
  },
  {
    id: "write-script",
    kind: "code",
    title: "Write a small script",
    prompt: "Help me write a script that ",
    source: "generic",
  },
  {
    id: "research-topic",
    kind: "research",
    title: "Research a topic on the web",
    prompt: "Search the web and give me a short summary of ",
    source: "generic",
  },
];

/** "Summarise this folder": the folder-aware fallback for a folder with no stronger rule. */
export const SUMMARISE_FOLDER_SUGGESTION: StarterSuggestion = {
  id: "summarise-folder",
  kind: "folder",
  title: "Summarise this folder",
  prompt: "Summarise the files in this folder: what each one is for and anything that stands out.",
  source: "folder",
};
