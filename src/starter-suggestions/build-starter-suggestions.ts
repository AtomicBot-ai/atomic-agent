import { classifyFileName, isProjectMarker, type FileCategory } from "./classify-file-name.js";
import { displayName } from "./display-name.js";
import {
  GENERIC_STARTER_SUGGESTIONS,
  SUMMARISE_FOLDER_SUGGESTION,
} from "./generic-starter-suggestions.js";
import type { FolderListing, StarterSuggestion } from "./folder-listing.js";

/** How many suggestions every surface shows. */
export const STARTER_SUGGESTION_COUNT = 3;
/** Loose files at which "sort them" is worth offering. */
export const SORT_FILES_MIN = 15;
/** Images at which "group them" is worth offering. */
export const GROUP_IMAGES_MIN = 5;
/** Installers and archives at which "clean them up" is worth offering. */
export const CLEANUP_MIN = 3;

interface Tally {
  files: number;
  byCategory: Map<FileCategory, string[]>;
  project: boolean;
}

function tally(listing: FolderListing): Tally {
  const byCategory = new Map<FileCategory, string[]>();
  let files = 0;
  let project = false;
  for (const entry of listing.entries) {
    if (isProjectMarker(entry.name)) project = true;
    if (entry.kind !== "file" || entry.name.startsWith(".")) continue;
    files += 1;
    const category = classifyFileName(entry.name);
    // A README is the project's, not a document to summarise.
    if (category === "document" && isProjectMarker(entry.name)) continue;
    const names = byCategory.get(category) ?? [];
    names.push(entry.name);
    byCategory.set(category, names);
  }
  return { files, byCategory, project };
}

/** "214" or, past the listing cap, "1000+". */
function count(n: number, truncated: boolean): string {
  return truncated ? `${n}+` : String(n);
}

function folderRule(
  id: string,
  kind: StarterSuggestion["kind"],
  title: string,
  prompt: string,
): StarterSuggestion {
  return { id, kind, title, prompt, source: "folder" };
}

/** Single file or several: the title and prompt for summarising them. */
function summariseRule(
  id: string,
  kind: StarterSuggestion["kind"],
  names: readonly string[],
  plural: string,
  truncated: boolean,
): StarterSuggestion {
  if (names.length === 1) {
    const name = displayName(names[0]!);
    return folderRule(id, kind, `Summarise ${name}`, `Summarise ${name}: the main points in a few lines.`);
  }
  const n = count(names.length, truncated);
  return folderRule(
    id,
    kind,
    `Summarise the ${n} ${plural} here`,
    `Summarise the ${plural} in this folder, one short paragraph each.`,
  );
}

/**
 * Three first tasks for the empty chat, built from the names at the top
 * of the working folder (ATO-4566). Pure: the listing is read elsewhere,
 * and nothing here opens a file. Rules run in a fixed order, each at
 * most once; whatever is left is filled from the generic list, so the
 * answer is always exactly {@link STARTER_SUGGESTION_COUNT} long.
 */
export function buildStarterSuggestions(
  folderName: string,
  listing: FolderListing,
): StarterSuggestion[] {
  const { files, byCategory, project } = tally(listing);
  const folder = displayName(folderName) || "this folder";
  const names = (c: FileCategory): string[] => byCategory.get(c) ?? [];
  const picks: StarterSuggestion[] = [];

  if (project) {
    picks.push(folderRule(
      "explain-project",
      "project",
      "Explain this project",
      "Explain this project: what it does, how the code is laid out and how to run it.",
    ));
  }
  if (!project && files >= SORT_FILES_MIN) {
    const n = count(files, listing.truncated);
    picks.push(folderRule(
      "sort-files",
      "sort",
      `Sort the ${n} files in ${folder}`,
      `Sort the ${n} files in this folder into subfolders by type. Show me the plan before moving anything.`,
    ));
  }
  if (names("pdf").length > 0) {
    picks.push(summariseRule("summarise-pdfs", "pdf", names("pdf"), "PDFs", listing.truncated));
  }
  const sheets = names("spreadsheet");
  if (sheets.length === 1) {
    const name = displayName(sheets[0]!);
    picks.push(folderRule("read-spreadsheet", "spreadsheet", `Find what stands out in ${name}`,
      `Read ${name} and tell me what stands out: totals, trends and anything odd.`));
  } else if (sheets.length > 1) {
    picks.push(folderRule("read-spreadsheets", "spreadsheet",
      `Compare the ${count(sheets.length, listing.truncated)} spreadsheets here`,
      "Read the spreadsheets in this folder and tell me what each one holds and what stands out."));
  }
  if (names("document").length > 0) {
    picks.push(summariseRule("summarise-documents", "document", names("document"), "documents", listing.truncated));
  }
  if (!project && names("image").length >= GROUP_IMAGES_MIN) {
    const n = count(names("image").length, listing.truncated);
    picks.push(folderRule("group-images", "image", `Group the ${n} images into folders`,
      "Group the images in this folder into subfolders by date. Show me the plan before moving anything."));
  }
  if (names("installer").length + names("archive").length >= CLEANUP_MIN) {
    picks.push(folderRule("cleanup-installers", "cleanup", "Find old installers and archives",
      "List the installers and archives in this folder with their sizes, and say which look safe to delete. Do not delete anything."));
  }
  if (listing.entries.length > 0 && !project) picks.push(SUMMARISE_FOLDER_SUGGESTION);

  const out = picks.slice(0, STARTER_SUGGESTION_COUNT);
  for (const generic of GENERIC_STARTER_SUGGESTIONS) {
    if (out.length >= STARTER_SUGGESTION_COUNT) break;
    out.push(generic);
  }
  return out;
}
