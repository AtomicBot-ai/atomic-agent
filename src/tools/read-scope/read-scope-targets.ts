/**
 * Which registered tools READ the filesystem, and which of their
 * arguments name what they read. Shared by the session read scope and
 * the narrower fusion-worker one (`read-scope.ts`).
 */

import { imagePathsOf } from "../os/office/docx-xml.js";

export type ReadTargetsOf = (args: Record<string, unknown>) => string[];

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The `path` argument, as given and trimmed. `os.code.search`,
 * `os.code.rewrite`, `os.code.lsp` and `os.fs.code_map` trim it before
 * use, so a padded `" <stateDir> "` or `" ../outside"` reads what the
 * trimmed spelling names (review round 3, F1925-R3.1). Both spellings
 * are checked: a tool that does not trim reads the one as given. A
 * whitespace-only path is refused by the tools that trim, so it is kept
 * as given.
 */
const pathArg: ReadTargetsOf = (args) => {
  const path = nonEmpty(args.path);
  if (path === undefined) return [];
  const trimmed = path.trim();
  return trimmed.length > 0 && trimmed !== path ? [path, trimmed] : [path];
};

/**
 * The read-class filesystem tools and the argument(s) naming what they
 * read. A search tool's omitted root is the working directory, which is
 * inside by definition, so it contributes nothing to check.
 */
export const READ_TOOL_TARGETS: ReadonlyMap<string, ReadTargetsOf> = new Map<
  string,
  ReadTargetsOf
>([
  ["os.fs.read", pathArg],
  ["os.fs.list", pathArg],
  ["os.fs.hash", pathArg],
  ["os.fs.watch", pathArg],
  ["os.fs.read_document", pathArg],
  // The office tools read the file they edit or show; `create` makes a
  // new one, which the approval ladder classifies as a write.
  [
    // The document itself (not for create), and every picture its
    // `![alt](path)` blocks embed: a file from outside the scope put in a
    // document inside it could otherwise be read without asking.
    "os.fs.docx",
    (args) => [
      ...(args.op === "create" ? [] : pathArg(args)),
      ...imagePathsOf(
        (Array.isArray(args.blocks) ? args.blocks : []).filter(
          (block: unknown): block is string => typeof block === "string",
        ),
      ),
    ],
  ],
  ["os.fs.xlsx", (args) => (args.op === "create" ? [] : pathArg(args))],
  ["os.fs.archive.list", pathArg],
  ["os.fs.archive.read_entry", pathArg],
  ["os.fs.grep", pathArg],
  // A folder to map or one file to outline; omitted = the working dir.
  ["os.fs.code_map", pathArg],
  // Both read what they search (ATO-696); the rewrite then asks to write.
  ["os.code.search", pathArg],
  ["os.code.rewrite", pathArg],
  // The file asked about (ATO-2373); hits outside the scope show no code.
  ["os.code.lsp", pathArg],
  [
    "os.fs.glob",
    // `cwd` wins over `path` inside the tool; either names the root.
    (args) => {
      const root = nonEmpty(args.cwd) ?? nonEmpty(args.path);
      return root === undefined ? [] : [root];
    },
  ],
  [
    "os.fs.diff",
    (args) =>
      [nonEmpty(args.aPath), nonEmpty(args.bPath)].filter(
        (path): path is string => path !== undefined,
      ),
  ],
  [
    // Not a read, but a way to one: a picture from outside the scope
    // embedded in a deck inside it could then be read without asking.
    // The deck itself is a write, which the approval ladder classifies.
    "os.fs.write_pptx",
    (args) =>
      (Array.isArray(args.slides) ? args.slides : [])
        .map((slide: unknown) =>
          typeof slide === "object" && slide !== null
            ? nonEmpty((slide as Record<string, unknown>).image)
            : undefined,
        )
        .filter((path): path is string => path !== undefined),
  ],
  [
    "vision.describe",
    (args) =>
      [
        nonEmpty(args.path),
        ...(Array.isArray(args.paths) ? args.paths.map(nonEmpty) : []),
      ].filter((path): path is string => path !== undefined),
  ],
  // A `folder` names where to search; without it the search covers only
  // the folders the person added in My files themselves (ATO-1621).
  [
    "files.search",
    (args) => {
      const folder = nonEmpty(args.folder);
      return folder === undefined ? [] : [folder];
    },
  ],
  // The clip is read from disk and sent to the model (ATO-497).
  ["audio.listen", pathArg],
  [
    // `browser.act { action: "upload" }` reads local files and sends
    // them to a site (ATO-957): scoped like any read, and the agent's
    // own secret files ask as `state_secret` before the upload prompt.
    "browser.act",
    (args) =>
      args.action !== "upload"
        ? []
        : [
            nonEmpty(args.path),
            ...(Array.isArray(args.paths) ? args.paths.map(nonEmpty) : [nonEmpty(args.paths)]),
          ].filter((path): path is string => path !== undefined),
  ],
  [
    // The first frame of an image-to-video clip: Core reads the file and
    // sends it to OpenRouter, so it is scoped like any read.
    "video.generate",
    (args) => {
      const image = nonEmpty(args.image);
      return image === undefined ? [] : [image];
    },
  ],
  // The page `video.render_html` records (ATO-1164).
  ["video.render_html", pathArg],
  [
    // whisper.cpp reads the recording: scoped like any read (ATO-702).
    "audio.transcribe",
    (args) => {
      const path = nonEmpty(args.path);
      return path === undefined ? [] : [path];
    },
  ],
  [
    // Not a read, but a way to one: a file moved from outside the scope
    // into the working directory could then be read without asking. Its
    // sources are checked like reads; destinations are writes, which the
    // approval ladder classifies.
    "os.fs.move",
    (args) =>
      (Array.isArray(args.moves) ? args.moves : [args])
        .map((item: unknown) =>
          typeof item === "object" && item !== null
            ? nonEmpty((item as Record<string, unknown>).from)
            : undefined,
        )
        .filter((path): path is string => path !== undefined),
  ],
  [
    // ATO-2807: not a read, but a way out: a channel uploads every
    // attached file to the chat. Scoped like a read, so the agent's own
    // secret files ask as `state_secret`, a file outside the scope asks
    // and a guest attaches nothing a guest could not read. `reply` also
    // takes one path as a plain string (small models flatten the array),
    // and trims each path before use, so the check trims too.
    "reply",
    (args) =>
      (Array.isArray(args.attachments) ? args.attachments : [args.attachments])
        .map((item: unknown) => nonEmpty(typeof item === "string" ? item.trim() : undefined))
        .filter((path): path is string => path !== undefined),
  ],
  [
    // A syntax check reads every file it is handed.
    "verify.syntax",
    (args) =>
      (Array.isArray(args.files) ? args.files.map(nonEmpty) : []).filter(
        (path): path is string => path !== undefined,
      ),
  ],
]);

/** The shell tool, checked by token rather than by a named argument. */
export const SHELL_TOOL = "os.shell.run";

/** Runs a command like the shell does, so its commands get the shell's checks. */
export const VERIFY_TOOL = "verify.run";

/**
 * The commands a `verify.run` call would start, in the shape the shell
 * checks read (`{cmd, args}`). Taken from the raw arguments, whatever
 * the `kind`, because this runs before the tool validates them.
 */
export function verifyRunShellCalls(
  args: Record<string, unknown>,
): Record<string, unknown>[] {
  const calls: Record<string, unknown>[] = [];
  if (typeof args.cmd === "string") calls.push({ cmd: args.cmd, args: args.args });
  const start = args.start;
  if (typeof start === "object" && start !== null) {
    const { cmd, args: startArgs } = start as Record<string, unknown>;
    if (typeof cmd === "string") calls.push({ cmd, args: startArgs });
  }
  return calls;
}

/** `https://…`, `data:…` — not a filesystem path, not this module's business. */
export const URL_LIKE = /^[a-z][a-z0-9+.-]*:(?:\/\/|[^\\/])/i;
