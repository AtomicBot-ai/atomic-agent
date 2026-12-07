/**
 * The naming rule for an own command file (`.claude/commands/<name>.md`,
 * the profile `commands/` folder, a project `.atomic-agent/commands/`).
 * Claude Code, whose folders these are, accepts names in any script
 * (`/дописать`, `/статья`), so a segment is letters and digits of any
 * script, then letters, digits, combining marks, dots, dashes or
 * underscores. Still refused: spaces, slashes, colons (`:` joins nested
 * folders), control characters, punctuation and emoji.
 */
const SEGMENT_RE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*$/u;

/**
 * The form a command name is compared in: NFC, then lower case. A file
 * name can arrive decomposed (`й` as `и` plus a combining breve, the way
 * some tools and older macOS volumes write it) while what the person types
 * is composed; without NFC the two never match.
 */
export function normalizeCommandName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/** Whether one `:`-separated part of a command name follows the rule. */
export function isValidCommandSegment(segment: string): boolean {
  return SEGMENT_RE.test(normalizeCommandName(segment));
}
