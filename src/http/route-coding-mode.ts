import { getConfig } from "../config/index.js";
import {
  CODING_MODES,
  codingModeLook,
  resolveCodingMode,
  type CodingMode,
} from "../approval/coding-mode.js";
import { clampApprovalLevel } from "../approval/approval-level.js";
import { openaiError } from "./openai-errors.js";
import { readJsonBody, sendError, sendJson, type HttpHandler } from "./request-context.js";

/**
 * `GET /api/coding-mode` and `POST /api/coding-mode` — the composer's
 * coding mode (default / plan / auto / bypass) over HTTP.
 *
 * This is the TUI's `onCodingModeChanged` verbatim: resolve the mode
 * against the configured baseline, then move the LIVE ladder and the
 * LIVE plan flag — `runtime.setApprovalLevel` and `runtime.setPlanMode`
 * — and write nothing to config.json. The mode is a stance for this
 * session; the persisted baseline stays whatever `agent.approvalLevel`
 * says, so a session that passed through `bypass` cannot leave the
 * machine trusting everything on the next boot.
 *
 * Until now that pair of setters had exactly one caller, the TUI, so no
 * HTTP client could offer the mode at all.
 *
 * Per chat (ATO-4205): with a `sessionId` (POST body, GET query) the mode
 * is that chat's alone. The desktop sends one, so Bypass picked in one
 * chat no longer runs every chat in Bypass; a chat that picked nothing
 * follows the standing stance, which is what a new chat starts in (Claude
 * Code: a new session starts in the default mode). Without a `sessionId`
 * the call moves the standing stance, as before.
 */
function isCodingMode(value: unknown): value is CodingMode {
  return typeof value === "string" && (CODING_MODES as readonly string[]).includes(value);
}

/** Session ids are opaque to this route; it only refuses what cannot be one. */
const MAX_SESSION_ID_LENGTH = 256;

function isSessionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_SESSION_ID_LENGTH;
}

function baseLevel(): ReturnType<typeof clampApprovalLevel> {
  return clampApprovalLevel(getConfig().agent.approvalLevel);
}

/**
 * Read the live switches back as the mode they amount to — the BOOT SEED
 * ONLY, never the readback of a choice.
 *
 * `resolveCodingMode` is not injective, so this cannot be the answer to
 * "what did the operator pick". At `agent.approvalLevel: 5` — a real
 * operator configuration — `default`, `auto` and `bypass` all resolve to
 * level 5 with plan off, so every one of them reads back as `bypass`
 * here. The TUI never infers either: it holds the mode in view state
 * (src/tui/tui-state.ts `codingMode: CodingMode`, initially "default").
 *
 * What inference is genuinely good for is the first GET of a process,
 * before anyone has chosen anything: an agent started with
 * `--no-approval` really is sitting at level 5, and saying `bypass` there
 * is honest where saying `default` would be a lie. Note the consequence
 * at approvalLevel 5: the seed reports `bypass`, so the desktop chip
 * opens red until a mode is chosen. That is the live gate, not a bug.
 */
function inferMode(planMode: boolean, level: number, base: number): CodingMode {
  if (planMode) return "plan";
  if (level >= 5) return "bypass";
  if (level > base || (level >= 2 && base < 2)) return "auto";
  return "default";
}

export interface CodingModeHandlers {
  readonly get: HttpHandler;
  readonly set: HttpHandler;
}

/** The stance a chat chose, and the base it was resolved against. */
interface Chosen {
  readonly mode: CodingMode;
  readonly base: number;
}

/** Key of the standing stance (a call without a `sessionId`) in `chosen`. */
const STANDING = Symbol("standing");

/**
 * The GET and the POST share one closure, and that is the whole point.
 *
 * The chosen stances are per-process state, one per chat plus the
 * standing one, so they belong to the pair of handlers, created once in
 * `buildRouteTable`. Two independent factories could not do it, and a
 * module-level `let` would leak between servers inside one vitest worker.
 */
export function createCodingModeHandlers(): CodingModeHandlers {
  /**
   * What was last POSTed, per chat and for the standing stance. Each entry
   * remembers the base it was resolved against: `snapshot` recomputes
   * `baseLevel` from `getConfig()` on every read, so an edit to
   * `agent.approvalLevel` while `serve` runs moves the baseline out from
   * under a stance resolved against the old one (`default` chosen at base
   * 5, base lowered to 1, would answer mode `default` / baseLevel 1 /
   * approvalLevel 5, a triple `resolveCodingMode` never produces). Such an
   * entry is no longer an answer to anything: it is dropped and the seed,
   * read from the live switches, answers instead.
   */
  const chosen = new Map<string | typeof STANDING, Chosen>();

  /** The entry for `key` if still current; `"stale"` when the base moved under it. */
  const take = (key: string | typeof STANDING, base: number): CodingMode | "stale" | null => {
    const entry = chosen.get(key);
    if (entry === undefined) return null;
    if (entry.base !== base) {
      chosen.delete(key);
      return "stale";
    }
    return entry.mode;
  };

  const snapshot = (
    ctx: {
      runtime: {
        getPlanMode(sessionId?: string): boolean;
        getApprovalLevel(sessionId?: string): number;
      };
    },
    sessionId: string | undefined,
  ) => {
    const base = baseLevel();
    const planMode = ctx.runtime.getPlanMode(sessionId);
    const approvalLevel = ctx.runtime.getApprovalLevel(sessionId);
    // A chat that chose nothing follows the standing stance, and reads it.
    let picked = sessionId === undefined ? take(STANDING, base) : take(sessionId, base);
    if (picked === null && sessionId !== undefined) picked = take(STANDING, base);
    const mode = picked !== null && picked !== "stale" ? picked : inferMode(planMode, approvalLevel, base);
    return { mode, approvalLevel, planMode, baseLevel: base, look: codingModeLook(mode) };
  };

  const get: HttpHandler = async (req, res, ctx) => {
    const raw = new URL(req.url ?? "/", "http://localhost").searchParams.get("sessionId");
    if (raw !== null && !isSessionId(raw)) {
      sendError(res, 400, openaiError("sessionId must be a non-empty string"));
      return;
    }
    sendJson(res, 200, snapshot(ctx, raw ?? undefined));
  };

  const set: HttpHandler = async (req, res, ctx) => {
    let body: { mode?: unknown; sessionId?: unknown };
    try {
      body = await readJsonBody<{ mode?: unknown; sessionId?: unknown }>(req);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendError(res, 400, openaiError(`Invalid JSON: ${message}`));
      return;
    }
    if (!isCodingMode(body.mode)) {
      sendError(res, 400, openaiError(`mode must be one of ${CODING_MODES.join("|")}`));
      return;
    }
    if (body.sessionId !== undefined && body.sessionId !== null && !isSessionId(body.sessionId)) {
      sendError(res, 400, openaiError("sessionId must be a non-empty string"));
      return;
    }
    const sessionId = isSessionId(body.sessionId) ? body.sessionId : undefined;
    const base = baseLevel();
    const resolved = resolveCodingMode(body.mode, base);
    // With a sessionId only that chat moves; without one, the standing stance.
    ctx.runtime.setApprovalLevel(resolved.approvalLevel, sessionId);
    ctx.runtime.setPlanMode(resolved.planMode, sessionId);
    // Remember the stance itself, not just its projection onto the two
    // switches (the projection is lossy, see `inferMode`), with its base.
    chosen.set(sessionId ?? STANDING, { mode: body.mode, base });
    sendJson(res, 200, snapshot(ctx, sessionId));
  };

  return { get, set };
}
