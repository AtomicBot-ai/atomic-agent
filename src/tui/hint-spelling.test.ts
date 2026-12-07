import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { usageHelp } from "../session/usage-report-args.js";

/**
 * ATO-2780: one spelling for key hints and usage lines in the terminal UI.
 *
 * Counted on main before this change, in code (comments left out): `ctrl+`
 * 49 against `Ctrl+` 3, `usage:` 65 against `Usage:` 6; `esc` 53 against
 * `Esc` 80, a split the issue settles in favour of lowercase, the spelling
 * of the composer's hotkey chips and the approval card (and of Claude
 * Code's `esc to interrupt`). So the TUI writes `esc`, `ctrl+x` and
 * `usage:`. The CLI's `--help` keeps `Usage:` (`tui-args.ts` prints the
 * `atomic-agent tui` help, which is CLI text).
 *
 * This guard reads every TUI source file with its comments taken out and
 * fails on the old spellings, so a new hint cannot bring them back. Text
 * the TUI prints from a shared module outside `src/tui` is not in those
 * files, so each such text is checked as printed (`SHARED_TUI_TEXT`).
 */

const TUI_ROOT = fileURLToPath(new URL(".", import.meta.url));
/** CLI text, not TUI text. */
const EXEMPT = new Set(["tui-args.ts"]);
const FORBIDDEN: readonly { name: string; pattern: RegExp }[] = [
  { name: "Esc", pattern: /\bEsc\b/ },
  { name: "Ctrl+", pattern: /\bCtrl\+/ },
  { name: "Usage:", pattern: /\bUsage:/ },
];

/** TUI text built outside `src/tui`, as the TUI asks for it. */
const SHARED_TUI_TEXT: readonly { name: string; text: () => string }[] = [
  { name: "usageHelp(\"/usage\") (src/session/usage-report-args.ts)", text: () => usageHelp("/usage") },
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** The file with block and line comments blanked out, line count kept. */
function withoutComments(source: string): string {
  const blocks = source.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "));
  return blocks.replace(/(^|\s)\/\/.*$/gm, "$1");
}

describe("TUI hint spelling (ATO-2780)", () => {
  it("blanks comments but keeps code and URLs in strings", () => {
    expect(withoutComments('a /* Esc */ b // Ctrl+C\nc "https://x"')).toBe('a           b \nc "https://x"');
  });

  it("writes esc, ctrl+x and usage: everywhere in the TUI", () => {
    const hits: string[] = [];
    for (const file of sourceFiles(TUI_ROOT)) {
      const rel = relative(TUI_ROOT, file);
      if (EXEMPT.has(rel)) continue;
      withoutComments(readFileSync(file, "utf8"))
        .split("\n")
        .forEach((line, index) => {
          for (const { name, pattern } of FORBIDDEN) {
            if (pattern.test(line)) hits.push(`${rel}:${index + 1} uses "${name}": ${line.trim()}`);
          }
        });
    }
    expect(hits).toEqual([]);
  });

  it("writes them in TUI text that shared modules build too", () => {
    const hits: string[] = [];
    for (const { name, text } of SHARED_TUI_TEXT) {
      text()
        .split("\n")
        .forEach((line, index) => {
          for (const forbidden of FORBIDDEN) {
            if (forbidden.pattern.test(line)) hits.push(`${name}:${index + 1} uses "${forbidden.name}": ${line.trim()}`);
          }
        });
    }
    expect(hits).toEqual([]);
  });
});
