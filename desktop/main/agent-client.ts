import type { ChatExportWire } from "./chat-export.js";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import { LineSplitter, lineLevel } from "./agent-output.js";
// r5 item 9 — the supervised `atag serve` child gets the desktop state dir.
import { agentEnv, DESKTOP_STATE_DIR } from "./state-dir.js";
import { localLlamaKeyFor } from "./local-llama-key.js";
import { chatSessionIdFor } from "./chat-session.js";
import { incognitoBodyField } from "./incognito-chats.js";
import { runMemoryWrite, type MemoryWriteResult } from "./memory-write.js";
import { projectBodyFields as projectFields } from "./projects-store.js";
import { reasoningBodyField, type ReasoningLevel } from "./reasoning-level.js";
import {
  pairingRequest,
  readPairingReply,
  TELEGRAM_PAIRING_PATH,
  type TelegramPairingOp,
  type TelegramPairingResult,
} from "./telegram-pairing.js";
import { readPhoneAccess, serveHostFor, servePortFor, withServeHost } from "./phone-access.js";
import {
  agentBinaryCandidates,
  bundledAgentFileName,
  commandLineProbe,
  installHint,
  looksLikeServeCommand,
  procCmdline,
  serveWatchArgs,
  stopPlan,
  WATCH_SENTINEL_SOURCE,
  WINDOWS_GRACEFUL_MS,
} from "./platform.js";
import { serveSpawnArgs, startServe } from "./serve-launch.js";

/**
 * Supervises one `atag serve` child process and speaks to it over the
 * loopback HTTP API.
 *
 * Why HTTP and not the NDJSON sidecar: the sidecar entry point
 * (`dist/sidecar/main.js`) only exists in a source checkout, while the
 * shipped single-file binary exposes `serve`. A desktop app has to work
 * against the thing users actually installed, so the desktop client
 * drives the same surface the CLI documents:
 *
 *   GET  /health                    liveness + llama-server reachability
 *   GET  /api/capabilities          paths, tool inventory, agent config
 *   GET  /api/config                the user config file, verbatim
 *   GET  /api/skills                installed skills
 *   GET  /api/tasks                 durable tasks
 *   GET  /api/sessions              persisted sessions
 *   GET  /v1/models                 OpenAI-compatible model list
 *   POST /v1/chat/completions       the agent loop, streamed as SSE
 *   GET  /api/events                SSE stream of approval requests
 *   POST /api/approval/resolve      allow-once | allow-in-chat | allow-always | deny
 *   POST /api/question/answer       an ask_user question's answer (ATO-1502)
 *
 * The server is bound to 127.0.0.1 on an ephemeral port and gated by a
 * bearer token generated per launch, so nothing outside this app can
 * reach the agent.
 */

/**
 * What the approval card may answer. `allow-in-chat` (ATO-473) is the
 * agent's shape grant for the rest of the chat; an agent offers it only
 * when `/api/capabilities` lists it in `agent.approvalDecisions`, and an
 * older one answers it with a 400 (the renderer then sends allow-once).
 * `allow-always` (ATO-1142) saves an approval rule; the card offers it only
 * for a request whose `approval_request` frame says `canAlways: true`, and
 * a 400 leaves the card open for Allow once or Deny.
 */
export type ApprovalDecision = "allow-once" | "allow-in-chat" | "allow-always" | "deny";
export const APPROVAL_DECISIONS: readonly ApprovalDecision[] = ["allow-once", "allow-in-chat", "allow-always", "deny"];

export type AgentState =
  | "stopped"
  | "starting"
  | "connected"
  | "missing-binary"
  | "error";

export interface AgentStatus {
  state: AgentState;
  binary: string | null;
  port: number | null;
  workingDir: string;
  llama: { url: string; reachable: boolean } | null;
  error: string | null;
}

/**
 * How long a freshly spawned `atag serve` gets to answer /health.
 *
 * Two very different boots hide behind one spawn. On a cloud route the
 * agent is up in a second or two. On the LOCAL route it also probes the
 * llama backend, and the managed daemon beside it is loading a
 * multi-gigabyte GGUF off disk — measured here at 3 s on an idle Mac, but
 * far longer whenever the disk is busy (a model download running in
 * another window is enough). Thirty seconds was fine for the cloud case
 * and too tight for the local one: the agent came back a few seconds
 * later, healthy, having already told the operator it had failed.
 *
 * So the local route gets a longer rope. This is patience, not a
 * pretence: the window still says the agent is starting the whole time,
 * and if the deadline really passes it still reports the failure with the
 * limit it actually waited.
 */
const HEALTH_TIMEOUT_MS = 30_000;
const HEALTH_TIMEOUT_LOCAL_MS = 120_000;
const HEALTH_POLL_MS = 300;
/* ATO-157: `atag serve` answers its first /health well inside a second on a
   switch's restart, so the first seconds are looked at three times as often:
   a 300 ms step alone put up to 300 ms of nothing on every switch. */
const HEALTH_POLL_FAST_MS = 100;
const HEALTH_FAST_FOR_MS = 3_000;

/**
 * Stopping the agent: SIGTERM, a grace to close by itself, then SIGKILL.
 *
 * `atag serve` closes in well under a second when it is idle. It does not
 * close at all while its scheduler waits on a task's turn: the runtime's
 * shutdown awaits the tick in flight, and a turn parked on a provider outage
 * holds that tick for up to five minutes. That is what backlog 41 caught on
 * a Mac deep in swap: a switch to the cloud stopped the local model server
 * under a recurring task's turn, the agent said "SIGTERM received, closing"
 * and nothing after it, and four seconds later it was killed. No grace a
 * person would sit through covers that case, and a longer one only makes
 * every such switch slower, so the grace stays where it was. What changed is
 * what the SIGKILL means: it is this client's own doing, and it is never
 * reported as the agent failing (see childExited).
 *
 * After the SIGKILL the exit itself is waited for, bounded: the next agent
 * is started once the old one has let go of its port and its databases.
 */
const STOP_GRACE_MS = 4_000;
const KILL_WAIT_MS = 3_000;
/**
 * An agent still there after its SIGKILL is let go of (one stuck in the
 * kernel, on a Mac deep in swap): this is how long the next start — or a
 * later stop asked whether the agent is gone — waits for it, without
 * blocking the main thread. It holds the databases while it is there.
 */
const LINGER_WAIT_MS = 5_000;
/** ATO-661: the compact POST's body, `{"instructions": …}` only when the person said what to keep. */
export function compactBody(instructions?: string): string {
  const keep = typeof instructions === "string" ? instructions.trim() : "";
  return keep ? JSON.stringify({ instructions: keep }) : "{}";
}

/**
 * ATO-259: a manual compaction is answered when the summary is written.
 * The agent caps the whole operation at ten minutes by default
 * (compaction.maxTotalTimeoutMs); one more minute covers the queue wait.
 */
const COMPACT_TIMEOUT_MS = 11 * 60_000;

/**
 * POST to the agent over `node:http`, for a route that answers only when
 * its work is done. Not `fetch`: Node's built-in fetch is undici, whose
 * `headersTimeout` and `bodyTimeout` are 300 000 ms each by default and
 * sit below every `AbortSignal` this file arms. A compaction that took
 * longer than five minutes died at the five-minute mark as a bare
 * `fetch failed` (cause `UND_ERR_HEADERS_TIMEOUT`), the dropped request
 * cancelled the compaction on the agent's side, and the window reported a
 * failure the agent never had.
 *
 * Why not a dispatcher with longer deadlines: the desktop does not ship
 * `undici`, and the agent measured that Node's fetch rejects a
 * per-request dispatcher from the npm package outright
 * (`UND_ERR_INVALID_ARG`, src/llm/transport-deadlines.ts). The other way
 * is `setGlobalDispatcher`, which would lift the ceiling for every fetch
 * in the main process. `node:http` has no response deadline of its own,
 * so the caller's signal is the only clock, and nothing else changes.
 */
export function postAndWait(
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      url,
      { method: "POST", headers: { ...headers, "content-length": String(Buffer.byteLength(body)) }, signal },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
        res.on("close", () => {
          if (!res.complete) reject(new Error("the agent closed the connection before it answered"));
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * A failed request in words, with its cause. Node's fetch throws
 * `TypeError: fetch failed` for every transport failure and puts what
 * happened (`ECONNREFUSED`, `UND_ERR_HEADERS_TIMEOUT`, …) on `err.cause`,
 * so the bare message names nothing. The message stays first, so the
 * renderer's `fetch failed` matching keeps working.
 */
export function requestErrorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  if (!cause || typeof cause !== "object") return err.message;
  const { code, message } = cause as { code?: unknown; message?: unknown };
  const said = typeof message === "string" ? message.trim() : "";
  const id = typeof code === "string" ? code : "";
  const detail = id && said && !said.includes(id) ? `${id}: ${said}` : said || id;
  return detail && !err.message.includes(detail) ? `${err.message} (${detail})` : err.message;
}

/** ATO-4569 / ATO-4570: one post-reply offer from `POST /api/offers/post-reply` (src/runtime/offers/). */
export interface PostReplyOffer {
  kind: "repeat_task" | "connect_channel";
  question: string;
  detail: string;
  cadence?: "daily" | "weekdays" | "weekly";
  /** The hour suggested first, 0 to 23 local time. */
  hour?: number;
  request?: string;
}

/** ATO-4569 / ATO-4570: the body of `POST /api/offers/post-reply/answer`. */
export interface PostReplyOfferAnswerBody {
  offer: "repeat_task" | "connect_channel";
  answer: "accept" | "no_thanks" | "later";
  sessionId?: string;
  cadence?: "daily" | "weekdays" | "weekly";
  /** The hour the repeat runs at, 0 to 23 local time; the agent uses 9 when absent. */
  hour?: number;
}

/** ATO-1461: the agent's `GET /api/fallback/local-question` answer (src/runtime/append-local-question.ts). */
export interface AppendLocalQuestionStatus {
  question: string | null;
  detail: string | null;
  appendLocal: boolean;
  answer: "keep" | "off" | null;
}

/** ATO-1250: the agent's `GET /api/project-trust` answer (src/runtime/project-trust.ts). */
export interface ProjectTrustStatus {
  workingDir: string;
  pending: { skills: string[]; instructions: string[] };
  trusted: { skills: string[]; instructions: string[] };
  declined: { skills: string[]; instructions: string[] };
  questionId: string | null;
  question: string | null;
  hasEarlierAnswer: boolean;
  hint: string;
}
/** ATO-2441: the agent's `GET /api/commands` answer (src/http/route-commands.ts). */
export interface CommandListing {
  workingDir: string;
  commands: Array<{ name: string; command: string; description: string; argumentHint?: string; source: string; model?: string; runsShell?: boolean }>;
  hiddenProjectCommands: number;
  errors: string[];
}
/**
 * ATO-2441: the agent's `POST /api/commands/render` answer. ATO-2285: an own
 * command's `model:` comes back resolved as `turnModel` (the fields for
 * `POST /v1/chat/completions`, that one turn only) or as `modelRefused`
 * (why it cannot be used; the turn runs on the current model).
 */
export interface CommandRendered {
  text: string;
  source: string;
  model?: string;
  turnModel?: { provider_id: string; provider_model: string };
  modelRefused?: string;
}
export interface ProjectTrustAnswerBody {
  sessionId?: string;
  workingDir?: string;
  answer: "trust" | "decline";
  questionId?: string;
  scope?: "all";
}

/** ATO-1144: one saved approval rule, as `GET /api/approval-rules` lists it. */
export interface ApprovalRule {
  id: string;
  decision: "allow" | "ask" | "deny";
  tool?: string;
  category?: string;
  commandPrefix?: string[];
  path?: string;
  project?: string;
  createdAt?: string;
  source?: "prompt" | "user";
  note?: string;
}

/** ATO-1144: `GET /api/approval-rules`. `projectRules` are read-only (the folder's own file). */
export interface ApprovalRulesList {
  rules: ApprovalRule[];
  globalPath: string;
  projectPath?: string;
  projectRules: ApprovalRule[];
}

/**
 * ATO-1087: the agent's offline mode (network kill switch, ATO-1084) as
 * `GET/POST /api/offline-mode` reports it. `egress` counts traffic to
 * anything but this computer since `since` (reset when the mode turns on).
 */
export interface OfflineModeStatus {
  enabled: boolean;
  egress: { bytesOut: number; requestsOut: number; requestsBlocked: number; since: string } | null;
}

/**
 * ATO-1082: Privacy Shield as `GET/POST /api/privacy-shield` reports it.
 * `masked` is the distinct values (emails, phones, cards, IBANs, keys) the
 * agent masked before they went to a cloud model, since it started; null
 * when the agent sent no readable number.
 */
export interface PrivacyShieldStatus {
  enabled: boolean;
  masked: number | null;
  /**
   * ATO-2527: names, addresses and organisations found by a local model:
   * `{ enabled, state: "off" | "ready" | "no-local-model" | "provider-not-shielded", model }` as the
   * agent sent it (renderer/privacy-names.js checks the shape), or null
   * from an agent without the names switch.
   */
  localNames: unknown;
  /**
   * ATO-3033: `{ shielded, provider, kind }` for the active chat provider
   * (ATO-3029), as the agent sent it (renderer/privacy-shield.js checks the
   * shape), or null from an agent without it.
   */
  coverage: unknown;
}

/** The `error.message` of an agent's JSON error body, else the HTTP status. */
function errorMessage(text: string, status: number): string {
  try {
    return (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? `HTTP ${status}`;
  } catch {
    return `HTTP ${status}`;
  }
}

/**
 * Where the agent might be, in order of preference.
 *
 * `ATOMIC_AGENT_BIN` wins — that is how a driven test aims the app at a
 * particular build.
 *
 * Then THE AGENT INSIDE THIS APP. A packaged build ships the matching
 * agent in `Resources/agent`, and it is preferred over anything installed
 * because it is the only one guaranteed to be the same version as the
 * window drawing it. That is the bug it fixes: the coding-mode chip was
 * greyed out and captioned with an internal route name because the agent
 * the app happened to find — a released 0.5.5 install — has no
 * `/api/coding-mode`. Shipping the pair together is the fix; the message
 * about needing a newer agent is still there for a run that has no
 * bundled agent to fall back on.
 *
 * After that, a locally built `~/atag-agent/bin/atag` (a developer
 * checkout), then the released install. Nothing here repoints
 * `~/.local/bin/atag`, so a terminal `atag` keeps running whatever was
 * installed, and the diagnostics line names the binary actually started.
 */
export function bundledAgentPath(): string | null {
  /* `process.resourcesPath` is only meaningful in a packaged app; in a dev
     run it points into the Electron install, where there is no agent. Both
     cases are handled by simply testing the path. */
  const root = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (!root) return null;
  return join(root, "agent", bundledAgentFileName(process.platform));
}

/* The list itself is platform.ts's agentBinaryCandidates, so the Windows
   and Linux arms are under unit test; the override still wins, so a driven
   run can aim the app at one build. */
function candidateBinaries(): string[] {
  const root = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return agentBinaryCandidates({
    platform: process.platform,
    home: homedir(),
    env: process.env,
    resourcesPath: root,
  });
}

export function resolveBinary(): string | null {
  for (const candidate of candidateBinaries()) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error("no port"))));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** `4 s`, `0.3 s`: a wait as the log says it. */
const seconds = (ms: number) => `${Number.isInteger(ms / 1000) ? ms / 1000 : (ms / 1000).toFixed(1)} s`;

/* ------------------------------------------------------- orphan reaping ---
   r6 (human-scenario round). `before-quit` stops the child, and that is the
   only thing that ever did. Every OTHER way this app ends — Force Quit, a
   crash in the main process, a SIGKILL from a test harness, the machine
   running out of memory and the kernel picking Electron — leaves `atag serve`
   alive, reparented to launchd, holding its port and a few hundred megabytes,
   for ever. Nothing ever came back for it.

   Driving found this the expensive way: 108 orphaned `atag serve` processes on
   this Mac, the oldest four days old, together holding about 3.4 GB. The
   machine was so far into swap that the wizard's own `atag config get` blew
   its 30-second timeout and first-run died on "Command failed" — an app defect
   presenting as a model-shaped failure two removes away. `npm run smoke` could
   never see this: it asserts on one live app, and the damage is what is left
   behind after that app is gone.

   The fix that works without touching the agent: this app is the only writer
   of its own state directory, so a `serve.json` in there names the child it
   last started. The next launch reads it and, if that process is still alive
   AND is still an `atag serve` on the port we recorded, kills it before
   spawning its replacement. A live desktop app always has its own child, so
   anything the file names at start time is by definition an orphan.

   Scoped by state directory, which is what makes it safe with several lanes
   (and the operator's own window) running at once: each has its own
   directory, its own file, and reaps only what it itself left behind. */

/** What this app last spawned, so the next launch can come back for it. */
interface ServeRecord {
  pid: number;
  port: number;
  startedAt: number;
}

function serveRecordPath(): string {
  return join(DESKTOP_STATE_DIR, "serve.json");
}

/** The command line of a live pid, or null if it is not running. */
export function commandOf(pid: number): string | null {
  try {
    // The command line is the one thing that answers "is this the same
    // process, or a pid that got reused since we wrote it down". macOS asks
    // `ps -o command= -p`; Linux reads /proc; Windows asks CIM.
    const probe = commandLineProbe(process.platform, pid, process.env.SystemRoot);
    if (probe.kind === "procfs") return procCmdline(readFileSync(probe.file, "utf8")).trim() || null;
    return execFileSync(probe.command, probe.args, {
      encoding: "utf8",
      timeout: process.platform === "win32" ? 10_000 : 4000,
      windowsHide: true,
    }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * ATO-921: `commandOf` without blocking the main process. On Windows the
 * probe is a cold PowerShell with a CIM query (often 1-3 s, up to the 10 s
 * timeout on a slow or scanned machine); run synchronously on Electron's main
 * process it froze the window long enough for Windows to call it
 * unresponsive. Every caller on a path the window waits on uses this one.
 */
export function commandOfAsync(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const probe = commandLineProbe(process.platform, pid, process.env.SystemRoot);
      if (probe.kind === "procfs") {
        resolve(procCmdline(readFileSync(probe.file, "utf8")).trim() || null);
        return;
      }
      execFile(
        probe.command,
        probe.args,
        { encoding: "utf8", timeout: process.platform === "win32" ? 10_000 : 4000, windowsHide: true },
        (err, stdout) => resolve(err ? null : String(stdout).trim() || null),
      );
    } catch {
      resolve(null);
    }
  });
}

/** True when `pid` really is the `atag serve` we recorded on `port`. */
function looksLikeOurServe(pid: number, port: number): boolean {
  const cmd = commandOf(pid);
  if (!cmd) return false;
  return looksLikeServeCommand(cmd, port);
}

async function looksLikeOurServeAsync(pid: number, port: number): Promise<boolean> {
  const cmd = await commandOfAsync(pid);
  return cmd ? looksLikeServeCommand(cmd, port) : false;
}

/** A short blocking pause. `/bin/sleep` on macOS, as it always was; there is
    no such binary on Windows, so everywhere else it is Atomics.wait. */
function sleepSync(ms: number): void {
  if (process.platform === "darwin") {
    execFileSync("/bin/sleep", [String(ms / 1000)]);
    return;
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Windows (ATO-177): the stand-in for the app that `atag serve` watches, so
 * ending it asks the agent to close by itself (platform.ts serveWatchArgs).
 * This app's own executable run as Node: no other binary to ship or find. Its
 * stdin is a pipe from the app, so it ends with the app however the app ends.
 * Null when it could not be started; the agent then watches the app itself, as
 * before, and a stop is the tree kill alone.
 */
function spawnWatchSentinel(): ChildProcess | null {
  try {
    const sentinel = spawn(process.execPath, ["-e", WATCH_SENTINEL_SOURCE], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    });
    sentinel.on("error", () => {});
    sentinel.stdin?.on("error", () => {});
    return sentinel.pid ? sentinel : null;
  } catch {
    return null;
  }
}

/** Windows: end `pid` and everything it started (see platform.ts stopPlan). */
function taskkillTree(pid: number): Promise<void> {
  const plan = stopPlan("win32", pid, process.env.SystemRoot);
  if (plan.kind !== "taskkill") return Promise.resolve();
  return new Promise((resolve) => {
    execFile(plan.command, plan.args, { timeout: 10_000, windowsHide: true }, () => resolve());
  });
}

/**
 * Kill whatever the last run of this app left behind in this state dir.
 * Returns what it reaped, so the caller can say so in the log.
 *
 * Backlog 41: it can only ever find a child of THIS run if one was let go of
 * without its record being cleared, and the one thing that did that — the
 * old child's exit handler clearing the record of the child started after it
 * — is gone (childExited only acts for the child it was registered on, and
 * only ever clears the record that names that child's pid). The other one is
 * a child a stop let go of when it was still there after its SIGKILL: its
 * record is kept for the next launch, and `own` names it so this run leaves
 * it alone — it is not an orphan of a previous run, it has had its SIGKILL
 * already, and the blocking wait below would freeze the window for nothing.
 * `path` is the record of one AgentClient: the app's own, or a smoke check's.
 */
export function reapOrphanedServe(
  path: string = serveRecordPath(),
  own: ReadonlySet<number> = new Set(),
): { pid: number; killed: boolean } | null {
  let rec: ServeRecord;
  try {
    rec = JSON.parse(readFileSync(path, "utf8")) as ServeRecord;
  } catch {
    return null; // no record, unreadable, or not JSON — nothing to reap
  }
  if (!rec || typeof rec.pid !== "number" || typeof rec.port !== "number") {
    forgetServeRecord(path);
    return null;
  }
  if (own.has(rec.pid)) return null;
  if (!looksLikeOurServe(rec.pid, rec.port)) {
    // Gone already, or the pid belongs to something else now. Either way the
    // record is stale, and killing a stranger's pid is the one thing this
    // must never do.
    forgetServeRecord(path);
    return null;
  }
  let killed = false;
  try {
    if (process.platform === "win32") {
      // No signals: end the orphan and its tree in one step. Blocking for
      // the same reason as below — two agents on one state directory.
      const plan = stopPlan("win32", rec.pid, process.env.SystemRoot);
      if (plan.kind === "taskkill") {
        execFileSync(plan.command, plan.args, { timeout: 10_000, windowsHide: true, stdio: "ignore" });
      }
      killed = true;
    } else {
      process.kill(rec.pid, "SIGTERM");
      // Give it a moment to close its sqlite handles, then insist. This is a
      // blocking wait on purpose: it runs before the replacement is spawned,
      // and two agents on one state directory is worse than a slow launch.
      const until = Date.now() + 3000;
      while (Date.now() < until && looksLikeOurServe(rec.pid, rec.port)) {
        sleepSync(100);
      }
      if (looksLikeOurServe(rec.pid, rec.port)) process.kill(rec.pid, "SIGKILL");
      killed = true;
    }
  } catch {
    /* it exited between the check and the signal — the good outcome */
  }
  forgetServeRecord(path);
  return { pid: rec.pid, killed };
}

/**
 * ATO-921: `reapOrphanedServe` for an agent start, which runs while the
 * window is up. Same decisions in the same order; the probe, the Windows tree
 * kill and the POSIX wait no longer block the main process. The synchronous
 * one stays for the boot-time state-dir step, before any window exists.
 */
export async function reapOrphanedServeAsync(
  path: string = serveRecordPath(),
  own: ReadonlySet<number> = new Set(),
): Promise<{ pid: number; killed: boolean } | null> {
  let rec: ServeRecord;
  try {
    rec = JSON.parse(readFileSync(path, "utf8")) as ServeRecord;
  } catch {
    return null;
  }
  if (!rec || typeof rec.pid !== "number" || typeof rec.port !== "number") {
    forgetServeRecord(path);
    return null;
  }
  if (own.has(rec.pid)) return null;
  if (!(await looksLikeOurServeAsync(rec.pid, rec.port))) {
    forgetServeRecord(path);
    return null;
  }
  let killed = false;
  try {
    if (process.platform === "win32") {
      // Awaited before the replacement is spawned: two agents on one state
      // directory is worse than a slow launch, but the window keeps painting.
      await taskkillTree(rec.pid);
      killed = true;
    } else {
      process.kill(rec.pid, "SIGTERM");
      const until = Date.now() + 3000;
      while (Date.now() < until && (await looksLikeOurServeAsync(rec.pid, rec.port))) {
        await new Promise((r) => setTimeout(r, 100));
      }
      if (await looksLikeOurServeAsync(rec.pid, rec.port)) process.kill(rec.pid, "SIGKILL");
      killed = true;
    }
  } catch {
    /* it exited between the check and the signal — the good outcome */
  }
  forgetServeRecord(path);
  return { pid: rec.pid, killed };
}

function rememberServeRecord(path: string, pid: number, port: number): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const rec: ServeRecord = { pid, port, startedAt: Date.now() };
    writeFileSync(path, JSON.stringify(rec), { mode: 0o600 });
  } catch {
    /* an unwritable state dir is already reported elsewhere; never block a
       launch on the bookkeeping file */
  }
}

/**
 * Clear the record. With `pid`, only when it names that pid: a child's exit
 * clears its own record and never its successor's (backlog 41).
 */
function forgetServeRecord(path: string, pid?: number): void {
  try {
    if (pid !== undefined) {
      const rec = JSON.parse(readFileSync(path, "utf8")) as Partial<ServeRecord> | null;
      if (!rec || rec.pid !== pid) return;
    }
    unlinkSync(path);
  } catch {
    /* already gone, or not ours to clear */
  }
}

/** Resolves once `child` has exited — at once when it already has. */
function exitOf(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once("exit", () => resolve()));
}

/** Whether `p` settles within `ms`. */
async function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  try {
    return await Promise.race([p.then(() => true, () => true), late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Stand-ins for a smoke check (t41): a second AgentClient in the smoke app
 * runs a stand-in agent on a record file of its own, so the app's own agent
 * and its record are never touched. Every field defaults to the real thing.
 */
export interface AgentClientOptions {
  /** The binary started as `atag serve` (default: resolveBinary). */
  binary?: () => string | null;
  /** The record the next launch's reaper reads (default: `<state dir>/serve.json`). */
  serveRecordPath?: string;
  /** How long a fresh agent gets to answer /health (default: by route, healthBudgetMs). */
  healthBudgetMs?: number;
  /** SIGTERM → SIGKILL (default STOP_GRACE_MS). */
  stopGraceMs?: number;
  /** SIGKILL → let go of an agent still there (default KILL_WAIT_MS). */
  killWaitMs?: number;
  /** Windows: the stand-in ended → the tree kill, for an agent that has not closed (default WINDOWS_GRACEFUL_MS). */
  windowsGraceMs?: number;
  /** How long a start waits for an agent a stop let go of (default LINGER_WAIT_MS). */
  lingerWaitMs?: number;
  /**
   * How a signal reaches the agent (default `child.kill`). A check stands in
   * a SIGKILL that does not take, as for an agent stuck in the kernel.
   */
  signal?: (child: ChildProcess, signal: NodeJS.Signals) => void;
}

/** How a fresh agent's wait for /health ended. */
type HealthVerdict =
  | "healthy"
  /** The budget ran out with the agent still running: the one case that is "did not become healthy". */
  | "timeout"
  /** It exited on its own while booting; childExited has said how. */
  | "exited"
  /** A stop ended it, or ended the start before anything was spawned: a restart, not a failure. */
  | "superseded";

export class AgentClient extends EventEmitter {
  private child: ChildProcess | null = null;
  private port: number | null = null;
  private token = "";
  private events: AbortController | null = null;
  private turns = new Map<string, AbortController>();
  /** turnId → the agent's `X-Atomic-Completion-Id`, once the stream opens. */
  private completions = new Map<string, string>();
  /** ATO-1026: turns stopped by their own cancel(), not by stopNow (analytics' cancel_by). */
  private readonly cancelledByUser = new Set<string>();
  /** Set by stop(), cleared as the next start begins: the turns stop() drops end no `idle`. */
  private stopping = false;

  /* ---- backlog 41: whose exit is it? ----
     A restart is stop() then start(). stop() sent SIGTERM, gave the agent 4 s,
     sent SIGKILL and returned without waiting for the exit; start() cleared
     the one `stopping` flag and spawned the next agent. The OLD agent's exit
     then landed on the client as if it were the new one's: the window read
     "The agent exited (code null, signal SIGKILL)." for a kill this client
     had made itself; the handler took the NEW child out of `child`, cleared
     its serve.json and aborted its approval stream; and the health wait,
     finding `child` empty, reported "did not become healthy within 30s" a
     second or two in. The new agent went on serving — the port and token
     still pointed at it — untracked: no stop ever reached it, and with its
     record gone no later launch reaped it either. So each child's exit now
     speaks only for that child, a stop marks the children it ends, the start
     and the stop are one at a time each, and a stop also ends a start on its
     way. */
  /** The start on its way: a second caller shares it. */
  private starting: Promise<AgentStatus> | null = null;
  /** The stop on its way: a second caller shares it, and a start waits for it. */
  private stopInFlight: Promise<boolean> | null = null;
  /** Moves at every stop: a start that began before it gives up at its next look. */
  private stopEpoch = 0;
  /**
   * Moves at every stop() call, one that joins the stop on its way too. A
   * start waiting behind a stop gives way to a stop asked for while it
   * waited: it spawns nothing, and the stop's caller starts what it wants.
   */
  private stopRequests = 0;
  /** Set by close(): the app is quitting, and no start spawns an agent again. */
  private closed = false;
  /** The children a stop has ended or is ending: their exit is that stop's doing, never a crash. */
  private readonly stopped = new WeakSet<ChildProcess>();
  /**
   * Children a stop let go of while they were still there after their
   * SIGKILL. Each leaves the set when its exit comes at last. The next start
   * waits for them (bounded, without blocking) and never reaps them as
   * orphans of a previous run; a stop does not call the agent gone while
   * one is still there.
   */
  private readonly lingering = new Set<ChildProcess>();
  /** Windows (ATO-177): each agent's stand-in for the app, the process it watches (spawnWatchSentinel). */
  private readonly sentinels = new Map<ChildProcess, ChildProcess>();
  /** ATO-763: when each child was spawned, for the uptime an unexpected exit reports. */
  private readonly spawnedAt = new WeakMap<ChildProcess, number>();
  private readonly opts: AgentClientOptions;
  private readonly recordPath: string;

  status: AgentStatus = {
    state: "stopped",
    binary: null,
    port: null,
    workingDir: process.env.HOME ?? homedir(),
    llama: null,
    error: null,
  };

  constructor(workingDir: string, opts: AgentClientOptions = {}) {
    super();
    this.status.workingDir = workingDir;
    this.opts = opts;
    this.recordPath = opts.serveRecordPath ?? serveRecordPath();
  }

  /** The pid of the agent this client runs, or null (diagnostics and the T41 smoke). */
  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  /**
   * The turns streaming from this agent right now, in every chat. A switch
   * does not restart the agent under one (backend-switch restartAfterSwitch);
   * `idle` is emitted when the last of them ends on its own.
   */
  get turnsInFlight(): number {
    return this.turns.size;
  }

  private setStatus(patch: Partial<AgentStatus>): void {
    this.status = { ...this.status, ...patch };
    this.emit("status", this.status);
  }

  private base(): string {
    if (!this.port) throw new Error("agent is not running");
    // ATO-1127: a remote agent is reached at its own address.
    if (this.remote) return this.remote.url;
    return `http://127.0.0.1:${this.port}`;
  }

  /**
   * ATO-1127: what `models list` / `models status` print on the agent's own machine (GET /api/local-models/*); null when it cannot say.
   * ATO-1213: and `models list-embeddings`; an agent older than that answers 404, so null.
   */
  async localModelsText(view: "list" | "status" | "list-embeddings"): Promise<string | null> {
    try {
      const res = await fetch(`${this.base()}/api/local-models/${view}`, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return null;
      const body = (await res.json()) as { text?: unknown };
      return typeof body.text === "string" ? body.text : null;
    } catch {
      return null;
    }
  }

  /** ATO-2493: the host the last spawned `atag serve` listens on (phone-access.ts); loopback by default. */
  listenHost = "127.0.0.1";

  /**
   * ATO-2493: one of the agent's paired-phone routes (`/api/devices/*`,
   * src/http/route-devices.ts), answered as the status and the parsed JSON
   * body (null when there is none); phone-devices.ts words the answer. A
   * request that never got one throws.
   */
  async devicesRoute(method: "GET" | "POST" | "DELETE", path: string): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${this.base()}/api/devices${path}`, {
      method,
      headers: this.headers(),
      ...(method === "POST" ? { body: "{}" } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    let parsed: unknown = null;
    try {
      const raw = await res.text();
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed };
  }

  /** The bearer token: the remote agent's, or the one this client gave its own `atag serve`. */
  private authToken(): string {
    return this.remote ? this.remote.token : this.token;
  }

  /* ---- ATO-1127: a remote agent (another computer, a VPS) ----
     With a remote set, start() spawns nothing: it checks the address answers
     /health and takes the token on an authenticated route, then reads as
     connected, and every route, chat and the approval stream go there. stop()
     only lets go of it. Model servers, downloads and the CLI's config
     commands stay this computer's: the remote agent runs its own models. */
  private remote: { url: string; token: string } | null = null;
  setRemote(remote: { url: string; token: string } | null): void {
    this.remote = remote ? { url: remote.url.trim().replace(/\/+$/, ""), token: remote.token } : null;
  }
  get isRemote(): boolean {
    return this.remote !== null;
  }

  private async connectRemote(): Promise<AgentStatus> {
    const r = this.remote!;
    const epoch = this.stopEpoch;
    this.stopping = false;
    let port: number;
    try {
      const u = new URL(r.url);
      port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
    } catch {
      this.setStatus({ state: "error", port: null, error: `Not an address: ${r.url}` });
      return this.status;
    }
    this.port = port;
    this.setStatus({ state: "starting", binary: r.url, port, error: null });
    const check = await probeRemoteAgent(r.url, r.token);
    if (this.stopEpoch !== epoch) {
      this.port = null;
      this.setStatus({ state: "stopped", port: null, llama: null, error: null });
      return this.status;
    }
    if (!check.ok) {
      this.port = null;
      this.setStatus({ state: "error", port: null, llama: null, error: check.error });
      return this.status;
    }
    this.setStatus({ state: "connected", error: null, llama: check.llama, workingDir: check.workingDir ?? this.status.workingDir });
    this.openApprovalStream(() => this.stopEpoch === epoch && this.remote === r);
    this.watchRemote(epoch, r);
    return this.status;
  }

  /* No child to exit when a remote agent goes away: /health every 15 s says so.
     Three misses read as an error (the window says the agent is not answering);
     an answer again reads as connected. */
  private watchRemote(epoch: number, r: { url: string; token: string }): void {
    let misses = 0;
    const tick = async (): Promise<void> => {
      if (this.stopEpoch !== epoch || this.remote !== r) return;
      let up = false;
      try {
        const res = await fetch(`${r.url}/health?llama=0`, { signal: AbortSignal.timeout(5_000) });
        void res.body?.cancel().catch(() => undefined);
        up = res.ok;
      } catch {
        up = false;
      }
      if (this.stopEpoch !== epoch || this.remote !== r) return;
      misses = up ? 0 : misses + 1;
      if (misses >= 3 && this.status.state === "connected") {
        this.setStatus({ state: "error", error: `The agent at ${r.url} stopped answering.` });
      } else if (up && this.status.state === "error") {
        this.setStatus({ state: "connected", error: null });
      }
      setTimeout(() => void tick(), 15_000).unref?.();
    };
    setTimeout(() => void tick(), 15_000).unref?.();
  }

  private headers(): Record<string, string> {
    return {
      authorization: `Bearer ${this.authToken()}`,
      "content-type": "application/json",
    };
  }

  /** A line of the desktop's own about the agent: the Diagnostics pane and agent.log, and the terminal the app was started from. */
  private say(line: string): void {
    // ATO-121: tagged by what it says (agent-output lineLevel), not ERR for being on stderr.
    const level = lineLevel(line);
    this.emit("log", { stream: "stderr", line, ...(level ? { level } : {}) });
    console.error(line);
  }

  /**
   * Start `atag serve`, unless it is running or starting already — a second
   * caller gets the start on its way. A start asked for while a stop runs
   * waits for that stop first, so it never joins a start the stop is ending.
   * When another stop was asked for while it waited, it gives way and spawns
   * nothing: whoever asked for that stop starts what it wants after it. And
   * once the client is closed (the quit), no start spawns anything: Cmd+Q
   * during a restart, a workspace change or an import joined the stop on its
   * way, and the start that came after that stop brought `atag serve` up
   * behind the quitting app.
   */
  async start(): Promise<AgentStatus> {
    const asked = this.stopRequests;
    while (this.stopInFlight) await this.stopInFlight;
    if (this.closed || this.stopRequests !== asked) return this.status;
    if (this.starting) return this.starting;
    if (this.child) return this.status;
    const run = (this.remote ? this.connectRemote() : this.spawnAndWait()).finally(() => {
      if (this.starting === run) this.starting = null;
    });
    this.starting = run;
    return run;
  }

  private async spawnAndWait(): Promise<AgentStatus> {
    const binary = (this.opts.binary ?? resolveBinary)();
    if (!binary) {
      this.setStatus({
        state: "missing-binary",
        binary: null,
        error: installHint(process.platform),
      });
      return this.status;
    }

    // A stop from here on ends this start: it spawns nothing, or its child is the stop's to end.
    const epoch = this.stopEpoch;
    const superseded = () => this.stopEpoch !== epoch;
    /* Ended by a stop: a restart, not a failure. It answers "stopped", never
       the status an earlier agent left (agent:restart hands this answer to
       the window, which would report that agent's error again). */
    const gaveWay = (): AgentStatus => {
      this.port = null;
      this.setStatus({ state: "stopped", port: null, llama: null, error: null });
      return this.status;
    };
    this.stopping = false;
    /* An agent the last stop let go of, still there after its SIGKILL, holds
       the port it had and the databases: wait for it to go, without blocking
       the window. One that outlasts the wait is said, and the next agent
       starts beside it. */
    if (!(await this.lingeringGone())) {
      const pids = [...this.lingering].map((c) => c.pid ?? "?").join(", ");
      this.say(`[desktop] the agent a stop let go of (pid ${pids}) has still not exited — starting the next one beside it`);
    }
    if (superseded()) return gaveWay();
    /* r6: before anything else, come back for the child the LAST run left
       behind. A live desktop app always holds its own child, so whatever
       serve.json still names at this moment outlived its parent — Force Quit,
       a crash, a SIGKILL — and would otherwise sit there for ever. A child
       this client let go of is not that, and is left alone (reapOrphanedServe). */
    const own = new Set([...this.lingering].map((c) => c.pid).filter((pid): pid is number => pid !== undefined));
    const orphan = await reapOrphanedServeAsync(this.recordPath, own);
    if (orphan) {
      // Both places a person might look: the Diagnostics pane, and the
      // terminal when the app was started from one.
      this.say(`[desktop] reaped an orphaned agent left by a previous run (pid ${orphan.pid})`);
      // Analytics: the last session did not end cleanly (app_opened.prev_session_crashed).
      this.emit("orphan-reaped");
    }
    const token = randomBytes(24).toString("hex");
    // ATO-2493: Settings › Connect phone's "Allow phones on this Wi-Fi" (phone-access.ts): 0.0.0.0 on a fixed port.
    const phones = readPhoneAccess();
    const port = await servePortFor(phones, freePort);
    // Backlog 41: a stop came while the port was found. Nothing was spawned, and there is nothing to say.
    if (superseded()) return gaveWay();
    this.token = token;
    this.port = port;
    this.listenHost = serveHostFor(phones);
    this.setStatus({ state: "starting", binary, port, error: null });
    /* A "status" listener runs inside that call, and one that stopped the
       client has already looked for a child to end and found none: nothing
       is spawned behind its back. */
    if (superseded()) return gaveWay();

    // ATO-177: on Windows the agent watches a stand-in for the app, whose end asks it to close.
    const sentinel = process.platform === "win32" ? spawnWatchSentinel() : null;
    let child: ChildProcess;
    try {
      child = startServe(
        binary,
        // ATO-2538: the key goes on stdin, in neither the command line nor the environment.
        withServeHost(serveSpawnArgs(port, serveWatchArgs(process.platform, sentinel?.pid)), serveHostFor(phones)),
        {
          cwd: this.status.workingDir,
          // r5 item 9: `atag serve` runs on the desktop's own state directory.
          // startServe drops any key from it and sends this launch's key on stdin (serve-launch.ts).
          env: agentEnv(),
          token,
        },
      );
    } catch (err) {
      // Nothing was started for the stand-in to stand in for.
      sentinel?.kill();
      throw err;
    }
    this.child = child;
    this.spawnedAt.set(child, Date.now());
    if (sentinel) this.sentinels.set(child, sentinel);

    /* Whole lines, however the pipe cut them, each with its level when it is
       one of the agent's structured log lines, or a line whose shape says it
       (serve's own `[atomic-agent] …` lifecycle lines, ATO-121; agent-output.ts).
       What is left when a stream closes is let out too: an agent that died
       mid-line. */
    const relay = (stream: "stdout" | "stderr", from: Readable | null) => {
      if (!from) return;
      const lines = new LineSplitter((line) => {
        if (!line.trim()) return;
        const level = lineLevel(line);
        this.emit("log", { stream, line, ...(level ? { level } : {}) });
      });
      from.on("data", (chunk: Buffer) => lines.push(chunk));
      from.on("close", () => lines.end());
    };
    relay("stdout", child.stdout);
    relay("stderr", child.stderr);
    /* r6: write down who we just started, so the next launch can clean up
       after this one however this one ends. */
    if (child.pid) rememberServeRecord(this.recordPath, child.pid, port);

    // Backlog 41: registered per child, and acting only for the child it was registered on.
    child.on("exit", (code, signal) => {
      // A child a stop let go of is gone at last: nothing waits for it any more, and its record goes.
      if (this.lingering.delete(child) && child.pid !== undefined) forgetServeRecord(this.recordPath, child.pid);
      // ATO-763: read before the stand-in is ended below, or it would always read as gone.
      const sentinelAlive = this.sentinelAlive(child);
      this.endSentinel(child);
      this.childExited(child, code, signal, sentinelAlive);
    });
    /* A child that could not be spawned at all (not executable, say) emits
       `error` and has no pid. Unheard, that event is an uncaught exception in
       main. A failed kill emits `error` too, on a child that has a pid: that
       one says nothing about how the agent is doing, and its exit still comes. */
    child.on("error", (err) => {
      if (child.pid === undefined) {
        this.endSentinel(child);
        this.childFailedToSpawn(child, err);
      }
    });

    const budget = this.opts.healthBudgetMs ?? this.healthBudgetMs();
    const verdict = await this.waitForHealth(child, port, budget, superseded);
    if (verdict === "healthy") this.openApprovalStream(() => this.child === child);
    /* Backlog 41: "did not become healthy" is said only when the budget really
       ran out with this agent still running. An agent that exited while it
       booted has already said how (childExited); one a stop ended is a
       restart, not a failure. */
    else if (verdict === "timeout") {
      // Analytics: a start that really ran out of time, never a stop or a superseded start.
      this.emit("start-failed", { reason: "health_timeout", exitCode: null, signal: null });
      this.setStatus({
        state: "error",
        error: `The agent did not become healthy within ${Math.round(budget / 1000)}s.`,
      });
    } else if (verdict === "superseded") return gaveWay();
    return this.status;
  }

  /**
   * One child's exit. Only the child this client still tracks speaks for
   * itself: one that a stop has already let go of, or that is no longer the
   * client's child at all, ended as it was asked to, and the record, the
   * approval stream and the status now belong to the agent after it.
   */
  private childExited(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null, sentinelAlive: boolean | null = null): void {
    if (this.child !== child) return;
    this.child = null;
    this.port = null;
    forgetServeRecord(this.recordPath, child.pid);
    this.events?.abort();
    this.events = null;
    // Ended by a stop — SIGTERM, or SIGKILL after the grace: that is a stop, whichever signal ended it.
    if (this.stopped.has(child)) {
      this.setStatus({ state: "stopped", port: null, llama: null });
      return;
    }
    // Analytics / error reporting: numbers and a signal name only, never the agent's output.
    // ATO-763: how long it ran and, on Windows, whether its stand-in for the app was still up.
    const at = this.spawnedAt.get(child);
    this.emit("unexpected-exit", {
      exitCode: code,
      signal,
      phase: this.status.state === "starting" ? "starting" : "running",
      uptimeMs: at === undefined ? null : Date.now() - at,
      sentinelAlive,
      // ATO-2416: whether a turn was streaming from it (a count, the error report's bucket).
      turnsInFlight: this.turns.size,
    });
    this.setStatus({
      state: "error",
      port: null,
      llama: null,
      error: `The agent exited (code ${code ?? "null"}, signal ${signal ?? "none"}).`,
    });
  }

  private childFailedToSpawn(child: ChildProcess, err: Error): void {
    if (this.child !== child) return;
    this.child = null;
    this.port = null;
    this.setStatus({
      state: "error",
      port: null,
      llama: null,
      error: `The agent could not be started: ${err.message}`,
    });
  }

  /**
   * The local route boots the agent AND loads a model; give it the longer
   * budget. Read from the config file rather than from any in-memory
   * state, because this runs before the first /health answer — the file is
   * the only thing that knows the route at this moment.
   */
  private healthBudgetMs(): number {
    try {
      const raw = readFileSync(join(DESKTOP_STATE_DIR, "config.json"), "utf8");
      const cfg = JSON.parse(raw) as { llm?: { activeTextProvider?: unknown } };
      const active = cfg.llm?.activeTextProvider;
      // An absent block means the runtime synthesizes local-llama, so the
      // undefined case is a local boot too.
      if (active === undefined || active === "local-llama") return HEALTH_TIMEOUT_LOCAL_MS;
    } catch {
      /* unreadable or not written yet — the cloud budget is the safe floor */
    }
    return HEALTH_TIMEOUT_MS;
  }

  /**
   * Wait for THIS child to answer /health on its own port. Backlog 41: it used
   * to read the client's `child` and `port`, which a stop and the start after
   * it change under it — an empty `child` read as a failed boot, and a wait
   * left over from a stopped start would have taken the next agent's answer
   * for its own.
   */
  private async waitForHealth(
    child: ChildProcess,
    port: number,
    budgetMs: number,
    superseded: () => boolean,
  ): Promise<HealthVerdict> {
    const ended = (): HealthVerdict | null => {
      if (superseded() || this.stopped.has(child)) return "superseded";
      return this.child === child ? null : "exited";
    };
    const began = Date.now();
    const deadline = began + budgetMs;
    while (Date.now() < deadline) {
      const gone = ended();
      if (gone) return gone;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(2000),
        });
        if (res.ok) {
          const body = (await res.json()) as {
            workingDir?: string;
            llama?: { url: string; reachable: boolean };
          };
          // A stop may have come while it answered.
          const goneMeanwhile = ended();
          if (goneMeanwhile) return goneMeanwhile;
          this.setStatus({
            state: "connected",
            error: null,
            llama: body.llama ?? null,
            workingDir: body.workingDir ?? this.status.workingDir,
          });
          return "healthy";
        }
        void res.body?.cancel().catch(() => undefined);
      } catch {
        /* not up yet */
      }
      await sleep(Date.now() - began < HEALTH_FAST_FOR_MS ? HEALTH_POLL_FAST_MS : HEALTH_POLL_MS);
    }
    return ended() ?? "timeout";
  }

  /**
   * B01 review: a window that loads (a new one after the last was closed, a
   * reload, a renderer that crashed) has no card for a request raised before
   * it. The agent replays what is still pending only when the stream
   * connects, and since the agent keeps the stream alive (`: keepalive`) it
   * no longer drops and reconnects every 300 s, so the new window would wait
   * for a card that never comes while the turn waits for an answer. Opening
   * the stream again asks for that replay. False when no agent is up with a
   * stream open (it opens one itself once healthy).
   */
  reopenApprovalStream(): boolean {
    if (!this.events || this.events.signal.aborted || this.stopping) return false;
    if (this.remote) {
      const epoch = this.stopEpoch, r = this.remote;
      this.openApprovalStream(() => this.stopEpoch === epoch && this.remote === r);
      return true;
    }
    const child = this.child;
    if (!child) return false;
    this.openApprovalStream(() => this.child === child);
    return true;
  }

  /** SSE stream of approval requests, reconnected while this child lives. */
  private openApprovalStream(alive: () => boolean): void {
    this.events?.abort();
    const controller = new AbortController();
    this.events = controller;

    void (async () => {
      while (!controller.signal.aborted && alive()) {
        try {
          // ATO-1492: `?elicitation=1` says this window draws MCP servers'
          // questions; an agent from before it ignores the parameter and
          // never sends those frames.
          const res = await fetch(`${this.base()}/api/events?elicitation=1`, {
            headers: { authorization: `Bearer ${this.authToken()}` },
            signal: controller.signal,
          });
          if (!res.body) throw new Error("no body");
          for await (const frame of sseFrames(res.body, controller.signal)) {
            if (frame.data === "[DONE]") continue;
            try {
              this.emit(eventsFrameChannel(frame.event), JSON.parse(frame.data));
            } catch {
              /* ignore malformed frame */
            }
          }
        } catch {
          if (controller.signal.aborted) return;
          await sleep(1000);
        }
      }
    })();
  }

  private async json<T>(path: string): Promise<T> {
    const res = await fetch(`${this.base()}${path}`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  private workspaceQuery(sessionId?: string | null): string {
    return `?workspace=true${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ""}`;
  }
  capabilities = (sessionId?: string | null) => this.json<unknown>(`/api/capabilities${this.workspaceQuery(sessionId)}`);
  config = () => this.json<unknown>("/api/config");
  /** ATO-32: Cheap / Balanced / Best picks per provider (agent presets/model-tiers.ts). 404 on an older core. */
  modelTiers = () => this.json<unknown>("/api/model-tiers");
  /** ATO-2442: tokens and cost per day, tools, projects, saved by local (usage-ipc.ts). 404 on an older core. */
  usageReport = (query: string) => this.json<unknown>(`/api/usage${query}`);
  skills = (sessionId?: string | null) => this.json<unknown>(`/api/skills${this.workspaceQuery(sessionId)}`);
  // Item 7 (settings surface): the TUI lists with DEFAULT_LIST_LIMIT = 200
  // (tasks-orchestrator.ts:25); route-tasks.ts defaults to 50 and caps at 500.
  // Review fix (item 6): the sidebar's Tasks list is EVERY task, not the rail's
  // running/pending/recurring projection, so it has to ask for the route's
  // whole ceiling — at 200 the oldest executed tasks the user's dot rules are
  // about were dropped by the server before "Load more" could ever reach them.
  tasks = () => this.tasksList(500);
  tasksList = (limit: number) => this.json<unknown>(`/api/tasks?limit=${encodeURIComponent(String(limit))}`);
  // Review fix (item 6): without a limit route-sessions.ts serves 25 rows, so
  // the Chats list was truncated by the server one "Load more" in and an older
  // chat could not be reached — or pinned — at all. 200 is the route's cap and
  // the TUI's own scan window (chat-orchestrator.ts RAIL_SCAN_LIMIT).
  // ATO-731: chats keep their own folders; an agent from before `scope` lists this folder's, as before.
  sessions = () => this.json<unknown>("/api/sessions?limit=1000&scope=all");
  /** ATO-2513: the newest `limit` rows of every folder; the pet reads them for turns the desktop did not start (main/pet-outside-poll.ts). */
  recentSessions = (limit: number) => this.json<unknown>(`/api/sessions?limit=${encodeURIComponent(String(limit))}&scope=all`);
  /** GET /api/sessions/search (ATO-1149): words in past chats, every folder. */
  searchSessions = (q: string) => this.json<unknown>(`/api/sessions/search?q=${encodeURIComponent(q)}&limit=25&scope=all`);
  models = () => this.json<unknown>("/v1/models");
  session = (id: string) => this.json<unknown>(`/api/sessions/${encodeURIComponent(id)}`);
  /** `DELETE /api/sessions/{id}` — purge one session row (idempotent on 0.5.4). Harness-only today: the smoke removes the task fixtures' empty sessions. */
  deleteSession = (id: string) => this.request<unknown>("DELETE", `/api/sessions/${encodeURIComponent(id)}`);
  /** ATO-455: `PATCH /api/sessions/{id}` `{title}` — the operator's name for a chat; the agent's namer never replaces it. 404 "no route" on an agent from before it. */
  /** ATO-1054: `GET /api/sessions/{id}/export?format=` — the chat as a document (main/chat-export.ts). 404 on an agent from before it. */
  exportSession = (id: string, format: "markdown" | "html" | "docx") =>
    this.json<ChatExportWire>(`/api/sessions/${encodeURIComponent(id)}/export?format=${format}`);
  renameSession = (id: string, title: string) =>
    this.request<{ id: string; title: string | null }>("PATCH", `/api/sessions/${encodeURIComponent(id)}`, { title });

  // Item 7 (settings surface): the task routes the Tasks tab acts on and
  // /health for the diagnostics line. `request` is the writing sibling
  // of `json`; a non-2xx answer carries the agent's own error text.
  private async request<T>(method: string, path: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
    const res = await fetch(`${this.base()}${path}`, {
      method,
      headers: this.headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = "";
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } };
        detail = parsed.error?.message ?? "";
      } catch {
        /* not JSON */
      }
      throw new Error(detail || `${path} → HTTP ${res.status}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }
  /* Item 7C — mid-turn steering. `POST /api/sessions/{id}/steer` folds a
     message into the turn already running; the loop drains the inbox at
     step boundaries. 200 `{steered,sessionId}`, 409 "no turn accepting
     steers", 429 inbox full. Its answer is the ONLY fact the caller
     consults — verified live against the installed 0.5.5.

     `request` already unwraps `error.message` from a non-2xx body, so the
     agent's own 409/429 sentences reach the caller intact; the renderer
     translates them rather than printing them, because "send the message
     with POST /v1/chat/completions instead" is advice for an API client,
     not for someone typing in a chat window. */
  steer = (sessionId: string, text: string) =>
    this.request<{ steered: boolean; sessionId: string }>(
      "POST",
      `/api/sessions/${encodeURIComponent(sessionId)}/steer`,
      { text },
    );
  /** What a turn accepted but never delivered — the loss-recovery half. */
  undeliveredSteers = (sessionId: string) =>
    this.json<{
      sessionId: string;
      undelivered: Array<{ seq: number; text: string; parkedAt: number }>;
      discarded: number;
    }>(`/api/sessions/${encodeURIComponent(sessionId)}/steer`);
  /** Mandatory partner of the GET: without it the parked store accumulates. */
  ackSteers = (sessionId: string, through: number, discarded: number) =>
    this.request<{ acked: number; remaining: number; discardsAcked: number; discarded: number }>(
      "DELETE",
      `/api/sessions/${encodeURIComponent(sessionId)}/steer?through=${encodeURIComponent(
        String(through),
      )}&discarded=${encodeURIComponent(String(discarded))}`,
    );

  /* ATO-568 — the person's controls over one running Fusion worker, addressed
     by the chat the fan-out runs in and the worker's task id. An agent from
     before these routes answers 404 "no route" to all three; the renderer
     reads that as "not supported" and keeps the rows read-only. */
  fusionWorkers = (sessionId: string) =>
    this.json<{ sessionId: string; running: string[]; actions?: string[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/fusion/workers`,
    );
  /** 200 `{stopped:true}`; 404 when the worker is not running. */
  stopFusionWorker = (sessionId: string, taskId: string) =>
    this.request<{ stopped: boolean; sessionId: string; taskId: string }>(
      "POST",
      `/api/sessions/${encodeURIComponent(sessionId)}/fusion/workers/${encodeURIComponent(taskId)}/stop`,
      {},
    );
  /** 200 `{steered:true}`; 404 not running; 409 not taking notes right now (nothing queued). */
  steerFusionWorker = (sessionId: string, taskId: string, text: string) =>
    this.request<{ steered: boolean; sessionId: string; taskId: string }>(
      "POST",
      `/api/sessions/${encodeURIComponent(sessionId)}/fusion/workers/${encodeURIComponent(taskId)}/steer`,
      { text },
    );

  /* ATO-2485: the agent's kept shell jobs in the terminal panel
     (agent-jobs-ipc.ts). An agent from before these routes answers 404
     "No route"; the panel then never shows. The person's text in
     `shellJobInput` goes to the job only and is never logged here. */
  shellJobs = (sessionId: string) =>
    this.request<unknown>("GET", `/api/sessions/${encodeURIComponent(sessionId)}/shell-jobs`);
  shellJobOutput = (sessionId: string, jobId: number, since: number) =>
    this.request<unknown>(
      "GET",
      `/api/sessions/${encodeURIComponent(sessionId)}/shell-jobs/${jobId}/output?since=${since}`,
    );
  /** `secret`: Hide typing is on; the agent masks the value for the model and answers `masked`. */
  shellJobInput = (sessionId: string, jobId: number, text: string, eof: boolean, secret = false) =>
    this.request<unknown>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/shell-jobs/${jobId}/input`, {
      text,
      eof,
      ...(secret ? { secret: true } : {}),
    });
  /** `{resized:false}` when the job's terminal has a fixed size. */
  resizeShellJob = (sessionId: string, jobId: number, cols: number, rows: number) =>
    this.request<unknown>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/shell-jobs/${jobId}/resize`, { cols, rows });
  stopShellJob = (sessionId: string, jobId: number) =>
    this.request<unknown>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/shell-jobs/${jobId}/stop`, {});
  /* ATO-2486: a job's password the agent asked for (`shell_secret_input`), as
     answerQuestion does: 400 keeps the request open, the body comes back
     as is. The value is never logged here. */
  answerShellSecret = async (approvalId: string, answer: { value: string } | { skip: true }): Promise<unknown> => {
    const res = await fetch(`${this.base()}/api/shell/secret`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ approvalId, ...answer }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.json();
  };

  /* ATO-1040: the chat's goal, read and set / paused / resumed / cleared
     (session-goal-ipc.ts). An agent from before the routes answers 404. */
  sessionGoal = (sessionId: string) =>
    this.json<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/goal`);
  sessionGoalAction = (sessionId: string, body: Record<string, unknown>) =>
    this.request<unknown>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/goal`, body);

  task = (id: string) => this.json<unknown>(`/api/tasks/${encodeURIComponent(id)}`);
  /** ATO-1113: `POST /api/tasks`, the overnight run (overnight-ipc.ts); `workingDir` opens its session in that folder. */
  createTask = (body: Record<string, unknown>) => this.request<unknown>("POST", "/api/tasks", body);
  cancelTask = (id: string) => this.request<unknown>("DELETE", `/api/tasks/${encodeURIComponent(id)}`);
  /** Runs one attempt synchronously — an agent turn — so it waits longer than a read. */
  runTask = (id: string) =>
    this.request<unknown>("POST", `/api/tasks/${encodeURIComponent(id)}/run`, undefined, 180_000);
  /* ATO-590 — schedule controls. An agent from before these routes answers
     404 "no route"; task-controls-ipc.ts reports that as unsupported. */
  pauseTask = (id: string) => this.request<unknown>("POST", `/api/tasks/${encodeURIComponent(id)}/pause`, {});
  resumeTask = (id: string) => this.request<unknown>("POST", `/api/tasks/${encodeURIComponent(id)}/resume`, {});
  /** `{runs:[{id, attempt, sessionId, startedAt, endedAt, outcome, error, errorCategory}], available}`, newest first. */
  taskRuns = (id: string, limit = 50) =>
    this.request<unknown>("GET", `/api/tasks/${encodeURIComponent(id)}/runs?limit=${encodeURIComponent(String(limit))}`);
  /* ATO-2257: the task board (workboard-ipc.ts): `{lanes, cards, counts, available}`, and a card's
     lane / note / assignee. An agent from before these routes answers 404 "no route". */
  taskBoard = (limit = 200) =>
    this.request<unknown>("GET", `/api/task-board?limit=${encodeURIComponent(String(limit))}`);
  moveTaskCard = (id: string, body: Record<string, unknown>) =>
    this.request<unknown>("POST", `/api/tasks/${encodeURIComponent(id)}/board`, body);
  /* ATO-2498: a card's comment thread and the profiles it can be assigned to. */
  boardComments = (id: string) =>
    this.request<unknown>("GET", `/api/tasks/${encodeURIComponent(id)}/board/comments?limit=100`);
  addBoardComment = (id: string, text: string) =>
    this.request<unknown>("POST", `/api/tasks/${encodeURIComponent(id)}/board/comments`, { text });
  boardProfiles = (taskId?: string) =>
    this.request<unknown>("GET", `/api/task-board/profiles${taskId ? `?taskId=${encodeURIComponent(taskId)}` : ""}`);
  /* ATO-458 — suggested tasks (ideas-ipc.ts): rebuilt from failed tasks and
     stopped goals, then accepted (filed as a task) or dismissed for good.
     404 "no route" on an agent from before them, 404 when tasks are off. */
  refreshIdeas = () => this.request<unknown>("POST", "/api/ideas/refresh", {});
  acceptIdea = (id: string) => this.request<unknown>("POST", `/api/ideas/${encodeURIComponent(id)}/accept`, {});
  dismissIdea = (id: string) => this.request<unknown>("POST", `/api/ideas/${encodeURIComponent(id)}/dismiss`, {});
  /* ATO-4566 — three first tasks for the empty chat, from the names at the
     top of the folder (starter-suggestions-ipc.ts). 404 "no route" on an older agent. */
  starterSuggestions = (dir: string) =>
    this.request<unknown>("GET", `/api/starter-suggestions?dir=${encodeURIComponent(dir)}`);
  health = () => this.json<unknown>("/health");
  /** ATO-134: /health without its llama probe (agent `?llama=0`; an older one ignores it and probes) — for busyTurns before a switch. */
  turnsHealth = () => this.json<unknown>("/health?llama=0");
  /**
   * `PATCH /api/config` — on 0.6.6+ a deep merge into the user file that
   * the running agent re-reads at once (no restart). Older agents answer
   * the same route with a shallow merge that drops every block it does not
   * know, so callers go through `agent-live.ts`, which checks first.
   */
  patchConfig = (patch: Record<string, unknown>) =>
    this.request<{ path: string; config: unknown }>("PATCH", "/api/config", patch);
  /** `POST /api/mcp/servers/{name}/{restart|enable|disable}` (0.6.6+): acts live, answers the server's status. */
  mcpServer = (name: string, op: "restart" | "enable" | "disable") =>
    this.request<{ server: unknown }>(
      "POST",
      `/api/mcp/servers/${encodeURIComponent(name)}/${op}`,
      undefined,
      60_000,
    );
  /*
   * Browser sign-in (OAuth) for a remote MCP server. `start` answers
   * `{ state: "pending", authUrl }` for the browser, or `{ state:
   * "signed_in" }` when a saved token was enough; it runs discovery and
   * client registration, so it gets a longer timeout. An agent from before
   * the routes answers 404.
   */
  mcpAuthStart = (name: string) =>
    this.request<{ state: "pending" | "signed_in"; authUrl?: string }>(
      "POST",
      `/api/mcp/servers/${encodeURIComponent(name)}/auth/start`,
      undefined,
      60_000,
    );
  mcpAuthStatus = (name: string) =>
    this.request<{ state: "signed_out" | "pending" | "signed_in"; error?: string }>(
      "GET",
      `/api/mcp/servers/${encodeURIComponent(name)}/auth`,
    );
  mcpAuthSignOut = (name: string) =>
    this.request<{ state: "signed_out" }>(
      "POST",
      `/api/mcp/servers/${encodeURIComponent(name)}/auth/signout`,
      undefined,
      60_000,
    );
  // Item 7 part B (Skills tab): GET /api/skills/{name} (manifest + SKILL.md
  // body; 404 for a disabled skill — the registry's filtered view) and
  // POST /api/skills/uninstall, which also runs runtime.refreshSkills().
  skill = (name: string, sessionId?: string | null) => this.json<unknown>(`/api/skills/${encodeURIComponent(name)}${this.workspaceQuery(sessionId)}`);
  uninstallSkill = (name: string, source: "global" | "project" = "global") =>
    this.request<unknown>("POST", "/api/skills/uninstall", { name, source });

  /**
   * ATO-1021: `POST /api/llm/active` — move the running agent onto a
   * provider (and chat model) live, no restart. `supported: false` on an
   * agent from before the route (404); `busy` when a turn holds the shared
   * provider (409). Never throws: the caller restarts instead.
   */
  async setActiveLlm(providerId: string, model: string | null): Promise<{
    ok: boolean; supported: boolean; busy?: boolean; ms?: number; error?: string;
  }> {
    try {
      const res = await fetch(`${this.base()}/api/llm/active`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(model === null ? { providerId } : { providerId, model }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404) {
        const text = await res.text();
        // A 404 that names the provider is the route's own answer; anything else is "no such route".
        return { ok: false, supported: text.includes("is not configured"), error: "HTTP 404" };
      }
      if (res.status === 409) return { ok: false, supported: true, busy: true, error: "HTTP 409" };
      if (!res.ok) return { ok: false, supported: true, error: `HTTP ${res.status}` };
      const body = (await res.json()) as { ms?: number };
      return { ok: true, supported: true, ...(typeof body.ms === "number" ? { ms: body.ms } : {}) };
    } catch (err) {
      return { ok: false, supported: true, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * ATO-1022: the config file and its hash, read by the running agent
   * (`GET /api/config`) instead of an `atag config get` process. Null when
   * this agent cannot say (no hash in its answer, not reachable): the caller
   * reads through the CLI then.
   */
  async configWithSha(): Promise<{ sha256: string; config: unknown } | null> {
    try {
      const res = await fetch(`${this.base()}/api/config`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { sha256?: unknown; config?: unknown };
      if (typeof body.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(body.sha256)) return null;
      if (!body.config || typeof body.config !== "object") return null;
      return { sha256: body.sha256.toLowerCase(), config: body.config };
    } catch {
      return null;
    }
  }

  /**
   * ATO-1022: the whole-file write (`PUT /api/config`), the agent's
   * `config set - [--expect-sha256]` without the process. `json` is the
   * config already serialised. Null when the route is not there or the
   * agent did not answer, so the caller writes through the CLI.
   */
  async putConfig(json: string, expectSha256: string | null): Promise<
    { ok: true } | { ok: false; conflicted: boolean; error: string } | null
  > {
    try {
      const res = await fetch(`${this.base()}/api/config`, {
        method: "PUT",
        headers: this.headers(),
        body: `{"config":${json}${expectSha256 ? `,"expectSha256":${JSON.stringify(expectSha256)}` : ""}}`,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return { ok: true };
      const text = await res.text();
      let parsed: { error?: { message?: string; code?: string } } = {};
      try {
        parsed = JSON.parse(text) as typeof parsed;
      } catch {
        /* not JSON */
      }
      // An agent from before the route answers "No route for PUT /api/config".
      if (res.status === 404) return null;
      if (res.status === 409 && parsed.error?.code === "config_changed") {
        return { ok: false, conflicted: true, error: "config changed since it was read" };
      }
      return { ok: false, conflicted: false, error: `config set failed: ${parsed.error?.message ?? `HTTP ${res.status}`}` };
    } catch {
      return null;
    }
  }

  /**
   * ATO-1639: `PUT /api/secrets/{name}` — the running agent saves one key
   * wherever it keeps keys (`.env`, or the OS keychain when that is on) and
   * starts using it at once. The value goes only in the request body. Null
   * when the route is not there (an older agent) or the agent did not
   * answer, so the caller uses `atag config secrets set` instead.
   */
  async putSecret(name: string, value: string | null): Promise<
    { ok: true; store: "env" | "keychain" } | { ok: false; error: string } | null
  > {
    try {
      const res = await fetch(`${this.base()}/api/secrets/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: this.headers(),
        body: JSON.stringify({ value }),
        signal: AbortSignal.timeout(120_000), // a macOS keychain dialog may be waiting for the person
      });
      if (res.status === 404) return null;
      const body = (await res.json().catch(() => ({}))) as { store?: unknown; error?: { message?: string } };
      if (res.ok) return { ok: true, store: body.store === "keychain" ? "keychain" : "env" };
      return { ok: false, error: `the agent could not save the key: ${body.error?.message ?? `HTTP ${res.status}`}` };
    } catch {
      return null;
    }
  }

  /**
   * ATO-1024: `POST /api/memory/embeddings/reconnect` — have the running agent
   * attach the embedding server it did not find at boot. Null when the agent
   * has no such route or did not answer; never throws.
   */
  async reconnectEmbeddings(): Promise<{ health: string; modelId: string | null; changed?: boolean } | null> {
    try {
      const res = await fetch(`${this.base()}/api/memory/embeddings/reconnect`, {
        method: "POST",
        headers: this.headers(),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return null;
      return (await res.json()) as { health: string; modelId: string | null; changed?: boolean };
    } catch {
      return null;
    }
  }

  /** ATO-582: the Memory tab's edit or delete, through the agent's own memory routes (memory-write.ts). Never throws. */
  memoryWrite(op: unknown): Promise<MemoryWriteResult> {
    return runMemoryWrite(op, () => ({ base: this.base(), headers: this.headers() }));
  }

  /** ATO-1624: where the "My files" routes go (main/my-files.ts calls them). Throws when no agent is running. */
  filesTarget(): { base: string; headers: Record<string, string> } {
    return { base: this.base(), headers: this.headers() };
  }

  /**
   * The composer's coding mode, applied live on the runtime by
   * /api/coding-mode exactly as the TUI does — no config write, no
   * restart. Older agents have no such route; a 404 is reported as
   * unsupported so the chip can say why it is off. With a `sessionId` the
   * mode is that chat's own (ATO-4205); without one, the standing mode.
   */
  async codingMode(mode?: string, sessionId?: string): Promise<{
    ok: boolean; supported: boolean; mode?: string; approvalLevel?: number;
    planMode?: boolean; baseLevel?: number; error?: string;
    // The route returns its own copy of the mode's label/detail/tone/summary.
    // The renderer prefers it over its local table so the two cannot drift,
    // so it is declared rather than left to ride along on the body spread —
    // an undeclared field is a field tsc cannot protect.
    look?: { label: string; detail: string; tone: string; summary: string };
  }> {
    try {
      const query = mode === undefined && sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
      const res = await fetch(`${this.base()}/api/coding-mode${query}`, {
        method: mode === undefined ? "GET" : "POST",
        headers: this.headers(),
        ...(mode === undefined ? {} : { body: JSON.stringify(sessionId ? { mode, sessionId } : { mode }) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404) return { ok: false, supported: false, error: "this agent has no coding-mode route" };
      if (!res.ok) return { ok: false, supported: true, error: `HTTP ${res.status}` };
      const body = (await res.json()) as {
        mode: string; approvalLevel: number; planMode: boolean; baseLevel: number;
        look?: { label: string; detail: string; tone: string; summary: string };
      };
      return { ok: true, supported: true, ...body };
    } catch (err) {
      return { ok: false, supported: true, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-859: `/api/telegram/pairing` (main/telegram-pairing.ts). A start
   * answers with the one-time code for the Telegram tab; it is returned to
   * the caller only, never logged. An agent without the route reads as
   * `unsupported`.
   */
  async telegramPairing(op: TelegramPairingOp, replaceOwner = false): Promise<TelegramPairingResult> {
    const { method, body } = pairingRequest(op, replaceOwner);
    try {
      const res = await fetch(`${this.base()}${TELEGRAM_PAIRING_PATH}`, {
        method,
        headers: this.headers(),
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(10_000),
      });
      return readPairingReply(res.status, await res.text());
    } catch (err) {
      return { ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-758: `/api/telegram/channel` — the channel's state, and another poller
   * of the same bot when that is what holds it off, and (ATO-2520) the bot's
   * id and @username from the agent's getMe; an older agent sends no `bot`.
   * Null on an agent without the route, or one that is not up; never throws.
   */
  async telegramChannel(): Promise<{
    available: boolean; state: string | null; lastError: string | null;
    bot?: { id: number; username: string | null } | null;
    otherPoller: { where: "this_computer"; pid: number | null } | { where: "elsewhere" } | null;
  } | null> {
    try {
      const res = await fetch(`${this.base()}/api/telegram/channel`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return null;
      return (await res.json()) as NonNullable<Awaited<ReturnType<AgentClient["telegramChannel"]>>>;
    } catch {
      return null;
    }
  }

  /**
   * ATO-516: `/api/discord/channel` — the Discord bot's live state (up, down,
   * starting...), the bot's name once Discord said it, and another
   * atomic-agent on this computer holding the bot. Null on an agent without
   * the route, or one that is not up; never throws. Never carries the token.
   */
  async discordChannel(): Promise<{
    available: boolean; state: string | null; lastError: string | null; hasToken: boolean;
    bot: { id: string; username: string | null } | null;
    otherPoller: { where: "this_computer"; pid: number | null } | null;
  } | null> {
    try {
      const res = await fetch(`${this.base()}/api/discord/channel`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return null;
      return (await res.json()) as NonNullable<Awaited<ReturnType<AgentClient["discordChannel"]>>>;
    } catch {
      return null;
    }
  }

  /**
   * ATO-1094: the next-step suggestion the agent stored after this chat's last
   * turn (ATO-1093), `GET /api/sessions/{id}/next-step` answering
   * `{ sessionId, suggestion: string | null }`. `supported: false` on an agent
   * without the route (its "No route for GET" 404), so the window stops asking;
   * `text: null` when there is none yet, the chat is unknown, or the agent is
   * not up. Never throws.
   */
  async nextStep(id: string): Promise<{ supported: true; text: string | null } | { supported: false }> {
    try {
      const res = await fetch(`${this.base()}/api/sessions/${encodeURIComponent(id)}/next-step`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5_000),
      });
      const body = (await res.json().catch(() => null)) as
        | { suggestion?: unknown; error?: { message?: unknown } }
        | null;
      if (!res.ok) {
        const msg = body && body.error && typeof body.error.message === "string" ? body.error.message : "";
        return res.status === 404 && /^No route for /.test(msg) ? { supported: false } : { supported: true, text: null };
      }
      const text = body && typeof body.suggestion === "string" ? body.suggestion.trim() : "";
      return { supported: true, text: text || null };
    } catch {
      return { supported: true, text: null };
    }
  }

  /**
   * ATO-1150: archive or unarchive a chat in the agent's own session
   * metadata (`POST /api/sessions/{id}/archived`), so the terminal sees it
   * too. `supported: false` on an agent from before the route ("No route
   * for"): the window then keeps the flag in prefs.json, as it did before.
   * `notFound` for a chat the agent does not hold. Never throws.
   */
  async setSessionArchived(id: string, archived: boolean): Promise<
    | { supported: false }
    | { supported: true; ok: true; archived: boolean }
    | { supported: true; ok: false; notFound: boolean; error: string }
  > {
    try {
      const res = await fetch(`${this.base()}/api/sessions/${encodeURIComponent(id)}/archived`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ archived }),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (res.ok) {
        let stored = archived;
        try { stored = (JSON.parse(text) as { archived?: unknown }).archived === true; } catch { /* the asked value */ }
        return { supported: true, ok: true, archived: stored };
      }
      let message = `HTTP ${res.status}`;
      try { message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message; } catch { /* not JSON */ }
      return { supported: true, ok: false, notFound: res.status === 404, error: message };
    } catch (err) {
      // Not reached (agent down, timeout): not a missing route, just not done now.
      return { supported: true, ok: false, notFound: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * ATO-592: how many tasks the agent is running now (`GET /api/tasks?status=running`),
   * for Keep Computer Awake. Null when the agent did not answer.
   */
  async runningTaskCount(): Promise<number | null> {
    try {
      const res = await fetch(`${this.base()}/api/tasks?status=running`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { tasks?: unknown };
      return Array.isArray(body.tasks) ? body.tasks.length : null;
    } catch {
      return null;
    }
  }

  /**
   * ATO-592: the computer just woke up; ask the agent to run tasks that fell
   * due during sleep now (`POST /api/tasks/wake`). An agent without the route
   * answers 404 and simply runs them at its next tick.
   */
  async wakeTasks(): Promise<void> {
    try {
      await fetch(`${this.base()}/api/tasks/wake`, {
        method: "POST",
        headers: this.headers(),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      /* not running yet, or gone: its own scheduler catches up */
    }
  }

  /**
   * ATO-731: move one chat to another folder (`POST /api/sessions/{id}/working-dir`),
   * no restart. `supported: false` on an agent without the route; `busy` while
   * that chat runs a turn. With no stored chat yet (`id` null or unknown) only
   * the route's presence is checked: the next chat opens there through `working_dir`.
   */
  async setSessionWorkingDir(id: string | null, workingDir: string): Promise<{ supported: true; busy?: boolean; error?: string } | { supported: false }> {
    try {
      const res = await fetch(`${this.base()}/api/sessions/${encodeURIComponent(id ?? "-")}/working-dir`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ workingDir }),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.ok) return { supported: true };
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (res.status === 409) return { supported: true, busy: true };
      // A chat not stored yet: the folder applies to the chat it starts.
      if (res.status === 404 && /not found/.test(text)) return { supported: true };
      // A folder the agent cannot use (a remote agent has no such path), a refused key, an error: nothing moved.
      let message = `HTTP ${res.status}`;
      try { message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message; } catch { /* not JSON */ }
      return { supported: true, error: message };
    } catch {
      return { supported: false };
    }
  }

  /**
   * ATO-875: `POST /api/complete` — one plain request to the agent's current
   * model, no tools, no chat kept. The agent routes it the way a chat step
   * goes (local / Core, cloud key, subscription, Fusion's base model).
   * `supported: false` on an agent from before the route (404 "No route for",
   * or 501 from a runtime without it) or when it cannot be reached, so the
   * caller falls back. A timeout is an answer (504). Never throws.
   */
  async plainComplete(
    body: { prompt: string; system?: string; max_tokens?: number },
    timeoutMs = 70_000,
  ): Promise<{ supported: false } | { supported: true; ok: true; text: string } | { supported: true; ok: false; status: number; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/complete`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if ((res.status === 404 && /No route for/.test(text)) || res.status === 501) return { supported: false };
      // A named type, not `typeof parsed`: after `= null` that reads as `null` and narrows to never.
      type CompleteReply = { text?: unknown; error?: { message?: unknown } };
      let parsed: CompleteReply | null = null;
      try { parsed = JSON.parse(text) as CompleteReply; } catch { /* not JSON */ }
      if (res.ok && typeof parsed?.text === "string") return { supported: true, ok: true, text: parsed.text };
      const message = typeof parsed?.error?.message === "string" ? parsed.error.message : `HTTP ${res.status}`;
      return { supported: true, ok: false, status: res.status, error: message };
    } catch (err) {
      // A slow model is an answer, not an old agent: asking it again directly would wait twice.
      if (err && typeof err === "object" && (err as { name?: unknown }).name === "TimeoutError") {
        return { supported: true, ok: false, status: 504, error: "timed out" };
      }
      return { supported: false };
    }
  }

  /**
   * ATO-2472: `POST /api/mentions/expand`, the message's `@` mentions read
   * by the agent in `workingDir` (the terminal's own expansion). `null` on
   * an agent from before the route, a refusal or no answer in 20 s, so the
   * caller falls back to the plain file mentions. Never throws.
   */
  async expandMentions(text: string, workingDir: string, timeoutMs = 20_000): Promise<string | null> {
    try {
      const res = await fetch(`${this.base()}/api/mentions/expand`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ text, workingDir }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return null;
      const parsed = (await res.json()) as { text?: unknown };
      return typeof parsed.text === "string" ? parsed.text : null;
    } catch {
      return null;
    }
  }

  /**
   * ATO-1152: `POST /api/btw` — a side question beside the chat (`/btw`),
   * answered with the chat as read-only context, no tools, nothing saved.
   * The agent's own deadline is 90 s; ten more cover the queue. `supported:
   * false` on an agent from before the route (404 "No route for", or 501).
   * Never throws.
   */
  async askSideQuestion(
    question: string,
    sessionId?: string,
    timeoutMs = 100_000,
  ): Promise<{ ok: true; supported: true; text: string } | { ok: false; supported: boolean; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/btw`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ question, ...(sessionId ? { session_id: sessionId } : {}) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if ((res.status === 404 && /No route for/.test(text)) || res.status === 501) {
        return { ok: false, supported: false, error: "This agent cannot answer side questions" };
      }
      type BtwReply = { text?: unknown; error?: { message?: unknown } };
      let parsed: BtwReply | null = null;
      try { parsed = JSON.parse(text) as BtwReply; } catch { /* not JSON */ }
      if (res.ok && typeof parsed?.text === "string") return { ok: true, supported: true, text: parsed.text };
      const message = typeof parsed?.error?.message === "string" ? parsed.error.message : `HTTP ${res.status}`;
      return { ok: false, supported: true, error: message };
    } catch (err) {
      if (err && typeof err === "object" && (err as { name?: unknown }).name === "TimeoutError") {
        return { ok: false, supported: true, error: "timed out" };
      }
      return { ok: false, supported: true, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-1250: `GET /api/project-trust` — the agent's one-time question about
   * a folder's own skills and instruction files (ATO-298). An agent from
   * before the route answers "No route for", reported as unsupported so the
   * window shows nothing and changes nothing. Never throws.
   */
  async projectTrust(sessionId?: string | null): Promise<{ supported: false } | { supported: true; ok: true; status: ProjectTrustStatus } | { supported: true; ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/project-trust${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (!res.ok) return { supported: true, ok: false, error: errorMessage(text, res.status) };
      return { supported: true, ok: true, status: JSON.parse(text) as ProjectTrustStatus };
    } catch (err) {
      return { supported: true, ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-2441: `GET /api/commands`, your own slash commands and plugin
   * commands for the chat's folder (renderer/own-commands.js). An agent
   * from before the route is reported as unsupported. Never throws.
   */
  async commandList(sessionId?: string | null): Promise<{ supported: false } | { supported: true; ok: true; data: CommandListing } | { supported: true; ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/commands${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (!res.ok) return { supported: true, ok: false, error: errorMessage(text, res.status) };
      return { supported: true, ok: true, data: JSON.parse(text) as CommandListing };
    } catch (err) {
      return { supported: true, ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-2441: `POST /api/commands/render`, the message `/name args` sends.
   * Shell lines run in the agent and ask through the normal approval
   * stream, so this waits as long as they do (at most 10 lines of 60 s).
   * A line that was not allowed answers `code: "command_refused"`.
   */
  async commandRender(body: { name: string; args?: string; sessionId?: string }): Promise<{ ok: true; data: CommandRendered } | { ok: false; code?: string; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/commands/render`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(11 * 60_000),
      });
      const text = await res.text();
      if (!res.ok) {
        let code: string | undefined;
        try { code = (JSON.parse(text) as { error?: { code?: string } }).error?.code; } catch { /* not JSON */ }
        return { ok: false, ...(typeof code === "string" ? { code } : {}), error: errorMessage(text, res.status) };
      }
      return { ok: true, data: JSON.parse(text) as CommandRendered };
    } catch (err) {
      return { ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-1461: `GET /api/fallback/local-question` — the agent's one-time
   * "Local model is set as your last-resort fallback. Keep it?" question.
   * An agent from before the route is reported as unsupported, so the
   * window shows nothing. Never throws.
   */
  async appendLocalQuestion(): Promise<{ supported: false } | { supported: true; ok: true; status: AppendLocalQuestionStatus } | { supported: true; ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/fallback/local-question`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (!res.ok) return { supported: true, ok: false, error: errorMessage(text, res.status) };
      return { supported: true, ok: true, status: JSON.parse(text) as AppendLocalQuestionStatus };
    } catch (err) {
      return { supported: true, ok: false, error: requestErrorText(err) };
    }
  }

  /** ATO-1461: `POST /api/fallback/local-question` — Keep or Turn off, remembered by the agent. */
  async answerAppendLocalQuestion(answer: "keep" | "off"): Promise<{ supported: false } | { ok: true; status: AppendLocalQuestionStatus } | { ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/fallback/local-question`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ answer }),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (res.ok) return { ok: true, status: JSON.parse(text) as AppendLocalQuestionStatus };
      return { ok: false, error: errorMessage(text, res.status) };
    } catch (err) {
      return { ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-4569 / ATO-4570: `POST /api/offers/post-reply` after a reply ended
   * in `sessionId`: the one offer to show (repeat on a schedule, or get
   * results in Telegram), or null. The agent counts a returned offer as
   * shown. An agent without the route is unsupported. Never throws.
   */
  async postReplyOffer(sessionId: string): Promise<{ supported: false } | { ok: true; offer: PostReplyOffer | null; busy?: true } | { ok: false; error: string }> {
    return this.postReplyOfferPost("/api/offers/post-reply", { sessionId }, 10_000, (body) => ({
      ok: true as const,
      offer: (body as { offer?: PostReplyOffer | null }).offer ?? null,
      // A turn still holds the chat: nothing was shown or counted.
      ...((body as { busy?: unknown }).busy === true ? { busy: true as const } : {}),
    }));
  }

  /** ATO-4569 / ATO-4570: `POST /api/offers/post-reply/answer`; accepting the repeat creates the scheduled task. */
  async postReplyOfferAnswer(body: PostReplyOfferAnswerBody): Promise<{ supported: false } | { ok: true; task?: { id: string; scheduledFor: number | null } } | { ok: false; error: string; stale?: true }> {
    return this.postReplyOfferPost("/api/offers/post-reply/answer", body, 30_000, (json) => ({
      ok: true as const,
      ...((json as { task?: { id: string; scheduledFor: number | null } }).task ? { task: (json as { task: { id: string; scheduledFor: number | null } }).task } : {}),
    }));
  }

  private async postReplyOfferPost<T>(path: string, body: unknown, timeoutMs: number, done: (json: unknown) => T): Promise<{ supported: false } | T | { ok: false; error: string; stale?: true }> {
    try {
      const res = await fetch(`${this.base()}${path}`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      // 409: the agent does not know this offer (it restarted since showing
      // it, or it was answered already). The line is stale, not an error.
      if (res.status === 409) return { ok: false, error: errorMessage(text, res.status), stale: true };
      if (!res.ok) return { ok: false, error: errorMessage(text, res.status) };
      return done(JSON.parse(text));
    } catch (err) {
      return { ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-1250: `POST /api/project-trust` — the person's answer. `409
   * question_changed` (something new appeared in the folder) records
   * nothing and carries the fresh status to ask again with.
   */
  async answerProjectTrust(body: ProjectTrustAnswerBody): Promise<{ supported: false } | { ok: true; status: ProjectTrustStatus } | { ok: false; conflict: true; status: ProjectTrustStatus } | { ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/project-trust`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (res.ok) return { ok: true, status: JSON.parse(text) as ProjectTrustStatus };
      if (res.status === 409) {
        try {
          const parsed = JSON.parse(text) as { error?: { code?: string }; status?: ProjectTrustStatus };
          if (parsed.error?.code === "question_changed" && parsed.status) return { ok: false, conflict: true, status: parsed.status };
        } catch { /* not JSON */ }
      }
      // An agent with the route but before `scope: "all"` asks for a questionId.
      if (res.status === 400 && body.scope === "all" && /questionId/.test(text)) return { ok: false, error: "This agent version can only answer the question; update it to change the choice here." };
      return { ok: false, error: errorMessage(text, res.status) };
    } catch (err) {
      return { ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-1144: `GET /api/approval-rules` — the saved approval rules (Settings ›
   * Privacy). `rules` are the global file's, deletable; `projectRules` are
   * the ask/deny rules of the chat's own folder, read-only. An agent from
   * before the route answers "No route for", reported as unsupported. Never throws.
   */
  async addProjectInspection(project:string){
    if(this.isRemote) throw Error("Local projects only.");
    let saved=0;
    for(const commandPrefix of [["git","status"],["git","ls-files"],["pwd"]]){
      if(this.isRemote) throw Error("Agent changed.");
      const res=await fetch(this.base()+"/api/approval-rules",{
        method:"POST",headers:{...this.headers(),"Content-Type":"application/json"},
        body:JSON.stringify({decision:"allow",project,commandPrefix,note:"Forgeworks project inspection"}),
        signal:AbortSignal.timeout(10000)
      });
      if(!res.ok) throw Error(saved+" rules saved. "+errorMessage(await res.text(),res.status));
      if((await res.json() as {created:boolean}).created) saved++;
    }
    return saved;
  }

  async approvalRules(sessionId?: string | null): Promise<{ supported: false } | { supported: true; ok: true; data: ApprovalRulesList } | { supported: true; ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/approval-rules${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (!res.ok) return { supported: true, ok: false, error: errorMessage(text, res.status) };
      return { supported: true, ok: true, data: JSON.parse(text) as ApprovalRulesList };
    } catch (err) {
      return { supported: true, ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-1144: `DELETE /api/approval-rules/:id`. Only a global-file rule can go.
   * `notFound`: the agent has no rule by that id (removed elsewhere already).
   */
  async deleteApprovalRule(id: string): Promise<{ supported: false } | { ok: true } | { ok: false; notFound?: boolean; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/approval-rules/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: this.headers(),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (res.ok) return { ok: true };
      if (res.status === 404) return { ok: false, notFound: true, error: errorMessage(text, res.status) };
      return { ok: false, error: errorMessage(text, res.status) };
    } catch (err) {
      return { ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-1087: `GET /api/offline-mode`, or with `enabled` a `POST` that
   * switches it (the agent persists `network.offline` and applies it live).
   * An agent from before the route (ATO-1084) answers "No route for",
   * reported as unsupported so Settings can say so. Never throws.
   */
  /**
   * ATO-1082: `GET /api/privacy-shield`, or with `enabled` a `POST` that
   * switches it (the agent persists `privacy.shield.enabled` and applies it
   * to the next cloud request). An agent from before the route answers
   * "No route for", reported as unsupported. Never throws.
   * ATO-2527: `localNames` posts `{ localNames }` (alone when `enabled` is
   * undefined) to switch the names pass.
   */
  async privacyShield(enabled?: boolean, localNames?: boolean): Promise<{ supported: false } | { supported: true; ok: true; data: PrivacyShieldStatus } | { supported: true; ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/privacy-shield`, {
        method: enabled === undefined && localNames === undefined ? "GET" : "POST",
        headers: this.headers(),
        ...(enabled === undefined && localNames === undefined ? {} : {
          body: JSON.stringify({ ...(enabled === undefined ? {} : { enabled }), ...(localNames === undefined ? {} : { localNames }) }),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (!res.ok) return { supported: true, ok: false, error: errorMessage(text, res.status) };
      const body = JSON.parse(text) as { enabled?: unknown; masked?: unknown; localNames?: unknown; coverage?: unknown };
      if (typeof body.enabled !== "boolean") return { supported: true, ok: false, error: "the agent sent no Privacy Shield state" };
      const masked = typeof body.masked === "number" && Number.isFinite(body.masked) && body.masked >= 0 ? Math.floor(body.masked) : null;
      const names = body.localNames !== null && typeof body.localNames === "object" ? body.localNames : null;
      const coverage = body.coverage !== null && typeof body.coverage === "object" ? body.coverage : null;
      return { supported: true, ok: true, data: { enabled: body.enabled, masked, localNames: names, coverage } };
    } catch (err) {
      return { supported: true, ok: false, error: requestErrorText(err) };
    }
  }

  async offlineMode(enabled?: boolean): Promise<{ supported: false } | { supported: true; ok: true; data: OfflineModeStatus } | { supported: true; ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/offline-mode`, {
        method: enabled === undefined ? "GET" : "POST",
        headers: this.headers(),
        ...(enabled === undefined ? {} : { body: JSON.stringify({ enabled }) }),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (!res.ok) return { supported: true, ok: false, error: errorMessage(text, res.status) };
      const body = JSON.parse(text) as { enabled?: unknown; egress?: unknown };
      if (typeof body.enabled !== "boolean") return { supported: true, ok: false, error: "the agent sent no offline mode state" };
      return { supported: true, ok: true, data: { enabled: body.enabled, egress: (body.egress ?? null) as OfflineModeStatus["egress"] } };
    } catch (err) {
      return { supported: true, ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-2483: `GET /api/model-share`, or with `body` a `POST` that sets
   * where the shared model listens (off / local / network) and, with
   * `rotate`, makes a new key. The answer carries the share key; it goes to
   * the window for Copy and is never logged. An agent from before the route
   * answers "No route for", reported as unsupported. Never throws.
   */
  async modelShare(body?: { mode: string; rotate?: boolean }): Promise<{ supported: false } | { supported: true; ok: true; data: unknown } | { supported: true; ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/model-share`, {
        method: body === undefined ? "GET" : "POST",
        headers: this.headers(),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (!res.ok) return { supported: true, ok: false, error: errorMessage(text, res.status) };
      return { supported: true, ok: true, data: JSON.parse(text) as unknown };
    } catch (err) {
      return { supported: true, ok: false, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-445: Settings › Tasks › Webhooks. `GET /api/webhooks` lists the saved
   * routes (never their secrets); `baseUrl` is where this agent answers, so
   * the screen can show the full address. An agent from before the route
   * answers "No route for" and is reported as unsupported. Never throws.
   */
  async webhooks(): Promise<{ supported: false } | { supported: true; ok: true; data: unknown; baseUrl: string; remote: boolean } | { supported: true; ok: false; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/webhooks`, { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (!res.ok) return { supported: true, ok: false, error: errorMessage(text, res.status) };
      return { supported: true, ok: true, data: JSON.parse(text) as unknown, baseUrl: this.base(), remote: this.isRemote };
    } catch (err) {
      return { supported: true, ok: false, error: requestErrorText(err) };
    }
  }

  /** ATO-445: `POST /api/webhooks`. The reply's `secret` is the only time it is shown. */
  async createWebhook(body: Record<string, unknown>): Promise<{ supported: false } | { ok: true; data: unknown } | { ok: false; conflict?: boolean; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/webhooks`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (res.ok) return { ok: true, data: JSON.parse(text) as unknown };
      if (res.status === 409) return { ok: false, conflict: true, error: errorMessage(text, res.status) };
      return { ok: false, error: errorMessage(text, res.status) };
    } catch (err) {
      return { ok: false, error: requestErrorText(err) };
    }
  }

  /** ATO-445: `DELETE /api/webhooks/:name`. `notFound`: already gone. */
  async deleteWebhook(name: string): Promise<{ supported: false } | { ok: true } | { ok: false; notFound?: boolean; error: string }> {
    try {
      const res = await fetch(`${this.base()}/api/webhooks/${encodeURIComponent(name)}`, {
        method: "DELETE",
        headers: this.headers(),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 404 && /No route for/.test(text)) return { supported: false };
      if (res.ok) return { ok: true };
      if (res.status === 404) return { ok: false, notFound: true, error: errorMessage(text, res.status) };
      return { ok: false, error: errorMessage(text, res.status) };
    } catch (err) {
      return { ok: false, error: requestErrorText(err) };
    }
  }

  // --- Lane B — context before the first message (item 3) ---

  /**
   * llama-server's `/props`, read for its physical context window
   * (`default_generation_settings.n_ctx`, then `n_ctx`) exactly as the
   * TUI's health poller does (src/tui/llm-health/llm-health-poller.ts
   * extractContextWindow), with the same bearer auth. Runs here because
   * the renderer's CSP is connect-src 'none'. Any failure is "no window
   * from /props" — the caller falls through, as the poller swallows it.
   * `slots` (0.6.7 item 38) is `total_slots`, the requests the server runs
   * at once (`--parallel`): with one, a chat's turn waits while another
   * chat's runs, and the window says so. Null when the server does not say.
   */
  async llamaProps(url: string, apiKey?: string): Promise<{ ok: boolean; n_ctx: number | null; model?: string | null; slots?: number | null; error?: string }> {
    if (!/^https?:\/\//.test(url)) return { ok: false, n_ctx: null, model: null, error: "not an http url" };
    // The renderer's key, when its config carries one; otherwise the env key,
    // or the managed daemon's own key when `url` is its address (#582) —
    // without it a keyed daemon answers 401 and the window falls back to a guess.
    const key = apiKey || localLlamaKeyFor(url) || undefined;
    try {
      const res = await fetch(`${url.replace(/\/$/, "")}/props`, {
        headers: { accept: "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return { ok: false, n_ctx: null, model: null, error: `HTTP ${res.status}` };
      const json = (await res.json()) as Record<string, unknown>;
      const settings = json["default_generation_settings"] as Record<string, unknown> | undefined;
      const model = extractLlamaModelLabel(json, settings);
      const total = json["total_slots"];
      const slots = typeof total === "number" && Number.isInteger(total) && total > 0 ? total : null;
      for (const candidate of [settings?.["n_ctx"], json["n_ctx"]]) {
        if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) return { ok: true, n_ctx: candidate, model, slots };
      }
      return { ok: true, n_ctx: null, model, slots };
    } catch (err) {
      return { ok: false, n_ctx: null, model: null, error: requestErrorText(err) };
    }
  }

  /**
   * The branch-only `POST /api/context-preview`: the runtime builds —
   * never runs, never persists — the prompt the next turn would open
   * with, so the readout before the first message is the agent's own
   * breakdown. The installed 0.5.4 has no such route and answers the
   * server's unknown-route 404 (`No route for POST …`), reported as
   * `supported:false` so the renderer keeps to the trace projection; the
   * route's own 404 for an unknown session is a different answer and is
   * passed through as an error with the route still supported.
   */
  async contextPreview(sessionId: string | null, message: string): Promise<{
    ok: boolean; supported: boolean; basis?: "built";
    usage?: { tokens: number; contextWindow: number | null; conversationTokens: number; conversationPairs: number;
      droppedPairs: number; conversationPairsCap: number; sections: Array<{ label: string; tokens: number }>;
      /** ATO-2453: what each row is made of (agent 0.10.1+); read by renderer/context-parts.js. */
      parts?: Array<{ label: string; tokens: number; parent: string; mcpServer?: string;
        tools?: Array<{ label: string; tokens: number }> }>;
      toolSearchActive?: boolean };
    contextWindow?: number | null; reservedForReply?: number; replyCap?: number; pairsCap?: number; error?: string;
  }> {
    try {
      const res = await fetch(`${this.base()}/api/context-preview`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ ...(sessionId ? { session_id: sessionId } : {}), ...(message ? { message } : {}) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404) {
        let detail = "";
        try {
          const body = (await res.json()) as { error?: { message?: string } };
          detail = body?.error?.message ?? "";
        } catch {
          /* no body */
        }
        if (/session not found/i.test(detail)) return { ok: false, supported: true, error: detail };
        return { ok: false, supported: false, error: "this agent has no context-preview route" };
      }
      if (!res.ok) return { ok: false, supported: true, error: `HTTP ${res.status}` };
      const body = (await res.json()) as {
        basis: "built"; usage: NonNullable<Awaited<ReturnType<AgentClient["contextPreview"]>>["usage"]>;
        contextWindow: number | null; reservedForReply: number; replyCap?: number; pairsCap: number;
      };
      return { ok: true, supported: true, ...body };
    } catch (err) {
      return { ok: false, supported: true, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-259: compact a session's context now, through the agent's
   * `POST /api/sessions/{id}/compact` (PR #618). The route waits for the
   * summary, so the bound is the agent's own ten-minute ceiling plus a
   * margin; closing the request would cancel the compaction, which is why
   * it goes over `postAndWait` and not `fetch` (whose own five-minute
   * deadlines closed it early). A 409 is the
   * agent's "busy" (one already running). An agent without the route
   * answers its unknown-route 404 and is reported as unsupported; the
   * route's own 404 is an unknown session.
   *
   * ATO-661: `instructions` is what the summary must keep (`/compact <text>`,
   * core PR #1359). Sent only when there is some; without it the body stays
   * `{}`, which every agent accepts.
   */
  async compactSession(sessionId: string, instructions?: string): Promise<{
    ok: boolean; supported: boolean;
    status?: "compacted" | "noop" | "busy" | "failed" | "cancelled";
    tokensBefore?: number; tokensAfter?: number; message?: string; error?: string;
  }> {
    const signal = AbortSignal.timeout(COMPACT_TIMEOUT_MS);
    try {
      const answer = await postAndWait(
        `${this.base()}/api/sessions/${encodeURIComponent(sessionId)}/compact`,
        this.headers(),
        compactBody(instructions),
        signal,
      );
      const res = { status: answer.status, ok: answer.status >= 200 && answer.status < 300 };
      let body: {
        status?: string; tokensBefore?: unknown; tokensAfter?: unknown; message?: unknown;
        error?: { message?: string };
      } | null = null;
      try {
        body = answer.text ? JSON.parse(answer.text) : null;
      } catch {
        /* not JSON */
      }
      if (res.status === 404) {
        const detail = body?.error?.message ?? "";
        if (/session not found/i.test(detail)) return { ok: false, supported: true, error: "This chat is not saved yet" };
        return { ok: false, supported: false, error: "This agent cannot compact a conversation" };
      }
      const status = body?.status;
      if ((res.ok || res.status === 409) && (status === "compacted" || status === "noop" || status === "busy" || status === "failed" || status === "cancelled")) {
        return {
          ok: status === "compacted" || status === "noop", supported: true, status,
          ...(typeof body?.tokensBefore === "number" ? { tokensBefore: body.tokensBefore } : {}),
          ...(typeof body?.tokensAfter === "number" ? { tokensAfter: body.tokensAfter } : {}),
          ...(typeof body?.message === "string" && body.message ? { message: body.message } : {}),
        };
      }
      return { ok: false, supported: true, error: body?.error?.message || `HTTP ${res.status}` };
    } catch (err) {
      if (signal.aborted) {
        return { ok: false, supported: true, error: `the agent did not answer within ${COMPACT_TIMEOUT_MS / 60_000} minutes` };
      }
      return { ok: false, supported: true, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-1299: take back the chat's last question and its answer, through the
   * agent's `POST /api/sessions/{id}/rollback-last-turn`. On success the
   * agent has already removed both and hands back the question's text, which
   * the window sends again as a normal turn ("Regenerate"). A 409 is the
   * agent refusing (the chat is unchanged) and carries a `code` the window
   * words. The route's own 404 is an unknown chat (`session_not_found`); an
   * agent without the route answers its unknown-route 404 with no code and is
   * reported as unsupported, so the window falls back to resending.
   */
  async rollbackLastTurn(sessionId: string, expectText?: string, expectPriorQuestions?: number, expectUnanswered?: boolean): Promise<{
    ok: boolean; supported: boolean; text?: string; code?: string; error?: string;
  }> {
    try {
      const res = await fetch(`${this.base()}/api/sessions/${encodeURIComponent(sessionId)}/rollback-last-turn`, {
        method: "POST",
        headers: this.headers(),
        // The question on screen: the agent refuses (turn_mismatch) rather
        // than take back a different one, e.g. when a failed turn's question
        // never reached its store and its last question is the one before.
        // expectPriorQuestions: its position (questions before it), since two
        // questions can share a text ("continue").
        body: JSON.stringify({
          ...(typeof expectText === "string" && expectText ? { expectText } : {}),
          ...(Number.isInteger(expectPriorQuestions) && (expectPriorQuestions as number) >= 0 ? { expectPriorQuestions } : {}),
          // ATO-1420: the window shows no answer to it, so a stored question
          // with one is not it (an agent without the field ignores it).
          ...(expectUnanswered === true ? { expectUnanswered: true } : {}),
        }),
        signal: AbortSignal.timeout(30_000),
      });
      let body: { id?: unknown; text?: unknown; error?: { message?: unknown; code?: unknown } } | null = null;
      try {
        const raw = await res.text();
        body = raw ? JSON.parse(raw) : null;
      } catch {
        /* not JSON */
      }
      const message = typeof body?.error?.message === "string" ? body.error.message : "";
      const code = typeof body?.error?.code === "string" && body.error.code ? body.error.code : undefined;
      if (res.status === 404) {
        if (code === "session_not_found" || /session not found/i.test(message)) {
          return { ok: false, supported: true, code: "session_not_found", error: "This chat is not saved yet" };
        }
        return { ok: false, supported: false, error: "This agent cannot take back a reply" };
      }
      if (res.ok && typeof body?.text === "string") return { ok: true, supported: true, text: body.text };
      if (res.status === 409) {
        return { ok: false, supported: true, ...(code ? { code } : {}), error: message || "The agent refused to take back this reply" };
      }
      return { ok: false, supported: true, ...(code ? { code } : {}), error: message || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, supported: true, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-563: put one file back as it was before one reply changed it,
   * through the agent's `POST /api/sessions/{id}/fs/restore`, from the file
   * checkpoint the agent took before that reply's first write (ATO-1056).
   * The reply is named by its question: `priorQuestions` (questions before
   * it, steers not counted) and `expectText`. The window asks the person
   * first; this is the act. A 404 with no code is an agent without the route.
   */
  async restoreFile(sessionId: string, path: string, priorQuestions: number, expectText: string): Promise<{
    ok: boolean; supported: boolean; code?: string; error?: string; action?: string;
  }> {
    try {
      const res = await fetch(`${this.base()}/api/sessions/${encodeURIComponent(sessionId)}/fs/restore`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ path, priorQuestions, expectText }),
        signal: AbortSignal.timeout(30_000),
      });
      let body: { action?: unknown; error?: { message?: unknown; code?: unknown } } | null = null;
      try {
        const raw = await res.text();
        body = raw ? JSON.parse(raw) : null;
      } catch {
        /* not JSON */
      }
      if (res.ok) return { ok: true, supported: true, ...(typeof body?.action === "string" ? { action: body.action } : {}) };
      const message = typeof body?.error?.message === "string" ? body.error.message : "";
      const code = typeof body?.error?.code === "string" && body.error.code ? body.error.code : undefined;
      if (res.status === 404 && !code) {
        return { ok: false, supported: false, error: "This agent cannot put files back yet; update it, or ask it to restore the file" };
      }
      const words: Record<string, string> = {
        session_not_found: "This chat is not saved yet",
        no_snapshot: "The agent kept no copy of this file from before this reply",
        changed_later: "A later reply changed this file too; revert it from the latest reply",
        not_restorable: "The agent could not keep a copy of this file (too large or not plain text)",
        point_mismatch: "The agent's chat no longer matches this window; reopen the chat and try again",
        turn_in_progress: "The agent is still working in this chat; revert the file when it finishes",
      };
      return { ok: false, supported: true, ...(code ? { code } : {}), error: (code && words[code]) || message || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, supported: true, error: requestErrorText(err) };
    }
  }

  /**
   * ATO-1056 / ATO-1058: one of the agent's rewind and fork routes of a chat
   * (`/api/sessions/{id}/<path>`), answered as the status and the parsed JSON
   * body (null when there is none). chat-rewind.ts words the answer; a request
   * that never got one throws.
   */
  async sessionRoute(sessionId: string, path: string, method: "GET" | "POST", body?: unknown, timeoutMs = 60_000): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${this.base()}/api/sessions/${encodeURIComponent(sessionId)}/${path}`, {
      method,
      headers: this.headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    let parsed: unknown = null;
    try {
      const raw = await res.text();
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed };
  }

  /**
   * ATO-1629: one of the agent's `/api/import/facts/*` routes (import-facts.ts),
   * answered as the status and the parsed JSON body; a request that never got one throws.
   */
  async importFactsRoute(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${this.base()}/api/import/facts/${path}`, {
      method,
      headers: this.headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    let parsed: unknown = null;
    try {
      const raw = await res.text();
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed };
  }

  /**
   * ATO-448: continue a chat whose last turn a restart cut off, through the
   * agent's `POST /api/sessions/{id}/resume`. On success the agent hands back
   * the continuing message (a note to check before repeating side effects,
   * then the cut-off request), which the window sends as a normal turn; it is
   * offered once. `release` gives it back when the window could not send it.
   * A 409 carries the agent's `code` (`nothing_to_resume`, `turn_in_progress`).
   * The route's own 404 is an unknown chat; an agent without the route answers
   * its unknown-route 404 with no code and is reported as unsupported.
   */
  async resumeInterruptedTurn(sessionId: string, release = false): Promise<{
    ok: boolean; supported: boolean; text?: string; code?: string; error?: string;
  }> {
    try {
      const res = await fetch(`${this.base()}/api/sessions/${encodeURIComponent(sessionId)}/resume`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(release ? { release: true } : {}),
        signal: AbortSignal.timeout(30_000),
      });
      let body: { text?: unknown; released?: unknown; error?: { message?: unknown; code?: unknown } } | null = null;
      try {
        const raw = await res.text();
        body = raw ? JSON.parse(raw) : null;
      } catch {
        /* not JSON */
      }
      const message = typeof body?.error?.message === "string" ? body.error.message : "";
      const code = typeof body?.error?.code === "string" && body.error.code ? body.error.code : undefined;
      if (res.status === 404) {
        if (code === "session_not_found") return { ok: false, supported: true, code, error: "This chat is not saved yet" };
        return { ok: false, supported: false, error: "This agent cannot continue a reply a restart cut off" };
      }
      if (res.ok && release) return { ok: true, supported: true };
      if (res.ok && typeof body?.text === "string") return { ok: true, supported: true, text: body.text };
      return { ok: false, supported: true, ...(code ? { code } : {}), error: message || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, supported: true, error: requestErrorText(err) };
    }
  }

  /**
   * Run one turn. Deltas are emitted as `chat` events rather than
   * returned, so the renderer can paint tokens as they arrive.
   */
  async chat(
    turnId: string,
    messages: Array<{ role: string; content: string }>,
    sessionId?: string,
    workingDir?: string,
    /**
     * ATO-42: the instructions of the chat's project, re-sent every turn
     * (`project_instructions` / `project_name`); null says the chat is in
     * no project, so the agent drops any it stamped before. Undefined
     * sends nothing (an agent from before the field ignores both anyway).
     */
    project?: { name: string; text: string } | null,
    /** ATO-490: the chat's reasoning level; absent for Auto. */
    reasoning?: ReasoningLevel,
    /** ATO-1148: this turn runs on the chat's project cloud model (main/project-model.ts). */
    turnModel?: { providerId: string; model: string },
  ): Promise<void> {
    const controller = new AbortController();
    this.turns.set(turnId, controller);
    try {
      const res = await fetch(`${this.base()}/v1/chat/completions`, {
        method: "POST",
        // Opt into atomic's named SSE frames (session_id, reasoning_progress,
        // tool_progress). Without this header the stream is plain OpenAI
        // chunks and the UI has no tool cards to draw.
        headers: {
          ...this.headers(),
          "x-atomic-extensions": "1",
          /* ATO-1018: this window draws os.screen.point marks on THIS
             computer's screen, so only its own agent is told it can. A
             remote agent's points belong to another machine. */
          ...(this.remote ? {} : { "x-atomic-screen-overlay": "1" }),
          /* ATO-1502: this window draws the agent's ask_user question card
             (renderer/question-card.js), so its turns are offered the tool.
             An agent without ask_user ignores the header. */
          "x-atomic-questions": "1",
        },
        // `session_id` continues the session the agent already holds, and is
        // ALWAYS sent: without one the agent derives the id from the first
        // message, and a new chat opened with an old chat's question would
        // reopen the old chat (U27, see chat-session.ts).
        body: JSON.stringify({
          model: "atomic-agent",
          stream: true,
          messages,
          session_id: chatSessionIdFor(sessionId),
          // ATO-586: every turn of an incognito chat says so, so an agent restarted under it opens it incognito again.
          ...incognitoBodyField(sessionId),
          // ATO-731: the folder a NEW session works in; the agent keeps an existing session's own.
          ...(workingDir ? { working_dir: workingDir } : {}),
          ...projectFields(project),
          ...reasoningBodyField(reasoning),
          // ATO-1148: for this turn only; the agent's config and active model stay as they are.
          ...(turnModel ? { provider_id: turnModel.providerId, provider_model: turnModel.model } : {}),
        }),
        signal: controller.signal,
      });
      // An agent from before ATO-1148 ignores the fields and runs its own model; say so in the log.
      if (turnModel && res.ok && !res.headers.get("x-atomic-turn-model")) {
        console.warn(`[desktop] project model: the agent ran this turn on its own model, not ${turnModel.providerId}/${turnModel.model} (older agent)`);
      }
      if (!res.ok || !res.body) {
        const detail = res.ok ? "no response body" : `HTTP ${res.status}`;
        // ATO-275: `transport` / `httpStatus` are for the turn's analytics (chat-turns.ts); the window reads `error`.
        this.emit("chat", { turnId, kind: "error", error: detail, transport: true, ...(res.ok ? {} : { httpStatus: res.status }) });
        return;
      }
      const completionId = res.headers.get("x-atomic-completion-id");
      if (completionId) this.completions.set(turnId, completionId);
      for await (const frame of sseFrames(res.body, controller.signal)) {
        if (frame.data === "[DONE]") break;
        let chunk: {
          choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
          [key: string]: unknown;
        };
        try {
          chunk = JSON.parse(frame.data);
        } catch {
          continue;
        }
        if (frame.event && frame.event !== "message") {
          if (frame.event === "error") {
            /* DRIFT FIX (D1). The agent's error frame is
               `{error, category}`; forwarding it only under `payload`
               left the renderer reading `ev.error === undefined` and
               printing the bare sentence `turn failed: `. The fields are
               lifted to the top level here — `payload` is kept so nothing
               that already reads it breaks.

               Deliberately still `kind: "error"`. emitStreamError is the
               one emitter for step_error, loop_failed AND the terminal
               turn error, and the wire carries nothing that tells them
               apart; renaming it would silently stop
               `ev.kind === 'error'` marking the session as needing
               attention. */
            this.emit("chat", {
              turnId,
              kind: "error",
              error: typeof chunk.error === "string" ? chunk.error : "",
              category: typeof chunk.category === "string" ? chunk.category : null,
              payload: chunk,
            });
            continue;
          }
          /* ATO-408: the files the turn's reply delivers, as absolute
             paths (agent with ATO-408; an older one never sends it, and
             the window then finds them on the stored turn). Lifted to the
             top level like the error's fields; `payload` stays. */
          if (frame.event === "reply_attachments") {
            const list = Array.isArray(chunk.attachments) ? chunk.attachments : [];
            this.emit("chat", {
              turnId,
              kind: "reply_attachments",
              attachments: list.filter((p): p is string => typeof p === "string" && p.length > 0).slice(0, 10),
              payload: chunk,
            });
            continue;
          }
          this.emit("chat", { turnId, kind: frame.event, payload: chunk });
          continue;
        }
        /* Item 7C — the steer-applied frame arrives UNNAMED (no `event:`
           line), so it has to be matched on its body or it falls through
           to the OpenAI-chunk path, where `choices[0]` is undefined and
           it is dropped without trace. Verified live:
           `data: {"object":"atomic.steer_applied","text":"…","step_index":1}`.

           Like every extension frame (session_id, tool_progress, usage,
           steer_undelivered, the named error), it exists only because the
           request carries `x-atomic-extensions: 1` a few lines above. */
        if (chunk.object === "atomic.steer_applied") {
          this.emit("chat", {
            turnId,
            kind: "steer_applied",
            text: typeof chunk.text === "string" ? chunk.text : "",
            stepIndex: typeof chunk.step_index === "number" ? chunk.step_index : null,
          });
          continue;
        }
        const choice = chunk.choices?.[0];
        if (choice?.delta?.content) {
          this.emit("chat", { turnId, kind: "delta", text: choice.delta.content });
        }
        if (choice?.finish_reason) {
          this.emit("chat", { turnId, kind: "finish", reason: choice.finish_reason });
        }
      }
      this.emit("chat", { turnId, kind: "done" });
    } catch (err) {
      /* ATO-1688: a quit (close) ends the agent before it drops the turns'
         streams, so a stream the agent's shutdown broke is the app ending
         the turn, not the transport failing under it. */
      const aborted = controller.signal.aborted || this.closed;
      this.emit("chat", {
        turnId,
        kind: aborted ? "aborted" : "error",
        error: aborted ? null : err instanceof Error ? err.message : String(err),
        // ATO-275: the stream broke under the turn (analytics only, see above).
        ...(aborted ? {} : { transport: true }),
        /* ATO-1026 (analytics only): the turn's own Stop (cancel), or the
           app ending every turn (stopNow: a restart, a quit). */
        ...(aborted ? { by: this.cancelledByUser.has(turnId) ? "user" : "app" } : {}),
      });
    } finally {
      const ended = this.turns.delete(turnId);
      this.completions.delete(turnId);
      this.cancelledByUser.delete(turnId);
      /* The last turn has ended on its own (finished, failed, or stopped from
         the window) — not by stop(), which drops them all and is a restart
         already. A restart a switch held back for the turns runs now. */
      if (ended && this.turns.size === 0 && !this.stopping) {
        try {
          this.emit("idle");
        } catch {
          /* a listener's failure is not this turn's */
        }
      }
    }
  }

  /**
   * Stop a turn. The agent is told to end it by id first, then the stream
   * is dropped. Dropping the stream alone did not stop agents up to 0.6.3:
   * they waited for the disconnect on the request, whose `close` Node had
   * already emitted once the body was read, so the turn ran on — model
   * generating, steers accepted — after the window said it had stopped.
   * The cancel route is older than the desktop, so every agent has it.
   */
  cancel(turnId: string): boolean {
    const controller = this.turns.get(turnId);
    if (!controller) return false;
    const completionId = this.completions.get(turnId);
    if (completionId) void this.cancelCompletion(completionId);
    this.cancelledByUser.add(turnId);   // ATO-1026: chat_turn_ui's cancel_by
    controller.abort();
    return true;
  }

  private async cancelCompletion(completionId: string): Promise<void> {
    try {
      const res = await fetch(
        `${this.base()}/v1/chat/completions/${encodeURIComponent(completionId)}/cancel`,
        { method: "POST", headers: this.headers(), signal: AbortSignal.timeout(5_000) },
      );
      // 404 means the turn had already ended — nothing left to stop.
      await res.body?.cancel();
    } catch {
      // Agent gone or not answering: it has no turn to stop, and the
      // dropped stream is all that is left to do.
    }
  }

  /**
   * ATO-1502: `POST /api/question/answer` — the answer to an ask_user
   * question: `{ selected, other? }`, or `{ skip: true }`. The agent checks
   * it against the question (400 and still open when it does not fit,
   * 404 once it is no longer pending); the body comes back as is.
   */
  async answerQuestion(
    approvalId: string,
    answer: { selected?: string[]; other?: string; skip?: boolean },
  ): Promise<unknown> {
    const res = await fetch(`${this.base()}/api/question/answer`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ approvalId, ...answer }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.json();
  }

  /**
   * ATO-1492: the person's answer to an MCP server's question
   * (`POST /api/mcp/elicitation/answer`). Never the approval route: the
   * approval ladder can answer approvals by itself, these only a person.
   * Resolves `{ok:false, status, error}` on a refusal: 400 keeps the
   * question open (an answer that does not fit), 404 means it is gone.
   */
  async answerMcpElicitation(
    id: string,
    action: "accept" | "decline" | "cancel",
    content?: Record<string, unknown>,
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const res = await fetch(`${this.base()}/api/mcp/elicitation/answer`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ id, action, ...(content ? { content } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true };
    let error = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) error = body.error.message;
    } catch {
      /* not JSON */
    }
    return { ok: false, status: res.status, error };
  }

  async resolveApproval(
    approvalId: string,
    decision: ApprovalDecision,
    reason?: string,
  ): Promise<unknown> {
    const res = await fetch(`${this.base()}/api/approval/resolve`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ approvalId, decision, ...(reason ? { reason } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.json();
  }

  /**
   * Stop `atag serve` and come back once it is gone, a start on its way
   * included: that start spawns nothing more, and the child it spawned is
   * ended here. One at a time: a second caller shares the stop on its way.
   *
   * Answers whether the agent is gone. False when one is still there after
   * its SIGKILL: it still holds the databases, and an import must not
   * replace them under it (tui-import).
   */
  stop(): Promise<boolean> {
    this.stopRequests++;
    // ATO-767: a deliberate stop drops an automatic restart that is waiting (agent-auto-restart.ts).
    this.emit("stop-requested");
    if (this.stopInFlight) return this.stopInFlight;
    const run = this.stopNow().finally(() => {
      if (this.stopInFlight === run) this.stopInFlight = null;
    });
    this.stopInFlight = run;
    return run;
  }

  /**
   * The app is quitting: stop the agent, and from now on no start spawns
   * one — not the restart, the workspace change or the import whose stop
   * this joins, and not one asked for after it.
   */
  close(): Promise<boolean> {
    this.closed = true;
    return this.stop();
  }

  private async stopNow(): Promise<boolean> {
    this.stopping = true;
    this.stopEpoch++;
    const child = this.child;
    /* ATO-1688: the quit (close) tells the agent first and drops the turns'
       streams once it has gone. Dropped first, the agent saw each turn's
       request go away before its SIGTERM, ended the turn as a person's
       Stop, and the chat came back after the relaunch with its reply cut
       off and no word of it. Told first, the agent's own shutdown cuts the
       turns off and records them as interrupted (ATO-448's Continue). A
       restart still drops them first: the window goes on and must see its
       turns end now. */
    const signalFirst = this.closed && !!child;
    const dropTurns = (): void => {
      for (const controller of this.turns.values()) controller.abort();
      this.turns.clear();
      this.completions.clear();
    };
    if (!signalFirst) dropTurns();
    this.events?.abort();
    this.events = null;
    const starting = this.starting;
    const exited = child ? await this.endChild(child) : true;
    if (signalFirst) dropTurns();
    // A start on its way gives up at its next look; the child it had spawned, if any, was `child`.
    if (starting) await starting.catch(() => undefined);
    this.port = null;
    /* r6: a clean stop leaves nothing for the next launch to reap: the record
       of the child it ended goes, and only that one. With no child, the
       record is an orphan's from the last run, which the next start still has
       to come back for. An agent still there after its SIGKILL keeps its
       record until it exits (lingering). */
    if (child && exited && child.pid !== undefined) forgetServeRecord(this.recordPath, child.pid);
    if (this.status.state === "starting" || this.status.state === "connected") {
      this.setStatus({ state: "stopped", port: null, llama: null });
    }
    return exited && (await this.lingeringGone());
  }

  /** Waits, bounded and without blocking, for the children a stop let go of; answers whether all of them are gone. */
  private async lingeringGone(): Promise<boolean> {
    if (this.lingering.size === 0) return true;
    const exits = Promise.all([...this.lingering].map((child) => exitOf(child)));
    return settlesWithin(exits, this.opts.lingerWaitMs ?? LINGER_WAIT_MS);
  }

  /** Windows (ATO-177): whether the stand-in `child` watches is still running; null when it has none. */
  private sentinelAlive(child: ChildProcess): boolean | null {
    const sentinel = this.sentinels.get(child);
    if (!sentinel) return null;
    return sentinel.exitCode === null && sentinel.signalCode === null;
  }

  /** Windows (ATO-177): ends the stand-in `child` watches, which asks it to close; once is enough. */
  private endSentinel(child: ChildProcess): boolean {
    const sentinel = this.sentinels.get(child);
    if (!sentinel) return false;
    this.sentinels.delete(child);
    try {
      sentinel.stdin?.end();
      sentinel.kill();
    } catch {
      // Gone already: the agent sees it gone just the same.
    }
    return true;
  }

  /** A signal to the agent, through the stand-in a check gave (AgentClientOptions.signal). */
  private sendSignal(child: ChildProcess, sig: NodeJS.Signals): void {
    if (this.opts.signal) this.opts.signal(child, sig);
    else child.kill(sig);
  }

  /**
   * End one child: SIGTERM (on Windows taskkill, which ends its tree), up to
   * the grace for it to close by itself, then SIGKILL and a bounded wait for
   * the exit. Whenever its exit comes it reads as stopped (childExited).
   * Answers whether it exited; one still there after all that is let go of
   * (lingering), so the next start can begin. stop() runs one at a time and
   * a stopped child is no longer the client's, so no two calls end one child.
   */
  private async endChild(child: ChildProcess): Promise<boolean> {
    this.stopped.add(child);
    const exited = exitOf(child);
    if (process.platform === "win32" && child.pid) {
      /* ATO-177: no SIGTERM on Windows. The agent is asked first — its
         stand-in for the app ends, and it closes by itself the way SIGTERM
         closes it, its shutdown run — and only one still there after the
         grace is ended with the processes it started. */
      if (this.endSentinel(child)) {
        const asked = this.opts.windowsGraceMs ?? WINDOWS_GRACEFUL_MS;
        if (await settlesWithin(exited, asked)) return true;
        this.say(`[desktop] the agent (pid ${child.pid}) did not close within ${seconds(asked)} of being asked — ending it and the processes it started`);
      }
      void taskkillTree(child.pid);
    } else {
      this.sendSignal(child, "SIGTERM");
    }
    const grace = this.opts.stopGraceMs ?? STOP_GRACE_MS;
    if (await settlesWithin(exited, grace)) return true;
    // Do not leave an orphan holding the port if SIGTERM is ignored.
    const who = `the agent (pid ${child.pid ?? "?"})`;
    this.say(`[desktop] ${who} did not close within ${seconds(grace)} of being stopped — ending it with SIGKILL`);
    this.sendSignal(child, "SIGKILL");
    const killWait = this.opts.killWaitMs ?? KILL_WAIT_MS;
    if (await settlesWithin(exited, killWait)) return true;
    this.say(`[desktop] ${who} was still there ${seconds(killWait)} after SIGKILL — going on without it`);
    // Let go of it: its exit, whenever it comes, changes nothing but its own record and this set (childExited).
    this.lingering.add(child);
    if (this.child === child) {
      this.child = null;
      this.port = null;
    }
    return false;
  }
}

/**
 * Which client event a `GET /api/events` frame becomes. Approval frames
 * keep the old unnamed / `approval_request` behaviour; an MCP server's
 * question (ATO-1492) never reaches the approval path.
 */
export function eventsFrameChannel(event: string): "approval" | "mcpElicitation" | "mcpElicitationClosed" {
  if (event === "mcp_elicitation") return "mcpElicitation";
  if (event === "mcp_elicitation_closed") return "mcpElicitationClosed";
  return "approval";
}

/** Minimal SSE frame reader: yields `{event, data}` per blank-line-delimited block. */
async function* sseFrames(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let split: number;
      while ((split = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        let event = "message";
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).trim());
        }
        if (data.length) yield { event, data: data.join("\n") };
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * The model label a llama-server reports, in the TUI's own order and with
 * its basename trim — `extractModelLabel` in
 * src/tui/llm-health/llm-health-poller.ts. This is what the TUI's
 * `llmHealth.model` holds, and therefore what `selectPromptLlmMeta` puts
 * in the composer's model control on the custom (external) route: the
 * operator's own server is the only thing that knows what it has loaded,
 * and the managed catalogue id would name a file that route never touches.
 */
export function extractLlamaModelLabel(
  props: Record<string, unknown>,
  settings: Record<string, unknown> | undefined,
): string | null {
  const candidates: Array<unknown> = [
    props["model_alias"],
    settings?.["model"],
    settings?.["model_alias"],
    props["model"],
    props["model_path"],
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (trimmed.length === 0) continue;
    const parts = trimmed.split(/[\\/]/);
    return parts[parts.length - 1] || trimmed;
  }
  return null;
}

/**
 * ATO-1127: whether a remote agent answers at `url` and takes `token`: its
 * public /health, then an authenticated route. The error says which failed,
 * in words a person can act on.
 */
export async function probeRemoteAgent(url: string, token: string, timeoutMs = 8_000): Promise<
  { ok: true; llama: { url: string; reachable: boolean } | null; workingDir: string | null } | { ok: false; error: string }
> {
  const base = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/.test(base)) return { ok: false, error: "The address must start with http:// or https://" };
  let health: { llama?: { url: string; reachable: boolean }; workingDir?: string };
  try {
    const res = await fetch(`${base}/health?llama=0`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, error: `The agent at ${base} answered ${res.status}` };
    health = (await res.json()) as typeof health;
  } catch {
    return { ok: false, error: `Nothing answered at ${base}. Check the address, that atag serve runs there with --host, and that this computer can reach it.` };
  }
  try {
    const res = await fetch(`${base}/api/capabilities`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    void res.body?.cancel().catch(() => undefined);
    if (res.status === 401) return { ok: false, error: "The agent did not accept the token. Copy its API key again." };
    if (res.status === 429) return { ok: false, error: "Too many wrong tokens from this computer; try again in a minute." };
    if (!res.ok) return { ok: false, error: `The agent at ${base} answered ${res.status}` };
  } catch {
    return { ok: false, error: `The agent at ${base} stopped answering.` };
  }
  return { ok: true, llama: health.llama ?? null, workingDir: health.workingDir ?? null };
}
