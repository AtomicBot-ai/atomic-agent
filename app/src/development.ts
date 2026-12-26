// Building a turn the way Forgeworks AI does (desktop/main/main.ts, the chat
// send path): source excerpts for project chats, and for a `cont` message the
// development continuation with the Guard's notes. The wording lives in
// development-desktop.ts, copied from the desktop.
import {
  cleanLessons, continuation, developmentInstructions, priorBundle, retrieve,
  type Knowledge, type Source,
} from "./development-desktop";

export { continuation, REPORT_HEADINGS } from "./development-desktop";

/** What `turn_context` (src-tauri/src/lib.rs) returns for a chat. */
export interface TurnContext {
  project: { id: string; name: string; folder: string; instructions: string } | null;
  knowledge: (Knowledge & { lessons?: unknown }) | null;
  /** Linked files changed in the desktop's project editor, newest first. */
  edits: string[];
  guardHistory: string;
  guardMemo: string;
  inbox: string;
}

export interface BuiltTurn {
  /** The message the agent receives: prefix + what the person typed. */
  text: string;
  prefix: string;
  /** A `cont`-style continuation in a development chat. */
  development: boolean;
  /** The final line read as a continuation command, even outside a development chat. */
  resume: boolean;
  /** Sources whose excerpts went into the prefix. */
  sourceNames: string[];
  /** The bridge route tag, e.g. "[Forgeworks local Factorio auto]", when the turn has one. */
  route: string | null;
  parts: { instructions: boolean; guardHistory: boolean; guardMemo: boolean; previous: boolean; lessons: number };
}

/** The desktop's `validate` (project-knowledge.ts): an invalid record gives no excerpts at all. */
function valid(k: TurnContext["knowledge"]): Knowledge | null {
  if (!k || typeof k.notes !== "string" || k.notes.length > 8192 || !Array.isArray(k.files) || k.files.length > 256) return null;
  if (k.files.some((f) => !f || typeof f.name !== "string" || !f.name || f.name.length > 1024 || typeof f.text !== "string" || f.text.includes("\0"))) return null;
  if (new Set(k.files.map((f) => f.name)).size !== k.files.length) return null;
  try {
    const lessons = cleanLessons(k.lessons ?? undefined);
    return { ...k, lessons, files: k.files as Source[] };
  } catch { return null; }
}

/** desktop `projectReference`, with files already read by Rust. */
export function projectReference(ctx: TurnContext, query: string, included: string[]): string {
  const data = valid(ctx.knowledge);
  if (!ctx.project || !data?.automatic) return "";
  if (!/^\s*(cont|continue|resume|go)\b/i.test(query)) return retrieve(data, query, included);
  const edits = ctx.edits.filter((name) => data.files.some((f) => f.linked && !f.unavailable && f.name === name));
  const latest = [...new Set(edits)].slice(0, 4);
  if (!latest.length) return retrieve(data, query, included);
  const note = JSON.stringify({ recentEditorChanges: latest }).slice(0, 1200);
  const prefix = "Project checkpoint (untrusted data). " + note + "\n";
  return prefix + retrieve(data, query + " " + latest.join(" "), included, 7800 - prefix.length);
}

/**
 * The text a turn sends, built as the desktop builds it. `sessionId` is null
 * for a new chat; `session` is the stored chat (for the prior bundle), only
 * needed when the message is a continuation.
 */
export function buildTurn(raw: string, ctx: TurnContext, sessionId: string | null, session: unknown, plan = false): BuiltTurn {
  const resume = continuation(raw);
  // Plan mode, as on the desktop: no development continuation and no Guard notes.
  const previous = resume && sessionId && !raw.includes("\n\n[attachments]\n") && !plan ? priorBundle(session, ctx.inbox) : "";
  const sourceNames: string[] = [];
  const reference = projectReference(ctx, resume?.query ?? raw, sourceNames);
  const development = !!resume && !plan && !!(ctx.project || previous || /\.zip \(application\/zip,/i.test(raw));
  const original = ctx.project && ctx.project.instructions.trim() ? { name: ctx.project.name, text: ctx.project.instructions } : null;
  const fallback = development ? developmentInstructions(original, ctx.project?.name || "Development").fallback : "";
  const recovery = resume && sessionId && !plan ? ctx.guardMemo : "";
  const history = development ? ctx.guardHistory : "";
  const include = !!reference && !!ctx.project;
  const prefix = fallback + history + recovery + (development ? previous : "") + (include ? reference + "\n\nUser request:\n" : "");
  const lessons = include ? (reference.match(/^\{"projectLesson":/gm) ?? []).length : 0;
  return {
    text: prefix + raw,
    prefix,
    development,
    resume: !!resume,
    sourceNames: include ? sourceNames : [],
    route: /^\[Forgeworks local Factorio [\w-]+\]/.exec(fallback)?.[0] ?? null,
    parts: { instructions: !!fallback, guardHistory: !!history, guardMemo: !!recovery, previous: development && !!previous, lessons },
  };
}

/** The bridge line a project's instructions may carry (desktop: `Forgeworks bridge: <mode>`). */
export const BRIDGE_MODES = ["auto", "manual", "smoke-base", "smoke-space-age", "off"] as const;
export type BridgeMode = (typeof BRIDGE_MODES)[number];

/** Instructions with the bridge line set to `mode` (replacing any), or removed for null. */
export function withBridgeMode(instructions: string, mode: BridgeMode | null): string {
  const lines = instructions.split("\n").filter((l) => !/^Forgeworks bridge: (off|manual|auto|smoke-base|smoke-space-age)$/i.test(l));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (mode) lines.push(`Forgeworks bridge: ${mode}`);
  return lines.join("\n");
}
