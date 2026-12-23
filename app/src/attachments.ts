// The message a turn with files sends, as Forgeworks AI writes it
// (desktop/main/attachments.ts formatAttachmentsBlock and
// buildAttachmentUserMessage; renderer/attachments.js attComposeMessage).
// The agent was prompted against this exact shape, and a later `cont` reads
// the inbox paths back out of it (priorBundle). attachments.test.ts checks
// it against the desktop's own functions.

export interface SavedAttachment { path: string; name: string; bytes: number; mimeType: string | null; kind: string }
export type AttachmentOutcome = { status: "saved"; saved: { path: string; bytes: number; mimeType: string | null } } | { status: "failed"; name: string; reason: string };

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const HINT_LINE =
  "The files are saved locally: read them with os.fs.read or os.fs.read_document; use vision.describe for images; open archives with os.fs.archive.list or os.fs.archive.extract.";

export function formatAttachmentsBlock(items: ReadonlyArray<AttachmentOutcome>): string {
  const lines = items.map((item) =>
    item.status === "saved"
      ? `- ${item.saved.path} (${item.saved.mimeType ?? "unknown type"}, ${formatBytes(item.saved.bytes)})`
      : `- ${item.name}: not saved (${item.reason})`,
  );
  return ["[attachments]", ...lines].join("\n");
}

export function buildAttachmentUserMessage(caption: string | undefined, items: ReadonlyArray<AttachmentOutcome>): string {
  const text = caption?.trim() ?? "";
  const savedCount = items.filter((i) => i.status === "saved").length;
  const head = text.length > 0 ? text : `The user sent ${items.length === 1 ? "a file" : `${items.length} files`} without a message.`;
  const parts = [head, "", formatAttachmentsBlock(items)];
  if (savedCount > 0) parts.push(HINT_LINE);
  return parts.join("\n");
}

/** The composer's message: the caption, the unpacked project folders, then the block (desktop attComposeMessage). */
export function composeMessage(caption: string, ready: SavedAttachment[], folders: string[]): string {
  if (!ready.length) return caption;
  if (folders.length) caption = (caption || "") + "\nEditable project subfolders: " + folders.join(", ");
  return buildAttachmentUserMessage(caption, ready.map((s) => ({ status: "saved" as const, saved: { path: s.path, mimeType: s.mimeType, bytes: s.bytes } })));
}

/** A stored message split back into what was typed and the files it carried. */
export function splitAttachments(text: string): { caption: string; files: Array<{ path: string; name: string; size: string }> } {
  const at = text.lastIndexOf("\n\n[attachments]\n");
  if (at < 0) return { caption: text, files: [] };
  const caption = text.slice(0, at).replace(/\nEditable project subfolders: (?:Factorio-Mods\/)?Imported-[\w-]+(?:, (?:Factorio-Mods\/)?Imported-[\w-]+)*$/, "")
    .replace(/^The user sent (?:a file|\d+ files) without a message\.$/, "");
  const files = text.slice(at + "\n\n[attachments]\n".length).split("\n").flatMap((line) => {
    const m = /^- (.+) \(([^,]+), ([\d.]+ (?:B|KB|MB|GB))\)$/.exec(line);
    return m ? [{ path: m[1], name: m[1].split("/").pop()!.replace(/^\d{6}-/, ""), size: m[3] }] : [];
  });
  return { caption, files };
}
