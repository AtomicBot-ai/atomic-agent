// The `<mentioned-files>` block a message with `@file` mentions carries,
// copied from desktop/main/file-mention-block.ts (mentions.test.ts compares
// them). The files come from Rust (src-tauri/src/mentions.rs).

export const MENTION_BLOCK_OPEN = "<mentioned-files>";
export const MENTION_BLOCK_CLOSE = "</mentioned-files>";
const INTRO = "Files the user referenced with @, read from the working directory:";
const SEPARATOR = `\n\n${MENTION_BLOCK_OPEN}\n${INTRO}\n`;

export interface MentionedFile { path: string; bytes: number; content: string; truncatedTo?: number; skipped?: string }

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function describeMentionedFile(file: MentionedFile): string {
  const size = formatBytes(file.bytes);
  if (file.skipped !== undefined) return `${file.path} (${size}, not inlined: ${file.skipped})`;
  if (file.truncatedTo !== undefined) {
    return `${file.path} (${size}, truncated to the first ${formatBytes(file.truncatedTo)})`;
  }
  return `${file.path} (${size})`;
}

function fileSection(file: MentionedFile): string {
  if (file.skipped !== undefined) return "";
  const note =
    file.truncatedTo !== undefined
      ? `\n[truncated: showing the first ${formatBytes(file.truncatedTo)} of ${formatBytes(file.bytes)}; read the file itself for the rest]`
      : "";
  const body = file.content.endsWith("\n") ? file.content : `${file.content}\n`;
  return `\n<file path=${JSON.stringify(file.path)}>\n${body}</file>${note}\n`;
}

export function appendMentionBlock(text: string, files: readonly MentionedFile[]): string {
  if (files.length === 0) return text;
  const summary = files.map((f) => `- ${describeMentionedFile(f)}`).join("\n");
  const sections = files.map(fileSection).join("");
  return `${text}${SEPARATOR}${summary}\n${sections}${MENTION_BLOCK_CLOSE}`;
}

/** A stored message without its mention block, and the paths it named. */
export function splitMentions(text: string): { text: string; paths: string[] } {
  const at = text.indexOf(SEPARATOR);
  if (at < 0) return { text, paths: [] };
  const rest = text.slice(at + SEPARATOR.length);
  const paths = rest.split("\n").flatMap((l) => (/^- (.+?) \(/.exec(l)?.[1] ? [/^- (.+?) \(/.exec(l)![1]] : []));
  return { text: text.slice(0, at), paths };
}

/** The `@word` being typed at the caret, for the file list (null when none). */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|[\s([{"'`])@([^\s@]*)$/.exec(before);
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
}
