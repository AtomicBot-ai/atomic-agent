/** Longest file or folder name a suggestion quotes before it is shortened. */
export const DISPLAY_NAME_MAX = 40;

/**
 * Control characters, and the invisible and bidi-override marks that can
 * make a name read as something else.
 */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * A file or folder name made safe to show and to put in a prompt: line
 * breaks turned into spaces, control characters (a terminal escape in a
 * file name would otherwise reach the TUI) removed, runs of spaces
 * collapsed, and long names cut in the middle so the extension stays
 * readable.
 */
export function displayName(raw: string, max: number = DISPLAY_NAME_MAX): string {
  const clean = raw.replace(/\s+/g, " ").replace(UNSAFE, "").replace(/ {2,}/g, " ").trim();
  if (clean.length <= max) return clean;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${clean.slice(0, head)}\u2026${clean.slice(clean.length - (keep - head))}`;
}
