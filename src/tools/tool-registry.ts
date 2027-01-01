import { identifyOperation, type OperationJournal, type Operation, UnresolvedOperation } from "./operation-journal.js";

const operationRef = Symbol("private operation receipt");
type JournalResult = CompressedToolResult & { [operationRef]?: Operation };
import { statSync } from "node:fs";
import type { CompressedToolResult } from "../compressor/result-compressor.js";
import { fullToolResult } from "../compressor/result-compressor.js";
import { readArgumentAliases, withAliasNote } from "./argument-aliases.js";
import { coerceToolArgs } from "./coerce-tool-args.js";
import { resolveUserPath } from "./os/expand-home.js";
import { markUntrustedResult } from "./untrusted-tool-output.js";
import {
  maskErrorSecrets,
  maskResultSecrets,
  UNMASKED_TOOLS,
} from "./tool-output-secrets.js";
import {
  knownSecretsFromEnv,
  type KnownSecret,
} from "../error-reporting/secret-detector.js";
import type { ToolRole } from "./tool-roles.js";
import type { FileReadVersions } from "./os/fs/fs-read-freshness.js";
import { fileStem, type ToolOutputSpill } from "./tool-output-spill.js";

/** See `ToolContext.turnSpend`. */
export interface TurnSpendSeam {
  /** The turn's ceiling in USD, always > 0. */
  readonly ceilingUsd: number;
  /** What the turn has spent so far, its own completions included. */
  spentUsd(): number;
  /** Add `usd` a tool spent on the turn's behalf. Ignores <= 0 and non-finite. */
  add(usd: number): void;
}

/** Ephemeral callback for a single verified Fusion result, never wire arguments. */
export interface ResultWrite {
  /** One pre-response structured rejection per Fusion result task. */
  claimStructuredRetry?(): boolean;
  acceptsReply(text: unknown): boolean;
  prepare(target: string, proposal: string): string;
  hold(target: string, proposal: string, approved: string,
    committed: () => Promise<void>): void;
}
export interface ToolContext {
  resultWrite?: ResultWrite;
  /** Stable slot assigned by the dispatcher, never by model arguments. */
  batchIndex?: number;
  journalEffect?: boolean;
  workspaceSkills?: import("../skills/workspace-skills.js").WorkspaceSkills;
  modelMode?: "local" | "cloud";
  /**
   * Context window (tokens) of the model serving this step, when known.
   * `browser.*` picks its page view and size from it (ATO-956).
   */
  contextWindowTokens?: number;
  /** Working directory for OS tools and relative path resolution. */
  workingDir: string;
  sessionId: string;
  stepIndex: number;
  signal: AbortSignal;
  /**
   * The turn's tool role (`tool-roles.ts`), when the step knows it.
   * `tool.view` reads it to tell a tool that is already described in
   * full for this role (nothing to load) from one outside the role
   * (load it). Absent ⇒ `full`.
   */
  toolRole?: ToolRole;
  /**
   * The turn's `RunTurnOptions.toolFilter`, when one is set (ATO-2440).
   * A tool that starts worker turns (`subagent.run`, `fusion.delegate`)
   * hands it on, so a worker never sees a tool the turn itself hides.
   */
  toolFilter?: (name: string) => boolean;
  /**
   * Absolute paths the user named in this session's own messages
   * (`userNamedPaths`, `src/tools/read-scope/`), recomputed by the step
   * from the transcript. Under `agent.readScope: "working-dir"` a read
   * may go under any of these as well as under `workingDir`. Absent ⇒
   * nothing named.
   */
  readRoots?: readonly string[];
  /**
   * This session's texts that may vouch for a name the user gave —
   * their own messages (`groundingTextsOf`, `src/memory/name-grounding.ts`),
   * recomputed by the step from the transcript. `memory.profile.set`
   * checks a name against them before writing one (ATO-200). Absent ⇒
   * the step did not compute them; the tool then relies on the stored
   * sessions alone.
   */
  userGroundingTexts?: readonly string[];
  /**
   * True when the call runs in an incognito chat (ATO-586): memory write
   * tools refuse (`tools/memory/incognito-guard.ts`). Absent otherwise.
   */
  incognito?: boolean;
  /**
   * True when the call runs in a channel guest's session (ATO-2221,
   * `session/channel-guest-session.ts`): every read is confined to the
   * working directory, secrets excluded, at every approval level
   * (`read-scope/guest-reads.ts`). Absent otherwise.
   */
  guest?: boolean;
  /**
   * The provider id this step's completions are pinned to
   * (`StepDependencies.providerId` — a fusion worker runs on the local
   * leg). Absent ⇒ the step runs on the active text provider. Read by
   * tools that call a model themselves (`vision.describe`) so they talk
   * to the provider serving the step, not the one active at boot.
   */
  providerId?: string;
  /**
   * With `providerId`: the chat model this turn asks that link for
   * (`StepDependencies.model`, e.g. the desktop's per-project model,
   * ATO-1148). Absent => the link's default model. `subagent.run` runs
   * its children on it (ATO-1670).
   */
  model?: string;
  /**
   * Identity of the agent turn this call belongs to
   * (`StepDependencies.turnId`). Tools that keep a per-turn tally key it
   * on this instead of guessing turn edges from `stepIndex` (ATO-1670).
   * Absent => the caller did not run inside an agent turn.
   */
  turnId?: string;
  /**
   * The agent turn's spend ceiling (`agent.task.maxCostUsd` or the turn's
   * own `taskMaxCostUsd`, `resolveCostCeilingUsd`), handed only when one
   * is set. A tool that runs paid model turns of its own reads the spend
   * so far and adds what it spent, so the loop's ceiling check before
   * the next step sees it (`subagent.run`, ATO-1670). Absent => no
   * ceiling: nothing to check or add.
   */
  turnSpend?: TurnSpendSeam;
  /**
   * What `os.fs.read` last saw of each file this turn, so `os.fs.write`,
   * `os.fs.edit` and `os.fs.patch` can say when their target changed
   * since (`fs-read-freshness.ts`, ATO-659). Absent ⇒ no notice.
   */
  fileVersions?: FileReadVersions;
}

export interface ToolDefinition {
  /** Stable adapter-owned key shared by journalled calls using one CAD
   * session. Never taken from arguments supplied by the caller. */
  exclusiveResource?: string;
  /** Reauthorize and reconstruct a sealed result without reissuing the effect. */
  verifyReceipt?: (args:Record<string,unknown>, ctx:ToolContext,
    read:(path:string)=>Promise<CompressedToolResult>) => Promise<CompressedToolResult | undefined>;
  name: string;
  description: string;
  readonly: boolean;
  /**
   * Set when the result carries text from outside (a web page, an MCP
   * server): a short label naming the source. The registry then
   * neutralises chat-template markers in the summary and frames it as
   * data, not instructions (`untrusted-tool-output.ts`).
   */
  untrustedOutput?: string;
  /**
   * Set when the result carries outside text the tool already frames
   * itself (the mail inbox): the source label. The registry does not frame
   * it again, but reports it like `untrustedOutput` to
   * `ToolRegistryOptions.onUntrustedOutput` (ATO-618).
   */
  externalSource?: string;
  run: (
    args: Record<string, unknown>,
    ctx: ToolContext,
  ) => Promise<CompressedToolResult>;
}

export class ToolNotFoundError extends Error {
  constructor(name: string) {
    super(`tool not registered: ${name}`);
    this.name = "ToolNotFoundError";
  }
}

/**
 * Tool registry: the agent loop calls `invoke()` and the registry takes
 * care of dispatch. Individual tools live in their own files and are
 * registered explicitly (no dynamic discovery).
 */
export interface ToolRegistryOptions {
  journal?: OperationJournal;
  /** Optional trusted, read-only status endpoint. Must check current authorization. */
  verifyOperation?: (tool:string,args:Record<string,unknown>,ctx:ToolContext,
    id:string,state:"pending"|"ready")=>Promise<CompressedToolResult|undefined>;
  /**
   * Saves the complete output of a clipped local result to a file and
   * puts the path in the summary (`tool-output-spill.ts`, ATO-663).
   * Absent ⇒ local results stay as the tool returned them.
   */
  outputSpill?: Pick<ToolOutputSpill, "spill"> &
    Partial<Pick<ToolOutputSpill, "spilledToolStem">>;
  /**
   * Exact secret values to mask in every tool result, read on each call
   * so a key added mid-session is covered (`tool-output-secrets.ts`,
   * ATO-1077). Shape-based masking applies regardless. Absent ⇒ the
   * secret-looking variables of `process.env`, which carries the agent's
   * `.env`.
   */
  knownSecrets?: () => readonly KnownSecret[];
  /**
   * Told each time a tool returns outside text on a session: the tool's
   * `untrustedOutput` or `externalSource` label, or the label of the
   * untrusted tool whose spill file `os.fs.read` read back. The approval
   * gate uses it to hold risky silent approvals for the rest of the turn
   * (`approval/untrusted-taint.ts`, ATO-618). Absent ⇒ nobody is told.
   */
  onUntrustedOutput?: (sessionId: string, source: string) => void;
  /**
   * Runs before every call, with the arguments the tool will get. The
   * runtime saves what a file tool is about to change here
   * (`fs-checkpoint-targets.ts`, ATO-1056). It must not throw; a throw
   * is ignored and the call goes ahead. Absent => nothing runs.
   */
  beforeInvoke?: (
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ) => Promise<void>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly outputSpill:
    | (Pick<ToolOutputSpill, "spill"> & Partial<Pick<ToolOutputSpill, "spilledToolStem">>)
    | undefined;
  private readonly knownSecrets: () => readonly KnownSecret[];
  private readonly onUntrustedOutput: ToolRegistryOptions["onUntrustedOutput"];
  private readonly beforeInvoke: ToolRegistryOptions["beforeInvoke"];

  private readonly journal: OperationJournal | undefined;
  private readonly verifyOperation: ToolRegistryOptions["verifyOperation"];

  private readonly deferred = new Map<string,Operation[]>();

  /** Keep response receipts until a real session write succeeds. */
  beginDurableTurn(sessionId:string) {
    this.deferred.set(sessionId,[]);
  }
  checkpointOperations(sessionId:string) {
    const ops=this.deferred.get(sessionId);
    if(!ops)return;
    for(const op of ops)this.journal?.acknowledge(op);
    ops.length=0;
  }
  endDurableTurn(sessionId:string) {
    this.deferred.delete(sessionId);
  }
  acknowledge(results:readonly JournalResult[],sessionId?:string) {
    for(const result of results) {
      const op=result[operationRef];
      if(!op)continue;
      const deferred=sessionId ? this.deferred.get(sessionId) : undefined;
      if(deferred)deferred.push(op);
      else this.journal?.acknowledge(op);
    }
  }

  constructor(options: ToolRegistryOptions = {}) {
    this.journal=options.journal;
    this.verifyOperation=options.verifyOperation;
    this.outputSpill = options.outputSpill;
    this.knownSecrets = options.knownSecrets ?? (() => knownSecretsFromEnv());
    this.onUntrustedOutput = options.onUntrustedOutput;
    this.beforeInvoke = options.beforeInvoke;
  }

  register(definition: ToolDefinition): void {
    this.tools.set(definition.name, definition);
  }

  /**
   * Remove a tool by name. Returns `true` when a tool was actually
   * unregistered, `false` when the name was not known. Used by the
   * MCP manager to detach a server's tools cleanly on stop /
   * restart — the static native tools never call this.
   */
  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  list(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): ToolDefinition {
    const tool = this.tools.get(name);
    if (!tool) throw new ToolNotFoundError(name);
    return tool;
  }

  async invoke(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<CompressedToolResult> {
    const tool = this.get(name);
    // An alias shape the tool reads (`argument-aliases.ts`: `os.fs.move`
    // `{paths, destination}`) is rewritten here, before any wrapper
    // (read scope) sees the call, and the result's last line says how
    // it was read.
    const aliased = readArgumentAliases(name, args, {
      isFile: (path) => isExistingFile(path, ctx.workingDir),
    });
    const masks = !UNMASKED_TOOLS.has(name);
    let result: CompressedToolResult;
    let op:Operation|undefined;
    try {
      // Models sometimes emit a JSON value one level over-encoded (a
      // number as "200000", an array as "[\"a.png\"]"). Unwrap those
      // before dispatch; anything that cannot be coerced is passed
      // through untouched so the tool reports its own error.
      const callArgs = coerceToolArgs(name, aliased?.args ?? args);
      if (this.beforeInvoke !== undefined) {
        try {
          await this.beforeInvoke(name, callArgs, ctx);
        } catch {
          // A hook never stops the call.
        }
      }
      if(this.journal && ctx.turnId && ctx.journalEffect && !ctx.incognito && !ctx.guest) {
        const candidate=identifyOperation(name,callArgs,ctx);
        try {
          this.journal.reserve(candidate,tool.exclusiveResource);
          op=candidate;
        } catch(error) {
          const verify=this.verifyOperation;
          if (!(error instanceof UnresolvedOperation) || error.state==="resource-busy") throw error;
          const local = tool.verifyReceipt;
          if (!verify && (!local || error.state !== "ready")) throw error;
          const recovery=await this.journal.reconcile(error.operationId,candidate,ctx.signal,
            async (id,state) => {
              if (verify) return verify(name,callArgs,ctx,id,state);
              if (!local || state !== "ready") return;
              // Reuse the registered read with its current scope and masks.
              // Never recurse into effect journaling or a replacement writer.
              const reader = this.tools.get("os.fs.read");
              if (!reader?.readonly) return;
              try {
                return await local(callArgs,ctx,path => reader.run({path},ctx));
              } catch { return; }
            },this.knownSecrets());
          const source=tool.untrustedOutput??tool.externalSource;
          if(source)this.onUntrustedOutput?.(ctx.sessionId,source);
          const recovered:JournalResult=recovery.result;
          recovered[operationRef]=recovery.op;
          return recovered;
        }
      }
      result = await tool.run(callArgs, ctx);
    } catch (err) {
      if (op && this.journal) {
        if (err instanceof Error && (err.name==="ApprovalDeniedError" || err.name==="ToolNotFoundError")) {
          // A local refusal never reached the tool.
          this.journal.resolve(op.id,"pending");
        } else if(!ctx.signal.aborted) {
          throw new UnresolvedOperation(op.id,"pending");
        }
      }
      // Same error object (its class matters to callers), one more line.
      // A message that cannot be set (a getter-only DOMException) is left
      // as it is: the error itself must reach the caller unchanged.
      if (aliased !== null && err instanceof Error && !ctx.signal.aborted) {
        try {
          err.message = `${err.message}\n${aliased.note}`;
        } catch {
          // keep `err` as thrown
        }
      }
      throw masks ? maskErrorSecrets(err, this.knownSecrets()) : err;
    }
    if (aliased !== null) result = withAliasNote(result, aliased.note);
    // Secrets are masked first, so the cloud promotion, the spill file
    // and the untrusted framing below all see the marker, never the key.
    if (masks) result = maskResultSecrets(result, this.knownSecrets());
    // Outside text is framed before it is promoted or spilled (ATO-913):
    // the spill file then holds the framed, marker-neutralised page, not
    // the raw one, and the cloud promotion reads the framed copy too.
    const untrusted =
      tool.untrustedOutput ?? this.spilledUntrustedSource(name, args, ctx);
    if (untrusted !== undefined) result = markUntrustedResult(result, untrusted);
    const outside = untrusted ?? tool.externalSource;
    if (outside !== undefined) this.onUntrustedOutput?.(ctx.sessionId, outside);
    const delivered:JournalResult = ctx.modelMode === "cloud"
      ? fullToolResult(result)
      : this.outputSpill
        ? await this.outputSpill.spill(name, ctx.sessionId, result)
        : result;
    if(op && this.journal) {
      if(result.details?.operationUncertain===true || result.details?.timedOut===true) {
        return {...delivered,status:"error",summary:new UnresolvedOperation(op.id,"pending").message,
          details:{...delivered.details,operationUncertain:true,operationId:op.id}};
      }
      this.journal.seal(op,delivered,this.knownSecrets());
      delivered[operationRef]=op;
    }
    return delivered;
  }

  /**
   * The source label of an untrusted tool whose spill file `os.fs.read`
   * is reading (ATO-913), else `undefined`. A saved web page read back
   * in slices is still a web page: any slice past the file's framing
   * line would otherwise reach the model as a trusted file.
   */
  private spilledUntrustedSource(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): string | undefined {
    if (name !== "os.fs.read") return undefined;
    const stemOf = this.outputSpill?.spilledToolStem;
    if (stemOf === undefined || typeof args.path !== "string") return undefined;
    let stem: string | null;
    try {
      stem = stemOf.call(this.outputSpill, resolveUserPath(args.path, ctx.workingDir));
    } catch {
      return undefined;
    }
    if (stem === null) return undefined;
    for (const tool of this.tools.values()) {
      if (tool.untrustedOutput !== undefined && fileStem(tool.name) === stem) {
        return tool.untrustedOutput;
      }
    }
    return undefined;
  }
}

/** `path` (resolved against `workingDir`) is an existing file; any failure is no. */
function isExistingFile(path: string, workingDir: string): boolean {
  try {
    return statSync(resolveUserPath(path, workingDir)).isFile();
  } catch {
    return false;
  }
}
