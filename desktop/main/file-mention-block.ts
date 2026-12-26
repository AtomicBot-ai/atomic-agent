/**
 * ATO-1593 / ATO-1595: the `<mentioned-files>` block appended under a sent
 * message (split out of file-mentions.ts, ATO-3922). Same wording as the
 * terminal app's mention-block.ts, so the model sees one block from either.
 *
 * No electron import; file-mentions.ts re-exports everything here.
 */

export const MENTION_BLOCK_OPEN = "<mentioned-files>";
export const MENTION_BLOCK_CLOSE = "</mentioned-files>";
const INTRO = "Files the user referenced with @, read from the working directory:";
const SEPARATOR = `\n\n${MENTION_BLOCK_OPEN}\n${INTRO}\n`;

export interface MentionedFile {
  /** The path as the user wrote it, relative to the working directory. */
  path: string;
  /** Size of the whole file on disk. */
  bytes: number;
  /** The text inlined into the message (possibly cut). */
  content: string;
  /** Set when `content` is only the head of the file. */
  truncatedTo?: number;
  /** Set when the file was not inlined at all (binary, over budget). */
  skipped?: string;
}

/** Same rounding as the attachments block, so both read alike. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** One summary line: `src/app.ts (3 KB)`, with any cut said plainly. */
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

/** `text` followed by the block for `files`; `text` alone when empty. */
export function appendMentionBlock(text: string, files: readonly MentionedFile[]): string {
  if (files.length === 0) return text;
  const summary = files.map((f) => `- ${describeMentionedFile(f)}`).join("\n");
  const sections = files.map(fileSection).join("");
  return `${text}${SEPARATOR}${summary}\n${sections}${MENTION_BLOCK_CLOSE}`;
}
