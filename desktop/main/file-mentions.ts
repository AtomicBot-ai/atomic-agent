/**
 * ATO-1593 / ATO-1595 — `@file` mentions in the desktop composer, the
 * main-process half. Ported from the terminal app (src/tui/file-mentions/
 * on main: file-index.ts, rank-mention-files.ts, expand-mentions.ts,
 * mention-block.ts, mention-query.ts) so both apps list, rank and inline
 * files the same way and the model sees the same block from either.
 *
 * No electron import: file-mentions-ipc.ts holds the wiring, and the tests
 * load this file from out/main as it is.
 *
 *   listing   the chat folder's files as relative paths. A git checkout
 *             answers through `git ls-files` (tracked plus untracked, minus
 *             .gitignore); anywhere else a breadth-first walk that skips
 *             dependency and build folders. Capped at 20 000 paths and a
 *             200 ms budget, cached 15 s per folder.
 *   ranking   fuzzysort over the list; an empty query gives the shallowest
 *             paths first.
 *   expanding on send: every `@path` that is a real file inside the chat
 *             folder is read and appended under the message in a
 *             `<mentioned-files>` block. Nothing outside the folder is ever
 *             read: the check runs on the path as written and again on the
 *             real path after symlinks. The agent's own key and trust
 *             files are named but never inlined (mention-state-secrets.ts,
 *             ATO-2796), as in core.
 *
 * The listing lives in file-mention-index.ts and the block in
 * file-mention-block.ts (ATO-3922); this file re-exports both.
 */

import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import fuzzysort from "fuzzysort";
import { appendMentionBlock, type MentionedFile } from "./file-mention-block.js";
import type { MentionFileIndex } from "./file-mention-index.js";
import { isAgentStateSecret, type IsProtectedPath } from "./mention-state-secrets.js";

// The listing and the block live in their own files (ATO-3922); importers
// keep reaching them through this one.
export {
  DEFAULT_FILE_INDEX_LIMITS,
  SKIPPED_DIRS,
  createMentionFileIndex,
  listGitFiles,
  walkFiles,
} from "./file-mention-index.js";
export type { FileIndexLimits, ListFiles, MentionFileIndex } from "./file-mention-index.js";
export {
  MENTION_BLOCK_CLOSE,
  MENTION_BLOCK_OPEN,
  appendMentionBlock,
  describeMentionedFile,
  formatBytes,
} from "./file-mention-block.js";
export type { MentionedFile } from "./file-mention-block.js";

// ---------------------------------------------------------------- ranking

/** Most rows the palette gets. */
export const MAX_MENTION_RESULTS = 50;

/**
 * The paths that best match `query`, best first. An empty query lists
 * the shallowest paths first, which puts the project's top-level files
 * where a person starts looking.
 */
export function rankMentionFiles(
  query: string,
  files: readonly string[],
  limit: number = MAX_MENTION_RESULTS,
): string[] {
  const q = query.trim();
  if (q.length === 0) {
    return [...files]
      .sort((a, b) => depth(a) - depth(b) || a.length - b.length || a.localeCompare(b))
      .slice(0, limit);
  }
  return fuzzysort.go(q, files, { limit }).map((result) => result.target);
}

function depth(path: string): number {
  let n = 0;
  for (const ch of path) if (ch === "/") n += 1;
  return n;
}

/**
 * The folder mentions are looked up in, or `null` when there is none to
 * use: a remote agent's folder is on another computer, so nothing on this
 * one is listed or read for it.
 */
export function mentionFolder(remote: boolean, dir: string | null | undefined): string | null {
  if (remote) return null;
  return typeof dir === "string" && dir.length > 0 ? dir : null;
}

/** `mentions:search` answered from `index` for `folder` (`null` → no paths). */
export async function searchMentions(
  index: MentionFileIndex,
  folder: string | null,
  query: string,
): Promise<{ ok: true; paths: string[] }> {
  if (!folder) return { ok: true, paths: [] };
  const files = await index.list(folder);
  return { ok: true, paths: rankMentionFiles(query, files, MAX_MENTION_RESULTS) };
}

// ---------------------------------------------------------------- expanding

export interface MentionLimits {
  /** Most bytes inlined from one file. */
  fileBytes: number;
  /** Most bytes inlined across all files of one message. */
  totalBytes: number;
  /** Most files inlined from one message. */
  files: number;
}

export const DEFAULT_MENTION_LIMITS: MentionLimits = {
  fileBytes: 32 * 1024,
  totalBytes: 96 * 1024,
  files: 8,
};

/** A NUL byte in this much of the head marks a file as binary. */
export const BINARY_SNIFF_BYTES = 8 * 1024;

// A mention starts the text or follows whitespace or an opening bracket or
// quote, so `me@site.com` is never one.
const MENTION_TOKEN = /(^|[\s([{"'`])@([^\s@]+)/g;
export const TRAILING_PUNCTUATION = /[.,;:!?)\]}"'`]+$/;

/** The distinct `@words` of `text`, in order, without the `@`. */
export function mentionTokens(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(MENTION_TOKEN)) {
    const token = match[2];
    if (token) seen.add(token);
  }
  return [...seen];
}

export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * The real path of `token` when it is a file inside `root` (itself a real
 * path), else `null`. `../x`, absolute paths, symlinks that lead out of
 * `root`, folders and missing files all answer `null`.
 */
export function resolveMentionedFile(root: string, token: string): string | null {
  if (isAbsolute(token)) return null;
  const candidate = resolve(root, token);
  if (!inside(root, candidate)) return null;
  try {
    const real = realpathSync(candidate);
    if (!inside(root, real)) return null;
    return statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

export function readHead(path: string, max: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(max);
    const read = readSync(fd, buffer, 0, max, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

function readMentioned(shown: string, real: string, budget: number, limits: MentionLimits): MentionedFile {
  const bytes = statSync(real).size;
  const cap = Math.min(limits.fileBytes, budget);
  if (cap <= 0) return { path: shown, bytes, content: "", skipped: "the message's file budget is used up" };
  const head = readHead(real, Math.min(bytes, cap));
  if (head.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return { path: shown, bytes, content: "", skipped: "binary file" };
  }
  const content = head.toString("utf8");
  return head.length < bytes
    ? { path: shown, bytes, content, truncatedTo: head.length }
    : { path: shown, bytes, content };
}

/**
 * `text` with the block for its `@`-mentioned files appended, or `text`
 * unchanged when none of its `@words` is a file in `workingDir`.
 * Synchronous: the reads are bounded by the caps, and the send waits on it.
 */
export function expandFileMentions(
  text: string,
  workingDir: string,
  limits: MentionLimits = DEFAULT_MENTION_LIMITS,
  isProtected: IsProtectedPath = isAgentStateSecret,
): string {
  return appendMentionBlock(text, mentionedFiles(text, workingDir, limits, isProtected));
}

/** The files `text` mentions, read within `limits` (expandFileMentions without the block). */
export function mentionedFiles(
  text: string,
  workingDir: string,
  limits: MentionLimits = DEFAULT_MENTION_LIMITS,
  isProtected: IsProtectedPath = isAgentStateSecret,
): MentionedFile[] {
  const tokens = mentionTokens(text);
  if (tokens.length === 0) return [];
  let root: string;
  try {
    root = realpathSync(workingDir);
  } catch {
    return [];
  }
  const files: MentionedFile[] = [];
  const done = new Set<string>();
  let budget = limits.totalBytes;
  for (const raw of tokens) {
    if (files.length >= limits.files) break;
    const stripped = raw.replace(TRAILING_PUNCTUATION, "");
    const token = resolveMentionedFile(root, raw) ? raw : stripped;
    const real = token.length > 0 ? resolveMentionedFile(root, token) : null;
    if (!real || done.has(real)) continue;
    done.add(real);
    if (isProtected(real)) {
      // Same words as core (src/mentions/expand-file-mentions.ts).
      files.push({ path: token, bytes: 0, content: "", skipped: "the agent's own settings file is never inlined" });
      continue;
    }
    try {
      const file = readMentioned(token, real, budget, limits);
      budget -= Buffer.byteLength(file.content, "utf8");
      files.push(file);
    } catch {
      // Vanished or unreadable between the check and the read: the word
      // stays prose, exactly like a path that never existed.
    }
  }
  return files;
}

/**
 * The turn's messages with the LAST one expanded when it is the user's;
 * the history is left as it was sent before. `folder` `null` (a remote
 * agent, no folder) leaves every message as it is.
 */
export function expandLastUserMessage<T extends { role: string; content: string }>(
  messages: readonly T[],
  folder: string | null,
  limits: MentionLimits = DEFAULT_MENTION_LIMITS,
  isProtected: IsProtectedPath = isAgentStateSecret,
): T[] {
  const out = [...messages];
  const last = out[out.length - 1];
  if (!folder || !last || last.role !== "user") return out;
  const content = expandFileMentions(last.content, folder, limits, isProtected);
  if (content !== last.content) out[out.length - 1] = { ...last, content };
  return out;
}
