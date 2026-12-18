/** Longest file or folder name a suggestion quotes before it is shortened. */
export const DISPLAY_NAME_MAX = 40;

/**
 * Control characters, and the invisible, bidi and tag marks that can make
 * a name read as something else: C0/C1 controls, the Arabic letter mark,
 * zero-width and directional marks, bidi embeddings and isolates, the
 * invisible operators, the interlinear annotation marks and the Unicode
 * tag block.
 */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

/**
 * A file or folder name made safe to show and to put in a prompt: line
 * breaks turned into spaces, control characters (a terminal escape in a
 * file name would otherwise reach the TUI) removed, runs of spaces
 * collapsed, and long names cut in the middle so the extension stays
 * readable. Lengths are counted in code points, so the cut never splits
 * an emoji into a lone surrogate.
 */
export function displayName(raw: string, max: number = DISPLAY_NAME_MAX): string {
  const clean = raw.replace(/\s+/g, " ").replace(UNSAFE, "").replace(/ {2,}/g, " ").trim();
  const chars = Array.from(clean);
  if (chars.length <= max) return clean;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${chars.slice(0, head).join("")}\u2026${chars.slice(chars.length - (keep - head)).join("")}`;
}
