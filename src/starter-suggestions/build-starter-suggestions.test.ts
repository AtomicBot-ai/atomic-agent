import { describe, expect, it } from "vitest";
import {
  buildStarterSuggestions,
  STARTER_SUGGESTION_COUNT,
} from "./build-starter-suggestions.js";
import type { FolderEntry, FolderListing } from "./folder-listing.js";

function files(...names: string[]): FolderEntry[] {
  return names.map((name) => ({ name, kind: "file" as const }));
}

function listing(entries: FolderEntry[], truncated = false): FolderListing {
  return { entries, truncated };
}

function many(prefix: string, ext: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => `${prefix}${i}.${ext}`);
}

describe("buildStarterSuggestions", () => {
  it("always answers exactly three", () => {
    expect(buildStarterSuggestions("x", listing([]))).toHaveLength(STARTER_SUGGESTION_COUNT);
    const busy = files(...many("a", "pdf", 20), ...many("b", "csv", 3), ...many("c", "png", 9), "x.zip", "y.dmg", "z.exe");
    expect(buildStarterSuggestions("Downloads", listing(busy))).toHaveLength(STARTER_SUGGESTION_COUNT);
  });

  it("offers to sort a full Downloads folder by its real count", () => {
    const entries = files(...many("a", "bin", 200), ...many("b", "pdf", 12), "c.png", "d.png");
    const [first, second] = buildStarterSuggestions("Downloads", listing(entries));
    expect(first?.title).toBe("Sort the 214 files in Downloads");
    expect(first?.source).toBe("folder");
    expect(second?.title).toBe("Summarise the 12 PDFs here");
  });

  it("says the count is a lower bound when the listing hit its cap", () => {
    const [first] = buildStarterSuggestions("Downloads", listing(files(...many("a", "bin", 1000)), true));
    expect(first?.title).toBe("Sort the 1000+ files in Downloads");
  });

  it("explains a code project first and does not offer to sort its files", () => {
    const entries: FolderEntry[] = [
      ...files("package.json", "README.md", ...many("src", "ts", 30)),
      { name: "src", kind: "dir" },
    ];
    const out = buildStarterSuggestions("atomic-agent", listing(entries));
    expect(out[0]?.id).toBe("explain-project");
    expect(out.map((s) => s.id)).not.toContain("sort-files");
    // The README is the project's, not a document to summarise.
    expect(out.map((s) => s.id)).not.toContain("summarise-documents");
  });

  it("treats a git checkout folder as a project", () => {
    const out = buildStarterSuggestions("repo", listing([{ name: ".git", kind: "dir" }]));
    expect(out[0]?.id).toBe("explain-project");
  });

  it("names a lone PDF or spreadsheet instead of counting it", () => {
    const out = buildStarterSuggestions("Taxes", listing(files("return-2025.pdf", "budget.xlsx")));
    expect(out[0]?.title).toBe("Summarise return-2025.pdf");
    expect(out[1]?.title).toBe("Find what stands out in budget.xlsx");
    expect(out[2]?.id).toBe("summarise-folder");
  });

  it("falls back to the generic list for an empty folder", () => {
    const out = buildStarterSuggestions("empty", listing([]));
    expect(out.every((s) => s.source === "generic")).toBe(true);
  });

  it("ignores hidden files when counting", () => {
    const out = buildStarterSuggestions("dots", listing(files(...many(".cache", "bin", 40))));
    expect(out.map((s) => s.id)).not.toContain("sort-files");
  });

  it("never lets a control character from a file name reach a title", () => {
    const [first] = buildStarterSuggestions("x", listing(files("\u001b[31mevil\u0007.pdf")));
    expect(first?.title).toBe("Summarise [31mevil.pdf");
    expect(first?.prompt).not.toMatch(/[\u0000-\u001f]/u);
  });

  it("offers a cleanup once installers and archives pile up, and never to delete outright", () => {
    const out = buildStarterSuggestions("Downloads", listing(files("a.dmg", "b.zip", "c.pkg")));
    const cleanup = out.find((s) => s.id === "cleanup-installers");
    expect(cleanup?.prompt).toContain("Do not delete anything");
  });
});
