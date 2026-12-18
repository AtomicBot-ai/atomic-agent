import type { CompletionResult } from "./completion-types.js";
import { parseTaggedCallBody } from "./openai/qwen-tagged-tool-response-adapter.js";

/**
 * The arguments of a cloud sub-call's `emit_*` function, whichever shape
 * the model answered in (ATO-3945).
 *
 * `buildCloudSubcallRequest` offers one synthetic function with
 * `tool_choice: "auto"`. A model that calls it lands in `tool_calls`. A
 * model that does not (a thinking model, or whatever `openrouter/auto`
 * routed to) answers in `content` — and sometimes that prose IS the call,
 * written out as text: `emit_next_step({"next":"X"})`, the same inside a
 * code fence, a Hermes `<tool_call>{"name":…,"arguments":…}</tool_call>`
 * block, or the bare arguments object. Every sub-call used to read
 * `content` as the answer at that point, so the call text itself reached
 * the screen (the composer's next-step suggestion showed it verbatim).
 *
 * The first `tool_calls` entry is read first, exactly as each caller did
 * before (name not checked, the provider already mapped it); then the
 * prose forms, in that order. `null` means no form carried a string at
 * `key`, and the caller keeps its own `content` fallback.
 */

export interface EmitField {
  readonly text: string;
  /** `tool`: from `tool_calls`; `prose`: a call written out in `content`. */
  readonly source: "tool" | "prose";
}

export interface ReadEmitOptions {
  /**
   * Accept a bare `{"<key>": …}` object as the arguments. Off for
   * sub-calls whose answer is free text the user reads, where an answer
   * that happens to be such an object is the answer.
   */
  readonly bareObject?: boolean;
  /**
   * The written-out call must be the whole answer (reasoning and one
   * fence aside), not a span inside prose that mentions it.
   */
  readonly wholeAnswer?: boolean;
}

const REASONING_BLOCK = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi;
const TOOL_CALL_BLOCK = /<tool_call>([\s\S]*?)<\/tool_call>/;
const WHOLE_FENCE = /^```[^\n]*\n?([\s\S]*?)\n?```$/;
const ANY_FENCE = /```[^\n]*\n?([\s\S]*?)\n?```/g;

export function readEmitField(
  completion: Pick<CompletionResult, "content" | "toolCalls">,
  emitName: string,
  key: string,
  options: ReadEmitOptions = {},
): EmitField | null {
  const raw = completion.toolCalls?.[0]?.function?.arguments;
  if (typeof raw === "string" && raw.length > 0) {
    const value = asRecord(parseJson(raw))?.[key];
    if (typeof value === "string") return { text: value, source: "tool" };
  }
  const args = readProseEmitArgs(completion.content ?? "", emitName, options);
  const value = args?.[key];
  return typeof value === "string" ? { text: value, source: "prose" } : null;
}

/** The arguments of an `emitName` call written out in `text`, or `null`. */
export function readProseEmitArgs(
  text: string,
  emitName: string,
  options: ReadEmitOptions = {},
): Record<string, unknown> | null {
  const cleaned = text.replace(REASONING_BLOCK, "").trim();
  if (cleaned.length === 0) return null;
  const whole = WHOLE_FENCE.exec(cleaned)?.[1]?.trim() ?? cleaned;
  const strict = options.wholeAnswer === true;
  const scope = strict ? whole : cleaned;
  return (
    fromTaggedBlock(scope, emitName, strict) ??
    fromCallSyntax(scope, emitName, strict) ??
    fromObject(
      strict ? [whole] : objectCandidates(cleaned, whole),
      emitName,
      options.bareObject !== false,
    )
  );
}

/**
 * Whether `text` reads as a function call or a JSON value rather than a
 * sentence: what is left when a written-out call could not be parsed.
 * A caller that shows the text to a person drops it instead.
 */
export function looksLikeCallText(text: string): boolean {
  const t = text.replace(REASONING_BLOCK, "").trim();
  return (
    /^(?:```|<tool_call>|<function=|<\|tool_call)/.test(t) ||
    /^[[{]\s*["{[]/.test(t) ||
    /^[A-Za-z_][\w.]*\s*\(\s*[{["']/.test(t) ||
    /^[A-Za-z][\w.]*_[\w.]*\s*\(/.test(t)
  );
}

/** `<tool_call>{"name": emitName, "arguments": {…}}</tool_call>`, either dialect. */
function fromTaggedBlock(
  text: string,
  emitName: string,
  whole: boolean,
): Record<string, unknown> | null {
  const match = TOOL_CALL_BLOCK.exec(text);
  if (!match) return null;
  const outside = text.slice(0, match.index) + text.slice(match.index + match[0].length);
  if (whole && outside.trim() !== "") return null;
  const call = parseTaggedCallBody(match[1] ?? "");
  if (!call || !sameName(call.name, emitName)) return null;
  if ("args" in call) return call.args;
  return Object.fromEntries(call.parameters.map((p) => [p.name, p.value]));
}

/** `emitName({…})`, optionally `functions.emitName({…})`. */
function fromCallSyntax(
  text: string,
  emitName: string,
  whole: boolean,
): Record<string, unknown> | null {
  const re = new RegExp(`(?<![\\w])(?:functions\\.)?${escapeRegExp(emitName)}\\s*\\(\\s*(?=\\{)`, "g");
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const start = m.index + m[0].length;
    const end = balancedObjectEnd(text, start);
    if (end === -1) continue;
    const args = asRecord(parseJson(text.slice(start, end)));
    if (args === null) continue;
    if (whole) {
      const rest = text.slice(end).trim();
      if (text.slice(0, m.index).trim() !== "" || !/^\)\s*;?$/.test(rest)) continue;
    }
    return args;
  }
  return null;
}

/** A bare object: the arguments themselves, or `{"name", "arguments"}`. */
function fromObject(
  candidates: readonly string[],
  emitName: string,
  acceptBare: boolean,
): Record<string, unknown> | null {
  for (const candidate of candidates) {
    if (!candidate.startsWith("{") || !candidate.endsWith("}")) continue;
    const record = asRecord(parseJson(candidate));
    if (record === null) continue;
    if (typeof record.name === "string") {
      if (!sameName(record.name, emitName)) continue;
      const args = record.arguments ?? record.parameters;
      const parsed = asRecord(typeof args === "string" ? parseJson(args) : args);
      if (parsed !== null) return parsed;
      continue;
    }
    if (acceptBare) return record;
  }
  return null;
}

function objectCandidates(cleaned: string, whole: string): string[] {
  const out = [whole];
  for (const m of cleaned.matchAll(ANY_FENCE)) out.push((m[1] ?? "").trim());
  return out;
}

/** Index just past the `}` closing the object that opens at `start`, or -1. */
function balancedObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

function sameName(written: string, emitName: string): boolean {
  return written.trim().replace(/^functions\./, "") === emitName;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
