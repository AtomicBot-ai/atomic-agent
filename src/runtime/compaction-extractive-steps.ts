import type { ConversationTurn } from "../session/conversation-turn.js";
import { canonicalArgs } from "../tools/argument-aliases.js";

type ToolCall = Pick<Extract<ConversationTurn, { kind: "assistant_tool_call" }>, "tool" | "args">;
type ToolResult = Extract<ConversationTurn, { kind: "tool_result" }>;

/** What one tool call plus its result contributes to an extractive summary. */
export interface ToolStepFacts {
  /** `read /a.ts → ok`, ``ran `npm test` → exit 1: FAIL x``. */
  line: string;
  /** `tool: first error line`, when the step failed. */
  error?: string;
  changed: string[];
  read: string[];
  urls: string[];
}

const TARGET_MAX_CHARS = 160;
const ERROR_MAX_CHARS = 200;
/** Error bodies can be large; their first meaningful line is near the top. */
const ERROR_SCAN_CHARS = 8_000;

const CHANGES = new Map([
  ["os.fs.write", "wrote"], ["os.fs.edit", "edited"], ["os.fs.patch", "patched"],
  ["os.fs.trash", "trashed"], ["os.fs.restore", "restored"], ["os.fs.archive.extract", "extracted"],
  ["os.clipboard.write", "copied to clipboard"],
]);
const READS = new Map([
  ["os.fs.read", "read"], ["os.fs.read_document", "read"], ["os.fs.archive.read_entry", "read"],
  ["os.fs.archive.list", "listed"], ["os.fs.list", "listed"], ["os.fs.glob", "searched files in"],
  ["os.fs.grep", "searched"], ["os.fs.diff", "diffed"], ["os.fs.hash", "hashed"],
  ["os.fs.code_map", "mapped"],
]);
const FETCHES = new Map([
  ["os.web.fetch", "fetched"], ["os.http.request", "requested"], ["browser.navigate", "opened"],
]);

function short(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function stringArg(args: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

/** Paths a patch names in its own headers (`*** Update File:`, `+++ b/`). */
function patchPaths(patch: string): string[] {
  const found = new Set<string>();
  for (const match of patch.slice(0, 200_000).matchAll(/^(?:\*\*\* (?:Update|Add|Delete) File: |\+\+\+ (?:b\/)?)(\S.*)$/gm)) {
    const path = match[1]!.trim();
    if (path !== "/dev/null") found.add(path);
  }
  return [...found];
}

/** The `{ from, to }` pairs of an `os.fs.move` call, single or batched. */
function movePairs(args: Record<string, unknown>): { from: string; to: string }[] {
  const raw = Array.isArray(args.moves) ? args.moves : [args];
  return raw.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const from = stringArg(item as Record<string, unknown>, "from");
    const to = stringArg(item as Record<string, unknown>, "to");
    return from && to ? [{ from, to }] : [];
  });
}

/** The first line that reads like an error, else the first non-empty line. */
export function firstErrorLine(summary: string): string {
  const lines = summary.slice(0, ERROR_SCAN_CHARS).split("\n").map((line) => line.trim()).filter(Boolean);
  const meaningful = lines.filter((line) => !/^(\$ |exit: )/.test(line));
  const pick = meaningful.find((line) => /error|fail|exception|denied|not found|cannot|invalid|refused|timed? ?out/i.test(line))
    ?? meaningful[0] ?? lines[0] ?? "";
  return short(pick, ERROR_MAX_CHARS);
}

function outcome(call: ToolCall, result: ToolResult | undefined): { text: string; error?: string } {
  if (!result) return { text: "no result recorded" };
  if (call.tool === "os.shell.run") {
    const exit = /^exit: (.+)$/m.exec(result.summary.slice(0, ERROR_SCAN_CHARS))?.[1]?.trim();
    if (result.status === "ok") return { text: exit ? `exit ${exit}` : "ok" };
    const first = firstErrorLine(result.summary);
    return { text: `${exit ? `exit ${exit}` : "error"}${first ? `: ${first}` : ""}`, error: first || "failed" };
  }
  if (result.status === "ok") return { text: "ok" };
  const first = firstErrorLine(result.summary);
  return { text: `error${first ? `: ${first}` : ""}`, error: first || "failed" };
}

/** Arguments that carry written content rather than identify the call. */
const CONTENT_ARGS = new Set(["content", "contents", "text", "body", "data", "patch", "oldString", "newString",
  "old_string", "new_string", "replacement", "code", "script", "source", "input", "prompt", "messages"]);
const ARG_GIST_MAX_CHARS = 120;
const RESULT_GIST_MAX_CHARS = 160;
/**
 * Top-level result fields worth keeping, in this order, when a non-`os.*`
 * tool (an MCP server, say) answers with JSON. Without them every such step
 * read "tool path → ok" after compaction, so the model could not tell what
 * had already run or what it found and repeated the calls.
 */
const RESULT_KEYS = ["ok", "status", "validation_error", "unchanged_repeat", "passed", "failed", "total", "executed",
  "selection", "rerouted_test", "diagnostic", "error", "next"];

/**
 * The arguments that tell one call of a non-`os.*` tool from another
 * (`tests=[test_a.lua] module=data start_line=240`), besides `skip`. Written
 * content and long values are left out; arrays keep three short items.
 */
export function argGist(args: Record<string, unknown>, skip: ReadonlySet<string>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (skip.has(key) || CONTENT_ARGS.has(key)) continue;
    let shown: string | undefined;
    if (typeof value === "number" || typeof value === "boolean") shown = String(value);
    else if (typeof value === "string" && value.trim() && value.length <= 60 && !value.includes("\n")) shown = value.trim();
    else if (Array.isArray(value) && value.length && value.every((item) => typeof item === "string" || typeof item === "number")) {
      const items = value.slice(0, 3).map((item) => short(String(item), 40));
      shown = `[${items.join(",")}${value.length > 3 ? `,+${value.length - 3}` : ""}]`;
    }
    if (shown !== undefined) parts.push(`${key}=${shown}`);
  }
  return short(parts.join(" "), ARG_GIST_MAX_CHARS);
}

/**
 * Key fields of a JSON tool result (`ok=false validation_error=true
 * diagnostic=...`), read from its text so a truncated summary still
 * yields them. Empty when the result is not JSON or names none.
 */
export function resultGist(summary: string): { text: string; failed: boolean } {
  const head = summary.slice(0, ERROR_SCAN_CHARS);
  if (!/^\s*[{[]/.test(head)) return { text: "", failed: false };
  const found: string[] = [];
  let failed = false;
  for (const key of RESULT_KEYS) {
    const match = new RegExp(`^ {0,2}"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.){0,200}"|-?\\d+(?:\\.\\d+)?|true|false|null|\\[[^\\]]{0,240}\\])`, "m").exec(head);
    if (!match) continue;
    let value = match[1]!;
    if (value.startsWith("\"")) { try { value = JSON.parse(value) as string; } catch { /* keep the raw text */ } }
    else if (value.startsWith("[")) { try { value = JSON.stringify(JSON.parse(value)); } catch { /* keep the raw text */ } }
    if ((key === "ok" && value === "false") || (key === "validation_error" && value === "true")
      || (key === "status" && /^(fail|failed|error|blocked)$/i.test(value))) failed = true;
    if (value === "null") continue;
    found.push(`${key}=${short(value.replace(/\s+/g, " "), 60)}`);
  }
  return { text: short(found.join(" "), RESULT_GIST_MAX_CHARS), failed };
}

/**
 * One line for a tool step: what it did, to what, and how it ended. Only
 * arguments that name a target are kept (paths, URLs, queries, commands);
 * written content and result bodies are not. Other tools (MCP servers and
 * the like) also keep a short gist of their identifying arguments and of
 * their JSON result's key fields.
 */
export function describeToolStep(call: ToolCall, result: ToolResult | undefined): ToolStepFacts {
  const facts: ToolStepFacts = { line: "", changed: [], read: [], urls: [] };
  // As the tool read them: an `os.fs.move` sent as `{paths, destination}`
  // ran as `{from, to}` / `moves` (`argument-aliases.ts`).
  const args = canonicalArgs(call.tool, call.args ?? {});
  const path = stringArg(args, "path", "filePath", "file", "dir", "directory");
  const url = stringArg(args, "url");
  let target: string;
  let verb: string;
  let extra = "";
  let gist: { text: string; failed: boolean } | undefined;
  if (call.tool === "os.shell.run") {
    const argv = Array.isArray(args.args) ? args.args.filter((a): a is string => typeof a === "string") : [];
    verb = "ran";
    target = `\`${short([stringArg(args, "cmd") ?? "", ...argv].join(" "), TARGET_MAX_CHARS)}\``;
  } else if (call.tool === "os.fs.move") {
    const pairs = movePairs(args);
    verb = "moved";
    target = pairs.length === 1 ? `${pairs[0]!.from} → ${pairs[0]!.to}` : `${pairs.length} items`;
    if (result?.status !== "error") facts.changed.push(...pairs.map((pair) => pair.to));
  } else if (CHANGES.has(call.tool)) {
    const paths = path ? [path] : call.tool === "os.fs.patch" ? patchPaths(stringArg(args, "patch") ?? "") : [];
    verb = CHANGES.get(call.tool)!;
    target = paths.length ? paths.join(", ") : "";
    if (result?.status !== "error") facts.changed.push(...paths);
  } else if (READS.has(call.tool)) {
    verb = READS.get(call.tool)!;
    const pattern = stringArg(args, "pattern", "query", "glob");
    const where = path ?? result?.read?.path;
    target = [pattern ? `"${short(pattern, 80)}"` : "", where ? `${pattern ? "in " : ""}${where}` : ""].filter(Boolean).join(" ");
    if (where && result?.status !== "error") facts.read.push(where);
  } else if (FETCHES.has(call.tool) || url) {
    verb = FETCHES.get(call.tool) ?? call.tool;
    target = url ?? "";
    if (url) facts.urls.push(url);
  } else {
    verb = call.tool;
    const query = stringArg(args, "query", "q", "name", "title", "id", "cmd");
    target = path ?? (query ? `"${short(query, 80)}"` : "");
    if (path && call.tool.startsWith("os.fs.")) facts.read.push(path);
    if (!call.tool.startsWith("os.")) {
      const used = path ? ["path", "filePath", "file", "dir", "directory"] : query ? ["query", "q", "name", "title", "id", "cmd"] : [];
      extra = argGist(args, new Set(used));
      gist = result?.status === "ok" ? resultGist(result.summary) : undefined;
    }
  }
  const ending = outcome(call, result);
  // A JSON answer that reports its own failure (`"ok": false`) is a failed step for the reader.
  if (gist?.failed) ending.error = short(gist.text, ERROR_MAX_CHARS) || "returned a failure";
  const text = gist?.text ? `${gist.failed ? "returned" : ending.text}: ${gist.text}` : ending.text;
  facts.line = `${verb}${target ? ` ${short(target, TARGET_MAX_CHARS)}` : ""}${extra ? ` (${extra})` : ""} → ${text}`;
  if (ending.error) facts.error = `${call.tool}${target ? ` ${short(target, 80)}` : ""}${extra ? ` (${short(extra, 80)})` : ""}: ${ending.error}`;
  return facts;
}
