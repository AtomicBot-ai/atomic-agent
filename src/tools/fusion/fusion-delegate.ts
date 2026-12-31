import { RoleUsage } from "./role-usage.js";
import { directOnly, reviewerContext } from "./review-context.js";
import { ORIGINAL_REQUEST_CHAR_BUDGET } from "./worker-prompt.js";
import { verifyReadPlan } from "./read-plan.js";
import {delegateReport} from "./delegate-report.js";
import { withReserve, type SideReserve, type SideSwitch } from "./side-standby.js";
import {scheduleWave, verdicts, receiptOnly} from "./wave-policy.js";
import {basename} from "node:path";
import {pinInputs,type InputProof} from "./evidence-inputs.js";
import {checkRoot} from "./delivery.js";
import { protectedTask } from "./operation-recovery.js";
import type { Attempt } from "./worker-result.js";
import { ResultProof, resultRule } from "./result-proof.js";
import { JudgeTrace } from "./judge-evidence.js";
import type { ApprovalCategory } from "../../approval/approval-level.js";
import {
  FUSION_WORKER_APPROVAL_REFUSED,
  FUSION_WORKER_COMMAND_NOT_ASKED_REFUSED,
  workerRefusalFor,
} from "./worker-tool-policy.js";
import { askFanoutWrite } from "./fanout-approval.js";
import { acceptsStandby, beforeWork, PAUSED, ReviewPool, tryStandby, type SwitchEvent, type SwitchReason } from "./standby.js";
import { LOCAL_ROUTE, LOCAL_WORKER_LIMIT, WorkerGate, workerWidth, type WorkerRoute } from "./global-workers.js";
import { coreWorkerOptions, legWorkerWidth } from "./worker-leg-options.js";
import { compressToolResult } from "../../compressor/result-compressor.js";
import type { CompressedToolResult } from "../../compressor/result-compressor.js";
import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import type { SlotManager } from "../../llm/slot-manager.js";
import type { StructuredLogger } from "../../tracing/index.js";
import { callerDepth } from "../../session/fusion-worker-session.js";
import { DEFAULT_FUSION_CLOUD_WORKERS } from "../../config/llm-run-mode-config.js";
import { getConfig } from "../../config/index.js";
import { workerReplyAllowance } from "../../local-llm/server/worker-slots.js";
import type { ToolDefinition } from "../tool-registry.js";
import { parseDelegateArgs } from "./delegate-args.js";
import { FusionBudgetStopError } from "./fusion-stop-errors.js";
import {
  applyCheckOutcomes,
  applyContractFindings,
  inspectContractProvides,
  renderContractLine,
  runContractChecks,
  type ContractCheckOutcome,
  type ContractCheckRunner,
  type ContractReport,
} from "./contract-checks.js";
import { gate, outputsOf, snapshot } from "./advisor-verification.js";
import { checksWithExamples } from "./contract-example.js";
import {
  completedWaveNotes,
  contractForWave,
  dependencyWarnings,
  planWaves,
  UNDELIVERED_STATUSES,
} from "./contract-waves.js";
import {
  clampTaskBudget,
  localTaskBudgetFloorMs,
  notStartedResult,
  runWorkerTasks,
  WORKER_BUDGET_CEILING_FACTOR,
  type WorkerRunnerDeps,
} from "./worker-runner.js";
import {
  checkWorkerFit,
  estimateRows,
  renderEstimateBlock,
} from "./worker-fit.js";
import { describeReplan, renderReplanBlock } from "./replan.js";
import { LocalLegHealth } from "./local-leg-health.js";
import { applyAutoPlace } from "./auto-place-dispatch.js";
import {
  renderMergeBlock,
  runIsolatedWave,
  type MergeTaskSuggestion,
} from "./branch-merge.js";
import {
  TaskTreeState,
  expandSplits,
  hasSplitProposal,
  renderSplitInstructions,
} from "./task-tree.js";
import type { FusionRunRecorder, FusionRunStore } from "./run-checkpoint.js";
import {
  cleanModelLabel,
  outcomeRowFor,
  type FusionOutcomeLog,
} from "./outcome-log.js";
import { renderLegSpeedLine, workerSpeedSample } from "./leg-speed.js";
import { fanoutPathReport, renderPathLine } from "./critical-path.js";
import { sumDiffStats } from "./worker-diffstats.js";
import { workerInheritsWorkspace } from "./worker-workspace.js";
import {
  planResume,
  readResumeRequest,
  type ResumePlan,
} from "./run-resume.js";
import {
  applyJudgeVerdict,
  buildAcceptanceChecklist,
  judgeTask,
  redItems,
  renderAcceptanceBlock,
  renderRetryFindings,
  type JudgeVerdict,
} from "./judge.js";
import type { DelegateTask } from "./delegate-args.js";
import {
  allowedModels,
  legKey,
  resolveTaskLegs,
  unknownModels,
  type TaskLeg,
} from "./role-models.js";
import {
  loadAndApplyTaskProfiles,
  type AppliedProfileReport,
} from "./task-profiles.js";
import type { AgentProfileSet } from "../../agent-profiles/index.js";
import type { DelegateContract } from "./contract.js";
import { estimateUsageCostUsd } from "../../llm/provider/usage-cost.js";
import {
  FusionTurnBudget,
  TURN_BUDGET_INSTRUCTION,
  TURN_COUNT_INSTRUCTION,
  formatUsd,
  type TurnBudgetLimits,
  type TurnBudgetStop,
  type TurnCountLimits,
} from "./turn-budget.js";
import {
  FAILURE_BREAKER_INSTRUCTION,
  FanoutFailureBreaker,
  describeTrip,
  refusalFromTrips,
  type BreakerTrip,
} from "./failure-breaker.js";
import {
  delegateOutcome,
  fanoutSpend,
  fanoutTimings,
  formatDelegateOutput,
  taskSpendUsd,
  type WorkerPricing,
  type WorkerTaskResult,
} from "./worker-result.js";
import { reconcileWorkerLabel, SaidOnce } from "./served-model-label.js";
import { describeCostEstimate, estimateTaskCostUsd } from "./cost-estimate.js";

export const FUSION_DELEGATE_TOOL = "fusion.delegate";

export interface FusionDelegateDeps extends WorkerRunnerDeps {
  /**
   * Whether the fan-out asks the operator before it runs. Same seam as
   * every other dangerous tool: production passes `true`, tests pass
   * `false` to exercise the fan-out without a gate.
   */
  approvalRequired: boolean;
  slotManager: Pick<SlotManager, "poolSize">;
  /** Live read — the operator can leave fusion mid-turn. */
  resolveRunMode: () => ResolvedRunMode;
  /**
   * The model a llama.cpp server that is not this agent's own serves
   * (`GET /props`, ATO-1562), or null for any other leg and when the
   * server does not say. Absent (tests, embedders): labels as before.
   */
  servedModelOf?: (providerId: string) => Promise<string | null>;
  /** Does the worker leg keep KV-cache affinity per slot? */
  workerSupportsSlotAffinity: (providerId: string) => boolean;
  /** Desktop engine policy, independent of transport-level slot affinity. */
  isLocalWorker?: (providerId: string) => boolean;
  /** The fallback seam's `prepareLink`: warm the local backend once. */
  warmWorkerBackend: (providerId: string) => Promise<void>;
  /** Budget for the rendered result block. */
  outputCharCap: number;
  logger: StructuredLogger;
  /**
   * The operator's request behind the turn now running on `sessionId`
   * (the orchestrator's session), quoted into every worker brief. The
   * runtime records it when the turn starts; absent, the briefs carry
   * only the orchestrator's instructions, as they did before.
   */
  resolveOriginalRequest?: (sessionId: string) => string | undefined;
  /**
   * Runs a contract's `checks` (`verify.run` specs) after the fan-out —
   * the verify tool family's `runChecks`, wired by the runtime. Absent,
   * declared checks are reported as not run; they are never assumed to
   * have passed.
   */
  runChecks?: ContractCheckRunner;
  /**
   * Pricing for the worker model on the worker leg, when any is known
   * (`resolveModelPricingFor`). Present, the status table header states
   * the fan-out's spend; a local leg resolves to nothing.
   */
  resolveWorkerPricing?: (
    providerId: string,
    modelId: string,
  ) => WorkerPricing | undefined;
  /**
   * The local leg's measured generation speed
   * (`LlamaServerClient.measuredTokensPerSecond`), read per fan-out so a
   * worker's time limit follows the machine's current load. Only
   * consulted for a slot-affine (local) leg; `null` before any
   * completion has been measured.
   */
  localTokensPerSecond?: () => number | null;
  /**
   * The per-turn caps' state (ATO-947), reset by the runtime at each
   * fusion turn's start. Absent, the tool keeps its own (whose clock
   * starts at the first fan-out). Only consulted when a cap is set.
   */
  turnBudget?: FusionTurnBudget;
  /** The orchestrator's priced spend so far this turn (`TurnUsageMeter.peekCostUsd`). */
  orchestratorTurnSpendUsd?: (sessionId: string) => number | undefined;
  /**
   * Where each run is checkpointed after every task and wave, and where
   * `resume` reads an unfinished one from (ATO-617). Absent: nothing is
   * written and `resume` is refused.
   */
  runCheckpoints?: FusionRunStore;
  /**
   * Where every finished worker task leaves one line of counts and
   * labels (ATO-949), the planner's memory of what works on this
   * machine. Absent: nothing is logged.
   */
  outcomeLog?: Pick<FusionOutcomeLog, "append">;
  /**
   * The agent's own state directory (`config.paths.stateDir`, usually
   * `~/.atomic-agent`). A fan-out whose write scope lies inside it is
   * refused before the operator is asked (ATO-1267): workers have no
   * business there, and one yes would cover every file the agent keeps
   * for itself. Absent (tests, embedders), no such check.
   */
  agentStateDir?: string;
  /**
   * The subagent profiles a task may name (ATO-566), loaded for the
   * folder the fan-out runs in: built-ins, the user's, plugins' and the
   * project's trusted ones. Absent (tests, embedders), the built-ins.
   */
  resolveAgentProfiles?: (workingDir: string) => AgentProfileSet;
  /**
   * The calling session's metadata, where its depth stamp lives
   * (ATO-1740), as `subagent.run` takes it. Absent, or no answer for the
   * id: depth 0, except that a worker id is always at least depth 1
   * (`callerDepth`).
   */
  readSessionMetadata?: (sessionId: string) => Record<string, unknown> | undefined;
  /**
   * Whether a person can be asked on `sessionId` now (ATO-2816): with
   * auto-place on and no cloud target set, a task that will not fit is
   * then handed to the orchestrator as a question for them. Absent, or
   * false: nobody to ask, the task stays local with a warning.
   */
  canAskOperator?: (sessionId: string) => boolean;
}

// Moved to `fanout-approval.ts` (ATO-2446), shared with `subagent.run`;
// re-exported for the old imports.
export {
  describeFanoutPreview,
  fanoutQuietUnderLevel,
  scopeInsideStateDir,
} from "./fanout-approval.js";

function error(
  output: string,
  details: Record<string, unknown> = {},
): CompressedToolResult {
  return compressToolResult({
    tool: FUSION_DELEGATE_TOOL,
    status: "error",
    output: (details.reason === "DIRECT_ONLY" ? "[Fusion/VETO] " :
      details.reason === "fan-out-denied" ? "[Fusion/DENIED] " : "") + output,
    details,
  });
}

/**
 * `fusion.delegate` — the orchestrator's fan-out.
 *
 * In fusion mode the active (cloud) model plans and this tool spends
 * the local ones: each task becomes an ephemeral worker session running
 * a turn pinned to the llama-server leg, several at a time, and the
 * orchestrator gets every reply back in one result. Cloud tokens pay
 * for the thinking, local tokens for the bulk.
 *
 * Three refusals, in order, all before any work starts:
 *
 *  1. **Not from inside a worker.** One level of fan-out keeps the cost
 *     model legible and the process bounded. The caller's depth comes
 *     from its session data (`callerDepth`, ATO-1740): any session at
 *     depth 1 or more is refused, and a worker id counts as depth 1 even
 *     with a broken stamp. `worker-tool-policy.ts` already hides the
 *     descriptor from a worker's catalog; this is the hard stop for a
 *     model that emits the name anyway.
 *  2. **Only while fusion is effective.** The mode is re-read live, not
 *     captured at boot: an operator who switches the active provider in
 *     Manage → LLM leaves fusion on the next read (§"Run modes"), and a
 *     tool that kept fanning out would be spending on a leg the operator
 *     just walked away from.
 *  3. **Only on valid args.** See `parseDelegateArgs`: the refusal
 *     names every problem of the call at once, so a slow local
 *     orchestrator regenerates once, not once per field.
 *
 * Once the call runs, its status summarises its tasks
 * (`details.outcome`): `ok` while any task delivered anything — partial
 * results are the whole value of a fan-out, and an orchestrator handed
 * a bare error learns nothing about which parts survived — and `error`
 * when none did: every task failed, was cancelled, never got a first
 * token, or ran out of time before its first step (`deliveredNothing`).
 * Per-task status lives in the output and in `details.tasks` either way.
 *
 * **Width is the model's call.** `args.maxWorkers` is honoured as asked;
 * `llm.runMode.fusion.workers` only fills in for a call that named
 * nothing. The orchestrator is the one that knows how divisible this
 * particular job is, and the `### fusion` guidance block tells it what
 * the machine can serve, so an operator-set number in a config file is
 * the wrong place to decide. The bounds that remain are physical: the
 * task count, and the server's request slots on a slot-affine leg.
 */
export function buildFusionDelegateTool(
  input: FusionDelegateDeps,
): ToolDefinition {
  // One per tool, so per runtime: a local server wedged by one fan-out's
  // cut-off worker is still wedged for the next fan-out (ATO-917).
  const deps: FusionDelegateDeps = {
    ...input,
    localLegHealth: input.localLegHealth ?? new LocalLegHealth(),
  };
  const turnBudget = deps.turnBudget ?? new FusionTurnBudget();
  const mismatchesSaid = new SaidOnce();
  return {
    name: FUSION_DELEGATE_TOOL,
    description:
      "Delegate independent tasks. Local workers run one at a time across the engine. Cloud workers can run concurrently within `maxWorkers` and the configured cloud limit. A task that needs more room than the default can say so with `maxSteps` / `timeoutMs`; both are clamped to a multiple of the configured default and the result tells you when that happened. An optional `contract` (owners, provides, requires, checks) is prepended to every brief and checked after the fan-out. Give each `provides` entry a one-line `shape` (a signature, a return shape, what a field means): it is pasted into the brief of every worker that relies on it, and matching names is not matching meaning. For a function another task calls, also give an `example`: { call, expect, page? } — one small call (`PHYS.corners({x:0,y:0,w:2,h:2,a:0})`) and a JS condition over its result `r` (`r.length === 8 && 'w' in r[0]`); it is run once after the fan-out and a result that does not match fails the providing task. Browser code: set `page` to the HTML file that loads it (the call runs in that page's global scope); otherwise the provide's `in` file is loaded under node. A task may name a subagent `profile` (built-in: explore, review, research, all read-only; or one the user defined): the worker gets that profile's instructions and tool list. Args: { tasks: [{ id, instructions, title?, deliverable?, files?, maxSteps?, timeoutMs?, profile? }], maxWorkers?, contract? }. For mandatory reads use requiredReads: [{path, startLine?, endLine?}] with os.fs.read, omitting both bounds for a whole file. Optional evidenceInputs are pinned UTF-8 logs or text files for one file-only task (no shell), separate from outputs. Optional reportFiles is the subset of files assessed as documentation. Optional task workspaceName pins the active directory basename. outputRoot pins an existing direct child and requires that prefix on every output. localDelivery requests a single local continuation on verified partial progress. For file-only work, optional requiredOutputs is a subset of files for automatic continuation on incomplete delivery. Exclude inputs, external dependencies and protected operations. For a single non-repeatable operation declare files in one fresh relative folder named by operationId: operation.lock (exclusive JSON), operation.log (JSONL), result.json and exit_code.txt. Include operationId in each JSON record and matching final PASS/FAIL status in log and result, integer exit code last. On timeout only internal read-only recovery runs, never replay. For an explicitly requested local evidence plan use { evidencePlanId } alone. To continue a run cut off by a restart: { resume: runId, confirm?: [taskId] } and nothing else.",
    readonly: false,
    async run(rawArgs, ctx): Promise<CompressedToolResult> {
      const delegateStarted = performance.now();
      // By depth, not by the id's prefix (ATO-1740): a subagent's session
      // is a worker one level down whatever its id, and a worker id still
      // counts as depth 1 when its stamp is missing or broken.
      if (callerDepth(ctx.sessionId, deps.readSessionMetadata?.(ctx.sessionId)) >= 1) {
        return error(
          "fusion.delegate is not available to a worker: do the task you were given and report back in your reply.",
          { reason: "recursive-delegation" },
        );
      }
      const currentRequest = deps.resolveOriginalRequest?.(ctx.sessionId);
      if (directOnly(currentRequest)) return error("Direct answer requested. Do not retry delegation.", {reason:"DIRECT_ONLY"});
      const configured = deps.resolveRunMode();
      let mode = configured;
      const workerProviderId = mode.workerProviderId;
      if (mode.effective !== "fusion" || workerProviderId === null) {
        return error(
          `fusion.delegate needs run mode "fusion" with a local worker provider; the run mode is "${mode.effective}". Do the work yourself.`,
          { reason: "not-fusion", effective: mode.effective },
        );
      }
      // Like resume, the handle is the entire request. A model cannot create
      // grants, switch providers, attach tools or supply a replacement brief.
      if(rawArgs&&typeof rawArgs==="object"&&"evidencePlanId" in rawArgs){
        const id=rawArgs.evidencePlanId;
        if(typeof id!=="string"||!/^[a-f0-9-]{36}$/.test(id)||Object.keys(rawArgs).length!==1||
          !deps.agentStateDir||ctx.guest||ctx.incognito||mode.isolation==="worktree"||
          !currentRequest?.includes(id))
          return error("Explicit authorised evidence plan required.",{field:"evidencePlanId"});
        try{
          const {ReviewStore}=await import("./review-store.js");
          const {runReview}=await import("./review-phases.js");
          const {reviewChannels}=await import("./review-channels.js");
          const ledger=new ReviewStore(deps.agentStateDir,ctx.workingDir);
          const {plan}=ledger.snapshot(id);
          if(plan.session!==ctx.sessionId||!plan.role||plan.provider!==workerProviderId||plan.model!==mode.workerModel)
            return error("Mismatched plan session or local worker.",{field:"evidencePlanId"});
          const result=await runReview(ledger,id,reviewChannels(plan,mode,deps.escalationComplete),ctx.signal);
          const {delivery,facts}=ledger.view(id);
          return compressToolResult({tool:FUSION_DELEGATE_TOOL,status:result.state==="accepted"?"ok":"error",
            output:(result.state==="held" || result.state==="testing" ? "[Fusion/REVIEW] " : "")+"Evidence "+id+" · "+result.scope+" · "+result.state,
            details:{evidencePlanId:id,scope:result.scope,state:result.state,open:result.open,
              steps:result.steps,delivery,technicalChecks:facts.length,roleUsage:result.usage.roles}});
        }catch{
          return error("Evidence plan unavailable or busy. Check advisor evidence show before resuming.",{field:"evidencePlanId"});
        }
      }
      // A resume (ATO-617) replays the cut-off run's own arguments: the
      // finished tasks are reported from its checkpoint, the rest run.
      const resumeRequest = readResumeRequest(rawArgs);
      if (typeof resumeRequest === "string") {
        return error(`fusion.delegate: ${resumeRequest}`, { field: "resume" });
      }
      let resume: ResumePlan | undefined;
      let resumedFrom: ReturnType<FusionRunStore["load"]> = null;
      if (resumeRequest !== null) {
        resumedFrom = deps.runCheckpoints?.load(resumeRequest.runId) ?? null;
        if (resumedFrom === null || resumedFrom.sessionId !== ctx.sessionId) {
          return error(
            `fusion.delegate: there is no unfinished fusion run "${resumeRequest.runId}" in this session to resume. Plan the remaining work again instead.`,
            { reason: "resume-unknown", runId: resumeRequest.runId },
          );
        }
        if (deps.runCheckpoints!.isLive(resumedFrom)) {
          return error(
            `fusion.delegate: run "${resumeRequest.runId}" is still running; it cannot be resumed while it runs.`,
            { reason: "resume-live", runId: resumeRequest.runId },
          );
        }
        resume = planResume(resumedFrom, resumeRequest.confirm);
      }
      const delegateArgs = resumedFrom?.args ?? rawArgs;
      const parsed = parseDelegateArgs(delegateArgs);
      if (!parsed.ok) return error(parsed.error, { field: "tasks" });
      // The orchestrator's brief is a summary, and summaries were thin
      // enough that workers built the wrong thing or scavenged the disk
      // for the missing spec. Every worker also gets what was asked.
      // A resumed run keeps the request it was started for: this turn's
      // own message is the person's "continue", not the job.
      const originalRequest =
        resumedFrom?.originalRequest ??
        currentRequest;
      if (directOnly(originalRequest)) return error("Direct answer requested. Do not retry delegation.", {reason:"DIRECT_ONLY"});
      const reviewContext = configured.judge ? reviewerContext(originalRequest) : undefined;
      if(reviewContext && (originalRequest!.trim().length > ORIGINAL_REQUEST_CHAR_BUDGET ||
        reviewContext.chars > (configured.judge?.evidence?.instructionChars ?? ORIGINAL_REQUEST_CHAR_BUDGET)))
        return error("Request exceeds review context. Split it before delegating.",{reason:"REVIEW_CONTEXT_LIMIT"});
      // Defaults apply only to this shared, read-only fan-out. Never opt in to
      // output inspection, an external plan or an unconfigured provider.
      const canInfer = !!reviewContext && !!configured.judge && !configured.judge.evidence &&
        !!deps.escalationComplete && !ctx.guest && configured.isolation !== "worktree" &&
        !parsed.contract && parsed.tasks.every(t=>!t.files?.length && !t.evidenceInputs && !t.reportFiles && !t.listingPrerequisites && !protectedTask(t));
      const readPlan = verifyReadPlan(parsed.tasks, originalRequest, !!configured.judge?.evidence || canInfer, ctx.workingDir);
      const automatic = readPlan.ok && canInfer && parsed.tasks.some(t=>t.requiredReads?.length);
      if (automatic && configured.judge) {
        mode = {...configured,judge:{...configured.judge,evidence:{
          fileChars:20000,totalChars:80000,instructionChars:20000,maxOutputTokens:2400,recover:true
        }}};
      }
      if (!readPlan.ok) return error(readPlan.error, {field:"requiredReads",reason:"UNRESOLVED_READ"});
      for(const task of parsed.tasks){
        const issue=await checkRoot(ctx.workingDir,task);
        if(issue)return error(issue,{field:"tasks",taskId:task.id,reason:"OUTPUT_PATH_MISMATCH"});
      }
      const protectedRun=parsed.tasks.some(protectedTask);
      const inputPins=new Map<string,InputProof[]>();
      for(const task of parsed.tasks){
        if (task.requiredReads && (ctx.guest || !mode.judge?.evidence || !deps.escalationComplete || mode.isolation === "worktree"))
          return error("Required reads need an evidence Judge and a shared workspace", {field: "requiredReads"});
        if(task.listingPrerequisites && (ctx.guest || !mode.judge?.evidence || !deps.escalationComplete || mode.isolation==="worktree"))
          return error("Listing prerequisites require a guarded Judge and a shared workspace",{field:"listingPrerequisites"});
        if(!task.evidenceInputs && !task.reportFiles)continue;
        if(ctx.guest || !mode.judge?.evidence || !deps.escalationComplete || !deps.declaredInputs || protectedRun ||
            mode.isolation==="worktree" || (task.evidenceInputs && (parsed.tasks.length!==1 || parsed.contract || resumeRequest)))
          return error("Evidence requires a guarded Judge. Pinned inputs require a single, fresh file-only task.",{field:"tasks"});
      }
      if(protectedRun && (parsed.tasks.length!==1 || parsed.contract || mode.isolation==="worktree"))
        return error("Protected operation requires one standalone task without contract or worktree",{field:"tasks"});
      // What the run spent before the restart counts toward this turn's
      // cap: a resume is the same run, not a fresh allowance.
      if (resume !== undefined && resume.carriedSpendUsd > 0) {
        turnBudget.addWorkerSpend(ctx.sessionId, resume.carriedSpendUsd);
      }

      // Labels, never guesses: what a foreign llama.cpp server says it
      // serves (ATO-1562), else the resolver's pin when it has one, else
      // the provider id. Both legs are read from the same live `mode` the
      // fan-out is about to run on.
      const servedModel =
        deps.servedModelOf === undefined
          ? null
          : await deps.servedModelOf(workerProviderId).catch(() => null);
      const workerLabel = reconcileWorkerLabel(
        mode.workerModelPinned === true ? mode.workerModel : null,
        servedModel,
      );
      const workerModel = workerLabel.label ?? mode.workerModel ?? workerProviderId;
      // Said in the fan-out's result once per session and pair, not on
      // every fan-out; marked said only when a result carries it.
      const sayModelMismatch = (): string => {
        if (workerLabel.mismatch === undefined) return "";
        if (!mismatchesSaid.add(ctx.sessionId, workerLabel.mismatch)) return "";
        deps.logger.warn("fusion: the worker server serves another model than the one selected", {
          providerId: workerProviderId,
          selected: mode.workerModel,
          served: servedModel,
        });
        return `\n\n${workerLabel.mismatch}`;
      };
      // Models by role and node (ATO-943): where each task runs, decided
      // before anything starts. A model name outside the allowed list
      // refuses the call; without `roles` every task is on the worker
      // leg, as before.
      const workerLegRef = {
        providerId: workerProviderId,
        model: workerModel,
        ...(mode.workerTurnModel === undefined ? {} : { turnModel: mode.workerTurnModel }),
      };
      // Subagent profiles (ATO-566): applied before the legs are picked,
      // since a profile's model can set the task's role.
      const profiled = loadAndApplyTaskProfiles({
        tasks: parsed.tasks,
        workingDir: ctx.workingDir,
        resolveAgentProfiles: deps.resolveAgentProfiles,
        allowedModels: allowedModels(workerLegRef, mode.roles),
        logger: deps.logger,
        logPrefix: "fusion",
      });
      if (!profiled.ok) {
        return error(profiled.error, { field: "tasks", reason: "unknown-profile" });
      }
      if (profiled.tasks !== parsed.tasks) {
        parsed.tasks.splice(0, parsed.tasks.length, ...profiled.tasks);
      }
      const profileReports: AppliedProfileReport[] = profiled.applied;
      const modelProblem = unknownModels(parsed.tasks, workerLegRef, mode.roles);
      if (modelProblem !== undefined) {
        return error(modelProblem, { field: "tasks", reason: "unknown-model" });
      }
      const taskLegs = resolveTaskLegs(parsed.tasks, workerLegRef, mode.roles);
      // The legs other than the worker leg, one per provider and model
      // (one entry can serve two roles with a model each, roleModels).
      const roleLegs = new Map<string, TaskLeg>();
      for (const leg of taskLegs.values()) {
        if (!leg.isWorkerLeg && !roleLegs.has(legKey(leg))) {
          roleLegs.set(legKey(leg), leg);
        }
      }
      // Their providers, each once: two models on one entry share it.
      const roleProviderIds = [
        ...new Set([...roleLegs.values()].map((leg) => leg.providerId)),
      ];

      // The turn's caps (ATO-947). Unset — the default — and nothing
      // below changes: no check, no extra signal, no timer.
      const limits: TurnBudgetLimits = {
        ...(mode.turnBudgetUsd === undefined ? {} : { usd: mode.turnBudgetUsd }),
        ...(mode.turnTimeBudgetMs === undefined
          ? {}
          : { timeMs: mode.turnTimeBudgetMs }),
      };
      const capped = limits.usd !== undefined || limits.timeMs !== undefined;
      const autoReplan = mode.autoReplan ?? 0;
      const budgetStop = (): TurnBudgetStop | undefined =>
        capped
          ? turnBudget.check(
              ctx.sessionId,
              limits,
              deps.orchestratorTurnSpendUsd?.(ctx.sessionId) ?? 0,
            )
          : undefined;
      const reached = budgetStop();
      if (reached !== undefined) {
        return error(
          `fusion.delegate did not run: ${reached.message}. ${TURN_BUDGET_INSTRUCTION}`,
          {
            reason: "turn-budget",
            kind: reached.kind,
            spentUsd: reached.spentUsd,
            elapsedMs: reached.elapsedMs,
          },
        );
      }
      // The turn's memory of earlier rounds (ATO-1406). Only with the
      // runtime's per-turn state: the tool's own fallback has no turn
      // boundary, and counts carried across turns would refuse forever.
      const tracksTurn = deps.turnBudget !== undefined;
      if (tracksTurn) {
        const priorTrip = refusalFromTrips(
          turnBudget.trips(ctx.sessionId),
          workerProviderId,
          roleProviderIds,
        );
        if (priorTrip !== undefined) {
          return error(
            `fusion.delegate did not run: earlier this turn ${describeTrip(priorTrip)}. Running the workers again would fail the same way. ${FAILURE_BREAKER_INSTRUCTION}`,
            {
              reason: "failure-breaker",
              blocker: priorTrip.blocker,
              signature: priorTrip.signature,
            },
          );
        }
        const countLimits: TurnCountLimits = {
          ...(mode.maxRoundsPerTurn === undefined
            ? {}
            : { rounds: mode.maxRoundsPerTurn }),
          ...(mode.maxTasksPerTurn === undefined
            ? {}
            : { tasks: mode.maxTasksPerTurn }),
        };
        const countStop = turnBudget.checkCounts(
          ctx.sessionId,
          countLimits,
          parsed.tasks.length,
        );
        if (countStop !== undefined) {
          return error(
            `fusion.delegate did not run: ${countStop.message}. ${TURN_COUNT_INSTRUCTION}`,
            { reason: "turn-count", kind: countStop.kind },
          );
        }
      }

      // Before the pool is measured: warming replays the probes a cloud
      // boot deferred, and it is the `/props` round trip inside it that
      // resizes the slot pool from 1 to the daemon's real `--parallel`.
      // Reading `poolSize()` first would cap every fan-out at one worker
      // on a freshly booted cloud-active runtime.
      try {
        await deps.warmWorkerBackend(workerProviderId);
      } catch (err) {
        // Non-fatal: the completion itself will fail loudly a moment
        // later if the backend is really down, and that failure lands on
        // the task row instead of taking the whole call with it.
        deps.logger.warn("fusion: warming the worker backend failed", {
          providerId: workerProviderId,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      for (const providerId of roleProviderIds) {
        try {
          await deps.warmWorkerBackend(providerId);
        } catch (err) {
          deps.logger.warn("fusion: warming a role model's backend failed", {
            providerId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // Resolve once for each selected provider in this call. No model-name heuristics.
      const destinations = new Map<string, boolean>();
      const serial = (provider: string): boolean => {
        if (!destinations.has(provider)) {
          destinations.set(provider, deps.isLocalWorker?.(provider) === true);
        }
        return destinations.get(provider)!;
      };
      const slotAffine = deps.workerSupportsSlotAffinity(workerProviderId);
      const poolSize = slotAffine
        ? Math.max(1, deps.slotManager.poolSize())
        : Number.POSITIVE_INFINITY;
      // maxWorkers sets a call-wide ceiling. Local admission is applied
      // after placement so a local primary never throttles cloud roles.
      const requested =
        parsed.maxWorkers ??
        (slotAffine && !deps.isLocalWorker ? (mode.workersPinned ? mode.workers : 1) : mode.workers);
      // Tasks a role model takes (ATO-943) are not this leg's to queue.
      const legTaskCount =
        roleLegs.size === 0
          ? parsed.tasks.length
          : parsed.tasks.filter((t) => taskLegs.get(t.id)?.isWorkerLeg !== false)
              .length;
      const cloudCap = mode.cloudWorkers ?? DEFAULT_FUSION_CLOUD_WORKERS;
      const primaryWidth = Math.max(
        1, Math.min(requested, legTaskCount, serial(workerProviderId) ? 1 : slotAffine ? poolSize : cloudCap),
      );

      const orchestratorModel =
        mode.orchestratorModel ??
        mode.orchestratorProviderId ??
        mode.primaryProviderId;

      // The orchestrator claims its own call before the workers start
      // talking. Everything between this line and the closing one below
      // is worker work on the local leg; this is the runtime's only
      // honest, zero-cost place to say so — the parent turn's other
      // steps are served through the fallback chain and may not have run
      // on `orchestratorModel` at all, so they are deliberately left
      // unlabelled rather than attributed on a guess.
      deps.emitEvent(ctx.sessionId, {
        type: "fusion_worker",
        taskId: FUSION_DELEGATE_TOOL,
        title: `${parsed.tasks.length} task${parsed.tasks.length === 1 ? "" : "s"}`,
        phase: "tool",
        role: "orchestrator",
        model: orchestratorModel,
        tool: FUSION_DELEGATE_TOOL,
      });

      // A local worker's time limit is sized from the machine's measured
      // speed (F19); a cloud leg has no such measurement and keeps the
      // configured ceiling.
      const localTokensPerSecond = Number.isFinite(poolSize) || serial(workerProviderId)
        ? (deps.localTokensPerSecond?.() ?? null)
        : null;
      const localBudgetMsFor = (t: Pick<DelegateTask, "timeoutMs">): number =>
        Math.max(
          clampTaskBudget(t.timeoutMs, mode.workerTimeoutMs).value,
          localTaskBudgetFloorMs(mode.workerTimeoutMs),
        );
      // Local or cloud (ATO-2816): with `autoPlace` on, a task that will
      // not fit its local limit moves to the configured target, within
      // what is left of the turn's spend cap. Off: returns at once.
      const earlyWaves = planWaves(parsed.tasks.map(t=>t.id),parsed.contract);
      const serialWave = new Map(earlyWaves.waves.flatMap((w,k)=>w.map(id=>[id,k] as const)));
      const placed = applyAutoPlace({
        ...(serial(workerProviderId) ? {serialWave} : {}),
        autoPlace: mode.autoPlace,
        tasks: parsed.tasks,
        taskLegs,
        tokensPerSecond: localTokensPerSecond,
        concurrency: primaryWidth,
        budgetMsFor: localBudgetMsFor,
        budgetLeftUsd:
          limits.usd === undefined
            ? null
            : Math.max(
                0,
                limits.usd -
                  turnBudget.spentUsd(
                    ctx.sessionId,
                    deps.orchestratorTurnSpendUsd?.(ctx.sessionId) ?? 0,
                  ),
              ),
        localLegStuck:
          slotAffine && deps.localLegHealth?.isSuspect(workerProviderId) === true,
        canAsk: deps.canAskOperator?.(ctx.sessionId) ?? false,
        pricingFor: (providerId, model) =>
          deps.resolveWorkerPricing?.(providerId, model),
      });
      if (placed.movedTo !== null && !roleLegs.has(legKey(placed.movedTo))) {
        roleLegs.set(legKey(placed.movedTo), placed.movedTo);
        if (!roleProviderIds.includes(placed.movedTo.providerId)) {
          roleProviderIds.push(placed.movedTo.providerId);
          try {
            await deps.warmWorkerBackend(placed.movedTo.providerId);
          } catch (err) {
            deps.logger.warn("fusion: warming the auto-place target's backend failed", {
              providerId: placed.movedTo.providerId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
      // Count all assigned tasks after automatic placement. Different cloud
      // providers share one quota. The desktop shares a single local lane
      // even across different providers. Standalone embedders without the
      // desktop policy retain the slot-based scheduling of their own pool.
      const routeFor = (provider: string): WorkerRoute =>
        serial(provider) ? LOCAL_ROUTE : deps.workerSupportsSlotAffinity(provider)
          ? { pool: "local:" + provider, limit: provider === workerProviderId ? poolSize : 1 }
          : { pool: "cloud", limit: cloudCap };
      const routes = parsed.tasks.map((task) =>
        routeFor(taskLegs.get(task.id)?.providerId ?? workerProviderId),
      );
      const wanted = Math.min(requested, parsed.tasks.length);
      const control = mode.control;
      const maxWorkers = workerWidth(Math.min(requested, control?.total ?? requested), routes);
      const workerGate = new WorkerGate(maxWorkers, control?.total);
      const localJudge = !!mode.judge && serial(mode.judge.providerId);
      const reviewGate = new ReviewPool(localJudge ? 1 : control?.judges ?? 1, localJudge ? "local" : "review:judge");
      const localAdvice = new ReviewPool(1,"local");
      const adviceGate = new ReviewPool(control?.advisors ?? 1, "review:advisor");
      const switches: SwitchEvent[] = [];
      const depleted = new Map<string, SwitchReason>();
      const [origin, ...reserves] = control?.standby ?? [];
      const eligible = new Set(parsed.tasks.filter(task =>
        !ctx.guest && !resume && origin && !serial(origin) &&
        acceptsStandby(task,protectedRun) && taskLegs.get(task.id)?.providerId === origin &&
        mode.roles?.byRole.build?.providerId === origin).map(t=>t.id));
      const alternatives: TaskLeg[] = [];
      // Only a configured role or the default worker may serve as a reserve.
      // Reuse role resolution to enforce the local-model and pin rules.
      const sample = parsed.tasks.find(t=>eligible.has(t.id));
      if (sample) {
        for (const id of reserves) {
          const leg = resolveTaskLegs([{...sample, model:id}], workerLegRef, mode.roles).get(sample.id);
          if (!leg || leg.providerId !== id || leg.note ||
              (serial(id) && id !== workerProviderId)) break;
          alternatives.push({...leg, role:"build"});
        }
      }
      const accepting = new Set(alternatives.length ? [origin, ...alternatives.map(v=>v.providerId)] : []);
      const servedOnce = new Set<string>();
      const cloudCapIsBinding = maxWorkers < wanted && routes.every(r => r.pool === "cloud");
      const localCount = routes.filter(r => r.pool === "local").length;
      const poolIsBinding = slotAffine && wanted > poolSize &&
        routes.every(r => r.pool === "local:" + workerProviderId);

      // Will each task's stated output fit its time limit at that speed
      // (ATO-1363)? Advisory only: every task is dispatched. One over its
      // limit gets a warning on its row; one no allowed limit could hold
      // also gets a note to the planner in the result. Without a measured
      // speed, or without estimates, nothing happens.
      const fit = checkWorkerFit({
        tasks: parsed.tasks.filter(
          (t) => taskLegs.get(t.id)?.isWorkerLeg !== false,
        ),
        tokensPerSecond: localTokensPerSecond,
        concurrency: Math.min(maxWorkers, poolSize),
        budgetMsFor: localBudgetMsFor,
        maxBudgetMs: mode.workerTimeoutMs * WORKER_BUDGET_CEILING_FACTOR,
      });
      // One question for the whole fan-out, asked before a single worker
      // starts (`askFanoutWrite`, shared with `subagent.run`, ATO-2446). A
      // worker has no operator to ask: that is what made the mode unusable
      // below full trust, with every write refused and the orchestrator
      // left as the only party able to act. So the operator is asked here,
      // once, with the task list and the directories in front of them; the
      // answer stands for the turn while later fan-outs stay inside them.
      // Never into the agent's own state directory (ATO-1267).
      //
      // The quiet branch (ATO-1689) is not taken when the question covers
      // more than writes: a contract's checks and provide examples run
      // commands with no gate of their own.
      const asked = await askFanoutWrite({
        tool: FUSION_DELEGATE_TOOL,
        sessionId: ctx.sessionId,
        turnId: ctx.turnId,
        tasks: parsed.tasks,
        workingDir: ctx.workingDir,
        agentStateDir: deps.agentStateDir,
        approvals: deps.approvals,
        approvalRequired: deps.approvalRequired,
        signal: ctx.signal,
        renewDeclinedOnYes: true,
        allowQuiet:
          parsed.contract === undefined ||
          checksWithExamples(parsed.contract).length === 0,
        reason: (scope, quiet) =>
          quiet
            ? `${parsed.tasks.length} task${parsed.tasks.length === 1 ? "" : "s"} to ${maxWorkers} worker${maxWorkers === 1 ? "" : "s"} writing in ${scope.join(", ")}`
            : `${parsed.tasks.length} task${parsed.tasks.length === 1 ? "" : "s"} to ${maxWorkers} worker${maxWorkers === 1 ? "" : "s"} on ${workerModel}${
                roleLegs.size === 0
                  ? ""
                  : ` and ${[...roleLegs.values()].map((l) => l.model).join(", ")}`
              }${tracksTurn ? describeTurnCounts(turnBudget.counts(ctx.sessionId), parsed.tasks.length, mode) : ""}`,
      });
      if (!asked.ok) {
        if (asked.kind === "agent-state-dir") {
          return error(
            `fusion.delegate did not run: the tasks would write in the agent's own state directory (${asked.intoState.join(", ")}). ` +
              "Workers cannot write there. Name a project directory for the work instead; " +
              "if the user really wants a change to the agent's own files, tell them, since only they can make it.",
            { reason: "agent-state-dir", scope: asked.intoState },
          );
        }
        // The user's own no already says what happened and what to do,
        // and so does a repeat of one they declined earlier in the turn.
        if (asked.byUser) {
          return error(asked.message, {
            reason: "fan-out-denied",
            deniedByUser: true,
          });
        }
        return error(`the fan-out was not approved: ${asked.message}`, {
          reason: "fan-out-denied",
        });
      }
      for(const t of parsed.tasks)if(t.evidenceInputs){
        try {inputPins.set(t.id,await pinInputs(ctx.workingDir,t.evidenceInputs));}
        catch{return error("Evidence missing, unsafe, too large or invalid UTF-8",{field:"evidenceInputs",taskId:t.id});}
      }
      const writeScope = asked.writeScope;
      const workersHoldScope = asked.workersHoldScope;
      // A quiet fan-out's workers hold no scope; a command they are
      // refused is noted, so the next fan-out of the turn asks.
      const quietWorkerOptions = workersHoldScope
        ? {}
        : {
            scopeApproved: false,
            approvalRefusal: {
              general: FUSION_WORKER_APPROVAL_REFUSED,
              reasonFor: (request: { category: ApprovalCategory }) => {
                const operatorOnly = workerRefusalFor(request);
                if (operatorOnly !== undefined) return operatorOnly;
                // What the fan-out's yes would have covered in the folder
                // and a level 2 or 3 chat asks about: commands, and moving
                // a file to the Trash.
                if (
                  request.category === "shell" ||
                  request.category === "script" ||
                  request.category === "fs_trash"
                ) {
                  deps.approvals.fanoutScopes?.noteCommandRefused(ctx.sessionId);
                  return FUSION_WORKER_COMMAND_NOT_ASKED_REFUSED;
                }
                return undefined;
              },
            },
          };

      // The reply cap the local pool was divided by (`workerSlotFootprint`
      // sizes each worker's reply at `workerReplyAllowance`, not at the raw
      // `completionMaxTokens`). A cap above that allowance is sent as the
      // workers' own, so no worker can write past its share of the shared
      // context; an operator's `workerMaxOutputTokens` still wins, a cap
      // at or below the allowance changes nothing, and a cloud leg (no
      // pool, `poolSize` infinite) is never capped here.
      const localReplyCap = getConfig().localModels.completionMaxTokens;
      const workerMaxOutputTokens =
        mode.workerMaxOutputTokens ??
        (Number.isFinite(poolSize) &&
        localReplyCap > workerReplyAllowance(localReplyCap)
          ? workerReplyAllowance(localReplyCap)
          : undefined);

      // The order the contract imposes (F45): a task that requires what
      // a sibling provides runs in a later wave than that sibling, so it
      // is not sent to wait for a file that does not exist yet. Without
      // a contract, or without a satisfiable `requires`, the plan is one
      // wave holding every task — the fan-out as it always ran.
      const plan = earlyWaves;
      const dispatchPlan: ReturnType<typeof scheduleWave>[]=[];
      const routeId=(id:string)=>taskLegs.get(id)?.providerId ?? workerProviderId;
      const ordered = plan.dependencies.size > 0;
      // What the waves add to the contract's own warnings: a cycle, and
      // every provider that had not delivered when its dependent ran.
      // Each wave's block carries everything known so far; the result's
      // `contract:` line carries all of it.
      const waveWarnings: string[] =
        plan.cycle === undefined ? [] : [plan.cycle];

      // A cap reached mid-fan-out stops what is running and starts
      // nothing more; the rows say why.
      const workerPricing = deps.resolveWorkerPricing?.(
        workerProviderId,
        workerModel,
      );
      const budgetAbort = new AbortController();
      let stoppedBy: TurnBudgetStop | undefined;
      const stopForBudget = (stop: TurnBudgetStop): void => {
        if (stoppedBy !== undefined) return;
        stoppedBy = stop;
        budgetAbort.abort(new FusionBudgetStopError(stop));
      };
      const timeLeft = capped
        ? turnBudget.timeLeftMs(ctx.sessionId, limits)
        : undefined;
      const budgetTimer =
        timeLeft === undefined
          ? undefined
          : setTimeout(
              () => {
                const stop = budgetStop();
                if (stop !== undefined) stopForBudget(stop);
              },
              Math.max(0, timeLeft) + 50,
            );
      budgetTimer?.unref?.();
      const budgetOptionsFor = (pricing: WorkerPricing | undefined) =>
        capped
          ? {
              shouldStart: (): string | undefined => {
                const stop = stoppedBy ?? budgetStop();
                if (stop === undefined) return undefined;
                stopForBudget(stop);
                return stop.message;
              },
              onWorkerUsage: (
                _taskId: string,
                usage: Parameters<typeof estimateUsageCostUsd>[0],
              ): void => {
                if (pricing !== undefined) {
                  turnBudget.addWorkerSpend(
                    ctx.sessionId,
                    estimateUsageCostUsd(usage, pricing),
                  );
                }
                const stop = budgetStop();
                if (stop !== undefined) stopForBudget(stop);
              },
            }
          : {};
      // Escalation (ATO-942): only to the configured target, priced with
      // the same resolver as the workers, and counted in the turn's cap.
      const sideSwitches: SideSwitch[] = [];
      const alternate = mode.sideStandby;
      const alternatePricing = alternate && deps.resolveWorkerPricing?.(alternate.providerId,alternate.model);
      const reserve: SideReserve | undefined = alternate && !ctx.guest && !serial(alternate.providerId) &&
        (limits.usd === undefined || alternatePricing !== undefined) ? {
          ...alternate, pricing:alternatePricing,
          active:()=> !budgetStop() && !stoppedBy && !ctx.signal.aborted,
          notify:event=>{sideSwitches.push(event);},
        } : undefined;
      const escalationTarget = mode.escalation ?? null;
      const escalationPricing =
        escalationTarget === null
          ? undefined
          : deps.resolveWorkerPricing?.(
              escalationTarget.providerId,
              escalationTarget.model ?? escalationTarget.providerId,
            );
      let escalationSpendUsd = 0;
      const escalationOptions =
        escalationTarget === null || deps.escalationComplete === undefined
          ? {}
          : {
              escalation: {
                target: escalationTarget,
                ...(control?.advisorStandby && reserve ? {reserve} : {}),
                ...(deps.resolveWorkerPricing ? { resolvePricing: deps.resolveWorkerPricing } : {}),
                ...(escalationPricing === undefined
                  ? {}
                  : { pricing: escalationPricing }),
              },
              onEscalationSpend: (_taskId: string, usd: number): void => {
                escalationSpendUsd += usd;
                run?.addSpend(usd);
                turnBudget.addWorkerSpend(ctx.sessionId, usd);
                const stop = budgetStop();
                if (stop !== undefined) stopForBudget(stop);
              },
            };
      const runSignal = capped
        ? AbortSignal.any([ctx.signal, budgetAbort.signal])
        : ctx.signal;
      // Escalation and judge calls name the delegating session, so they
      // count in its spend readout like the workers' own calls (ATO-1388).
      const roleUsage=new RoleUsage(ctx.sessionId);
      const sideComplete: FusionDelegateDeps["escalationComplete"] =
        deps.escalationComplete === undefined
          ? undefined
          : roleUsage.side(call => deps.escalationComplete!({ ...call, sessionId: ctx.sessionId }),deps.resolveWorkerPricing);
      const actionTraces = new Map<string,JudgeTrace>();
      const v24 = !!mode.judge?.evidence && !!sideComplete;
      const onlyTask = parsed.tasks.length === 1 && !parsed.contract && !resumeRequest &&
        mode.isolation !== "worktree" && v24 ? parsed.tasks[0] : undefined;
      const rule = onlyTask && !receiptOnly(onlyTask) ? resultRule(onlyTask, originalRequest) : undefined;
      const proof = rule ? new ResultProof(rule, ctx.workingDir, ctx.incognito || ctx.guest ? undefined : deps.agentStateDir) : undefined;
      const workerDeps: FusionDelegateDeps = sideComplete === undefined ? {...deps, roleUsage} : {
        ...deps, roleUsage, escalationComplete: control ? call => adviceGate.use(call.signal, () => {
          if (budgetStop() || runSignal.aborted) throw Error("Advisor stopped by parent");
          if (serial(call.providerId)) {
            // An advisor must not queue behind its own worker.
            if (WorkerGate.hasLocalWorker) throw Error("Local slot in use. Advice skipped.");
            return localAdvice.use(call.signal,()=>sideComplete(call));
          }
          return sideComplete(call);
        }) : sideComplete,
        ...(proof ? {resultGate:(id:string) => id === onlyTask?.id ? proof.gate : undefined} : {}),
        ...(v24 ? {observeJudgeAction:(id,dir,leg,event,info) => {
          let trace = actionTraces.get(id);
          if (!trace) {
            const task=parsed.tasks.find(t=>t.id===id);
            trace = new JudgeTrace(mode.judge?.evidence?.maxActions,task?.files,task?.listingPrerequisites,id === onlyTask?.id ? proof : undefined);
            actionTraces.set(id, trace);
          }
          trace.observe(ctx.workingDir,dir,leg,event,info);
        }} : {}),
      };
      // The desktop renders the existing summary frame verbatim. Keep the
      // worker counter and controls separate from independent Judge activity.
      const notice = (id:string, line:string) => {
        if (!v24) return;
        deps.emitEvent(ctx.sessionId,{
          type:"fusion_worker",taskId:FUSION_DELEGATE_TOOL,title:id,role:"orchestrator",
          phase:"escalated",model:orchestratorModel,
          summary:("Judge V2.27 "+id+" "+line).replace(/[\x00-\x1f]/g," ").slice(0,440),
        });
      };

      // The judge's acceptance lists (ATO-944), built before any work so
      // every brief carries its own, read-only. Off: no list, no suffix.
      const judgeTarget = mode.judge ?? null;
      const judging =
        judgeTarget !== null && deps.escalationComplete !== undefined;
      const acceptance = new Map(
        judging
          ? parsed.tasks.map((t) => [
              t.id,
              buildAcceptanceChecklist(t, parsed.contract, v24),
            ])
          : [],
      );
      const acceptanceSuffix = judging
        ? (taskId: string): string | undefined => {
            const items = acceptance.get(taskId);
            return items === undefined || items.length === 0
              ? undefined
              : renderAcceptanceBlock(items);
          }
        : undefined;
      // The checkpoint (ATO-617): written after every task and wave, so a
      // run cut off by a crash or a quit can be resumed from where it was.
      const run: FusionRunRecorder | undefined = deps.runCheckpoints?.start({
        ...(resume === undefined ? {} : { runId: resume.runId }),
        sessionId: ctx.sessionId,
        workingDir: ctx.workingDir,
        ...(originalRequest === undefined ? {} : { originalRequest }),
        args: checkpointArgs(delegateArgs),
        tasks: parsed.tasks,
        waveCount: plan.waves.length,
        ...(resumedFrom === null ? {} : { resumedFrom }),
      });
      // Priced per leg: a role model's task is recorded at its own price.
      const checkpointOptionsFor = (
        pricing: typeof workerPricing,
      ): Pick<
        Parameters<typeof runWorkerTasks>[1],
        "onWorkerTool" | "onTaskFinished"
      > =>
        run === undefined
          ? {}
          : {
              onWorkerTool: (taskId: string, tool: string): void =>
                run.noteTool(taskId, tool),
              onTaskFinished: (result: WorkerTaskResult): void => {
                const costUsd =
                  pricing !== undefined && result.usage !== undefined
                    ? estimateUsageCostUsd(result.usage, pricing)
                    : 0;
                // A proposal is not an answer: its row is written once the
                // split closed (`expandWave`), its spend now. Under isolation
                // nothing has reached the folder yet: `runTasks` writes the
                // row after the merge.
                if (mode.isolation === "worktree" || awaitsExpansion(result)) {
                  run.addSpend(costUsd);
                } else {
                  run.recordTask(result, costUsd);
                }
              },
            };
      // One failure breaker per leg (ATO-1406): a run of identical
      // failures, or one blocker, stops new starts on that leg; workers
      // already running finish. Fed by every finished row, consulted
      // with the turn's caps before each task starts. A leg is the
      // provider entry AND the model it runs (legKey): two roles on one
      // shared entry with a model each are two legs, so one role's
      // broken model does not stop the other role's tasks.
      const breakers = new Map<string, FanoutFailureBreaker>();
      const breakerFor = (
        providerId: string,
        turnModel: string | undefined,
      ): FanoutFailureBreaker => {
        const key = legKey({
          providerId,
          ...(turnModel === undefined ? {} : { turnModel }),
        });
        let breaker = breakers.get(key);
        if (breaker === undefined) {
          breaker = new FanoutFailureBreaker(providerId);
          breakers.set(key, breaker);
        }
        return breaker;
      };
      const guardOptionsFor = (
        providerId: string,
        turnModel: string | undefined,
        pricing: WorkerPricing | undefined,
        model: string,
        tasks: readonly DelegateTask[],
      ): Pick<
        Parameters<typeof runWorkerTasks>[1],
        | "shouldStart"
        | "shouldStartTask"
        | "onWorkerUsage"
        | "onWorkerTool"
        | "onTaskFinished"
      > => {
        const budget: Pick<
          Parameters<typeof runWorkerTasks>[1],
          "shouldStart" | "onWorkerUsage"
        > = budgetOptionsFor(pricing);
        const checkpoint = checkpointOptionsFor(pricing);
        const breaker = breakerFor(providerId, turnModel);
        // The outcome log (ATO-949): one row per finished task, counts
        // and labels only. A split's proposal is not an outcome.
        const briefs = new Map(tasks.map((t) => [t.id, t]));
        const leg = deps.workerSupportsSlotAffinity(providerId)
          ? "local"
          : "cloud";
        const logOutcome = (result: WorkerTaskResult): void => {
          if (deps.outcomeLog === undefined || awaitsExpansion(result)) return;
          deps.outcomeLog.append(
            outcomeRowFor({
              result,
              task: briefs.get(result.id),
              leg,
              model,
              costUsd:
                pricing !== undefined && result.usage !== undefined
                  ? estimateUsageCostUsd(result.usage, pricing)
                  : null,
              at: Date.now(),
            }),
          );
        };
        return {
          ...budget,
          ...checkpoint,
          // The breaker only gates new tasks; the budget's own check
          // still governs escalations and cuts (ATO-1406).
          shouldStartTask: () => depleted.has(providerId) ? PAUSED : breaker.stopReason(),
          onTaskFinished: (result: WorkerTaskResult): void => {
            const cause = beforeWork(result);
            if (cause && accepting.has(providerId)) depleted.set(providerId,cause);
            breaker.observe(result);
            checkpoint.onTaskFinished?.(result);
            logOutcome(result);
            // What this leg really did, for the next plan (ATO-1583).
            const sample = awaitsExpansion(result)
              ? null
              : workerSpeedSample(result);
            if (sample !== null) {
              turnBudget.noteSpeed(
                ctx.sessionId,
                `${leg} ${cleanModelLabel(result.model ?? model)}`,
                sample,
              );
            }
          },
        };
      };
      // The task tree (ATO-940): off unless configured, and then the wave
      // runs and a judge's retry read proposals.
      const tree =
        mode.taskTree === undefined
          ? undefined
          : new TaskTreeState(mode.taskTree, workerModel);
      tree?.addRoots(parsed.tasks, parsed.contract);
      // A split's subtasks count on their root in the checkpoint (ATO-1320).
      if (tree !== undefined) run?.useParents((id) => tree.parentOf(id));
      // One of the orchestrator's own tasks whose worker proposed a split.
      const awaitsExpansion = (row: WorkerTaskResult): boolean =>
        tree !== undefined &&
        tree.depthOf(row.id) === 1 &&
        hasSplitProposal(row.reply);
      const canProposeSplit =
        tree === undefined
          ? undefined
          : (taskId: string): boolean => tree.canSplitAt(tree.depthOf(taskId));
      const waveSuffix =
        tree === undefined
          ? acceptanceSuffix
          : (taskId: string): string | undefined => {
              const parts = [
                acceptanceSuffix?.(taskId),
                canProposeSplit?.(taskId) === true
                  ? renderSplitInstructions(tree.nodesLeft)
                  : undefined,
              ].filter((part): part is string => part !== undefined);
              return parts.length === 0 ? undefined : parts.join("\n\n");
            };
      // Branch isolation (ATO-946): with `isolation: "worktree"` each run
      // of tasks (a wave, a judge's retry) gets a workspace per task and
      // is merged back before anything reads the folder. Off: unchanged.
      // Inside a wave the tasks are split across the role legs (ATO-943).
      // A resumed run still owes the merges it was cut off with.
      const merges: MergeTaskSuggestion[] = [...(resumedFrom?.merges ?? [])];
      const runTasks = async (
        tasks: readonly DelegateTask[],
        contract: DelegateContract | undefined,
        briefSuffix: ((taskId: string) => string | undefined) | undefined,
        allowSplit = false,
      ): Promise<WorkerTaskResult[]> => {
        if(protectedRun || tasks.some(t=>t.evidenceInputs || t.repairOnly)) allowSplit=false;
        if (mode.isolation !== "worktree") {
          return runAcrossLegs(tasks, contract, briefSuffix, undefined, allowSplit);
        }
        const wave = await runIsolatedWave({
          realDir: ctx.workingDir,
          tasks,
          writeScope,
          inputs: contract?.inputs ?? [],
          run: (rebased, taskWorkspace) =>
            runAcrossLegs(rebased, contract, briefSuffix, taskWorkspace, allowSplit),
        });
        merges.push(...wave.merges);
        run?.recordMerges(wave.merges);
        for (const row of wave.results) {
          if (!awaitsExpansion(row)) run?.recordTask(row);
        }
        return wave.results;
      };
      const runOnLeg = (
        tasks: readonly DelegateTask[],
        contract: DelegateContract | undefined,
        briefSuffix: ((taskId: string) => string | undefined) | undefined,
        taskWorkspace:
          | ((
              taskId: string,
            ) => { workingDir: string; writeScope: readonly string[] } | undefined)
          | undefined,
        allowSplit: boolean,
      ): Promise<WorkerTaskResult[]> =>
        runWorkerTasks(
          // Workers run in the parent's folder in every model mode, so a
          // live folder switch reaches them too (#1121). Only cloud
          // workers inherit the parent's workspace.
          {
            ...workerDeps,
            workingDir: ctx.workingDir,
            // A cloud worker inherits the parent's workspace; a local one
            // gets its own folder's skills once the session left the
            // startup folder (ATO-1601).
            ...(workerInheritsWorkspace({
              modelMode: ctx.modelMode,
              sessionDir: ctx.workingDir,
              startupDir: deps.workingDir,
            })
              ? { inheritWorkspace: true }
              : {}),
          },
          {
            admission: () => workerGate.enter(routeFor(workerProviderId), runSignal),
            // The options every leg gets (ATO-2446, `worker-leg-options.ts`).
            ...coreWorkerOptions({
              parentSessionId: ctx.sessionId,
              tasks,
              maxWorkers: Math.min(maxWorkers, routeFor(workerProviderId).limit),
              // ATO-1560: the workers run on the model they are shown with.
              leg: {
                providerId: workerProviderId,
                workerModel,
                turnModel: mode.workerTurnModel,
              },
              localLeg: Number.isFinite(poolSize),
              mode,
              workerMaxOutputTokens,
              originalRequest,
              writeScope,
              signal: runSignal,
            }),
            ...(contract === undefined ? {} : { contract }),
            // ATO-2440: the run's tool filter reaches every worker.
            ...(ctx.toolFilter === undefined ? {} : { parentToolFilter: ctx.toolFilter }),
            // ATO-1754: a task that asked for a role or model and landed
            // here says why on its `started` line.
            taskModelNote: (id) => taskLegs.get(id)?.note,
            localTokensPerSecond,
            ...quietWorkerOptions,
            ...guardOptionsFor(
              workerProviderId,
              mode.workerTurnModel,
              workerPricing,
              workerModel,
              tasks,
            ),
            ...escalationOptions,
            ...(briefSuffix === undefined ? {} : { briefSuffix }),
            ...(workerPricing === undefined ? {} : { workerPricing }),
            ...(taskWorkspace === undefined ? {} : { taskWorkspace }),
            ...(allowSplit && canProposeSplit !== undefined
              ? { canProposeSplit }
              : {}),
          },
        );
      // A role model's leg (ATO-943): its own provider, label, price and
      // per-leg width, also subject to the delegate gate. A secondary
      // affine server has no measured capacity and runs serially. The
      // escalation target is dropped where it is this very model.
      const rolePricing = new Map(
        [...roleLegs.values()].map((leg) => [
          legKey(leg),
          deps.resolveWorkerPricing?.(leg.providerId, leg.model),
        ]),
      );
      const runOnRoleLeg = (
        leg: TaskLeg,
        tasks: readonly DelegateTask[],
        contract: DelegateContract | undefined,
        briefSuffix: ((taskId: string) => string | undefined) | undefined,
        taskWorkspace:
          | ((
              taskId: string,
            ) => { workingDir: string; writeScope: readonly string[] } | undefined)
          | undefined,
        allowSplit: boolean,
      ): Promise<WorkerTaskResult[]> => {
        const local = deps.workerSupportsSlotAffinity(leg.providerId);
        const pricing = rolePricing.get(legKey(leg));
        const roles = new Set(
          tasks.map((t) => taskLegs.get(t.id)?.role ?? "-"),
        );
        const onlyRole = roles.size === 1 ? [...roles][0] : "-";
        return runWorkerTasks(
          {
            ...workerDeps,
            workingDir: ctx.workingDir,
            // A cloud worker inherits the parent's workspace; a local one
            // gets its own folder's skills once the session left the
            // startup folder (ATO-1601).
            ...(workerInheritsWorkspace({
              modelMode: ctx.modelMode,
              sessionDir: ctx.workingDir,
              startupDir: deps.workingDir,
            })
              ? { inheritWorkspace: true }
              : {}),
          },
          {
            admission: () => workerGate.enter(routeFor(leg.providerId), runSignal),
            ...coreWorkerOptions({
              parentSessionId: ctx.sessionId,
              tasks,
              maxWorkers: Math.min(maxWorkers, serial(leg.providerId) ? 1 : local && leg.providerId === workerProviderId
                ? poolSize : legWorkerWidth(local, tasks.length, mode.cloudWorkers)),
              leg: {
                providerId: leg.providerId,
                workerModel:
                  onlyRole === "-" ? leg.model : `${leg.model} (${onlyRole})`,
                turnModel: leg.turnModel,
              },
              localLeg: local,
              mode,
              workerMaxOutputTokens: mode.workerMaxOutputTokens,
              originalRequest,
              writeScope,
              signal: runSignal,
            }),
            ...(contract === undefined ? {} : { contract }),
            // ATO-2440: the run's tool filter reaches every worker.
            ...(ctx.toolFilter === undefined ? {} : { parentToolFilter: ctx.toolFilter }),
            taskModelNote: (id) => taskLegs.get(id)?.note,
            localTokensPerSecond: null,
            ...quietWorkerOptions,
            ...guardOptionsFor(
              leg.providerId,
              leg.turnModel,
              pricing,
              leg.model,
              tasks,
            ),
            // Dropped only where the target is this leg's own model: a
            // second model on the same provider still escalates (ATO-1561).
            ...(escalationTarget?.providerId === leg.providerId &&
            (escalationTarget.model ?? escalationTarget.providerId) === leg.model
              ? {}
              : escalationOptions),
            ...(briefSuffix === undefined ? {} : { briefSuffix }),
            ...(pricing === undefined ? {} : { workerPricing: pricing }),
            ...(taskWorkspace === undefined ? {} : { taskWorkspace }),
            ...(allowSplit && canProposeSplit !== undefined
              ? { canProposeSplit }
              : {}),
          },
        );
      };
      // Every leg's share of a wave runs at once; rows come back in the
      // caller's task order. No role legs: exactly the old single call.
      const runAcrossLegs = async (
        tasks: readonly DelegateTask[],
        contract: DelegateContract | undefined,
        briefSuffix: ((taskId: string) => string | undefined) | undefined,
        taskWorkspace:
          | ((
              taskId: string,
            ) => { workingDir: string; writeScope: readonly string[] } | undefined)
          | undefined,
        allowSplit: boolean,
      ): Promise<WorkerTaskResult[]> => {
        if (roleLegs.size === 0 && !alternatives.length) {
          return runOnLeg(tasks, contract, briefSuffix, taskWorkspace, allowSplit);
        }
        const onWorkerLeg = tasks.filter(
          (t) => taskLegs.get(t.id)?.isWorkerLeg !== false,
        );
        const lanes: {first:number; launch:()=>Promise<WorkerTaskResult[]>}[]=[];
        if (onWorkerLeg.length) lanes.push({
          first:tasks.indexOf(onWorkerLeg[0]!),
          launch:()=>runOnLeg(onWorkerLeg,contract,briefSuffix,taskWorkspace,allowSplit),
        });
        for (const leg of roleLegs.values()) {
          const mine=tasks.filter(t=>{
            const own=taskLegs.get(t.id);
            return own?.isWorkerLeg===false && legKey(own)===legKey(leg);
          });
          if (mine.length) lanes.push({
            first:tasks.indexOf(mine[0]!),
            launch:()=>runOnRoleLeg(leg,mine,contract,briefSuffix,taskWorkspace,allowSplit),
          });
        }
        // Keep the legacy leg order when the wave has no usable estimates.
        if (dispatchPlan.at(-1)?.some(t=>t.tokens || t.typicalMs)) lanes.sort((a,b)=>a.first-b.first);
        const groups=await Promise.all(lanes.map(lane=>lane.launch()));
        const byId = new Map(groups.flat().map((r) => [r.id, r]));
        const orderedRows = tasks.flatMap(t => {
          const row = byId.get(t.id);
          return row ? [{task:t,row}] : [];
        });
        if (!alternatives.length) return orderedRows.map(v=>v.row);
        return Promise.all(orderedRows.map(async ({task,row}) => {
          if (!eligible.has(task.id) || servedOnce.has(task.id)) return row;
          servedOnce.add(task.id);
          const primary=taskLegs.get(task.id)!;
          const changed = await tryStandby({
            task, initial:row, primary, alternatives, depleted,
            timeout:task.timeoutMs ?? mode.workerTimeoutMs,
            stop:()=>runSignal.aborted || !!budgetStop() || !!stoppedBy,
            notify(event) {
              switches.push(event);
              deps.emitEvent(ctx.sessionId,{type:"fusion_worker",taskId:FUSION_DELEGATE_TOOL,
                title:task.id,role:"orchestrator",phase:"escalated",model:orchestratorModel,
                summary:"Fallback Build " + task.id + " | " + event.from + " -> " + event.to + " | " + event.cause});
            },
            async run(leg,remaining) {
              if (!rolePricing.has(legKey(leg))) rolePricing.set(legKey(leg),deps.resolveWorkerPricing?.(leg.providerId,leg.model));
              if (!leg.isWorkerLeg) roleLegs.set(legKey(leg),leg);
              taskLegs.set(task.id,leg);
              const batch=[{...task, timeoutMs:Math.max(1,remaining)}];
              const rows = leg.isWorkerLeg
                ? await runOnLeg(batch,contract,briefSuffix,taskWorkspace,false)
                : await runOnRoleLeg(leg,batch,contract,briefSuffix,taskWorkspace,false);
              return rows[0]!;
            },
          });
          if (changed !== row) run?.recordTask(changed);
          return changed;
        }));
      };
      // A proposal's children: run through the same runner (width, caps,
      // approval scope), then their own contract is checked before their
      // parent closes on them.
      const expandWave = async (
        tasks: readonly DelegateTask[],
        rows: WorkerTaskResult[],
      ): Promise<WorkerTaskResult[]> => {
        if (tree === undefined) return rows;
        const proposed = new Set(rows.filter(awaitsExpansion).map((r) => r.id));
        const expanded = await expandSplits(tasks, rows, {
              tree,
              workingDir: ctx.workingDir,
              ...(parsed.contract === undefined
                ? {}
                : { parentContract: parsed.contract }),
              workerMaxSteps: mode.workerMaxSteps,
              workerTimeoutMs: mode.workerTimeoutMs,
              runChildren: (children, childContract, suffix) => {
                // A split stays on the leg its parent ran on and is billed at.
                for (const child of children) {
                  const parentId = tree.parentOf(child.id);
                  const leg =
                    parentId === undefined ? undefined : taskLegs.get(parentId);
                  if (leg !== undefined) taskLegs.set(child.id, leg);
                }
                return runTasks(children, childContract, suffix, true);
              },
              evaluateChildren: async (rows, children, childContract) => {
                const provides = await inspectContractProvides(
                  childContract,
                  children,
                  ctx.workingDir,
                  { results: rows, signal: ctx.signal },
                );
                // A split's checks are the worker's own; under a quiet
                // fan-out nobody approved commands, so they are reported
                // as not run (ATO-1689).
                const checks = await runContractChecks(
                  checksWithExamples(childContract),
                  workersHoldScope ? deps.runChecks : undefined,
                  { workingDir: ctx.workingDir, signal: ctx.signal },
                );
                const failedChecks = checks.outcomes
                  .filter((o) => o.task === undefined && !o.ok)
                  .map((o) => o.detail);
                return {
                  rows: applyCheckOutcomes(
                    applyContractFindings(rows, provides.findings),
                    checks.outcomes,
                  ),
                  ...(failedChecks.length === 0 ? {} : { failedChecks }),
                };
              },
              mayStart: () =>
                !ctx.signal.aborted &&
                stoppedBy === undefined &&
                budgetStop() === undefined,
            });
        // The closed parents. One a stop cut short stays unsettled, so a
        // resume runs it again instead of reporting half a split.
        for (const row of expanded) {
          if (proposed.has(row.id) && (row.status === "ok" || !ctx.signal.aborted)) {
            run?.recordTask(row);
          }
        }
        return expanded;
      };

      const baseline = escalationTarget?.chain?.enabled || inputPins.size>0 || (v24 && protectedRun)
        ? await snapshot(ctx.workingDir, parsed.tasks.flatMap(t => t.files ?? [])) : undefined;
      let testedSnapshot: Awaited<ReturnType<typeof snapshot>> | undefined;
      let results: WorkerTaskResult[];
      try {
        // A resume starts with what finished before the restart, and with
        // the tasks that wait for the person's yes; neither runs here.
        const finished = new Map<string, WorkerTaskResult>(
          resume === undefined
            ? []
            : [...resume.carried, ...resume.needsConfirmation].map((r) => [
                r.id,
                r,
              ]),
        );
        // Workers are about to start: this round counts toward the
        // turn's caps (ATO-1406), with only the tasks it will run — a
        // resume's finished ones are not counted twice.
        if (tracksTurn) {
          turnBudget.noteRound(
            ctx.sessionId,
            parsed.tasks.filter((t) => !finished.has(t.id)).length,
          );
        }
        for (const [waveIndex, wave] of plan.waves.entries()) {
          waveWarnings.push(
            ...dependencyWarnings(wave, plan.dependencies, finished),
          );
          // Fresh each wave, not accumulated: the notes are recomputed
          // from everything finished so far, so appending them to the
          // running warning list would repeat every earlier wave.
          const contract = contractForWave(parsed.contract, [
            ...waveWarnings,
            ...completedWaveNotes(finished),
          ]);
          // With autoReplan on (ATO-941), a task whose provider did not
          // close is held for the replan rather than run against inputs
          // that are not there; its own dependents are held with it.
          const held =
            autoReplan > 0
              ? wave.filter((id) =>
                  !finished.has(id) &&
                  (plan.dependencies.get(id) ?? []).some((provider) => {
                    const done = finished.get(provider);
                    return (
                      done !== undefined &&
                      UNDELIVERED_STATUSES.has(done.status)
                    );
                  }),
                )
              : [];
          for (const id of held) {
            const task = parsed.tasks.find((t) => t.id === id)!;
            const waitingOn = (plan.dependencies.get(id) ?? []).filter(
              (provider) => {
                const done = finished.get(provider);
                return done !== undefined && UNDELIVERED_STATUSES.has(done.status);
              },
            );
            finished.set(
              id,
              notStartedResult(
                task,
                `held for the replan: it depends on ${waitingOn.join(", ")}, which did not close`,
              ),
            );
          }
          const waveTasks = parsed.tasks.filter(
            (t) =>
              wave.includes(t.id) &&
              !held.includes(t.id) &&
              !finished.has(t.id),
          );
          const estimates=scheduleWave(waveTasks, id=>routeId(id)+"|"+(taskLegs.get(id)?.model??""),
            finished,id=>serial(routeId(id)),localTokensPerSecond);
          dispatchPlan.push(estimates);
          const priority=new Map(estimates.map((v,i)=>[v.id,i]));
          waveTasks.sort((a,b)=>priority.get(a.id)!-priority.get(b.id)!);
          const waveResults = await expandWave(
            waveTasks,
            await runTasks(waveTasks, contract, waveSuffix, true),
          );
          for (const result of waveResults) finished.set(result.id, result);
          run?.recordWave(waveIndex + 1);
        }
        // In the caller's task order, whatever wave each ran in.
        results = parsed.tasks.flatMap((t) => {
          const result = finished.get(t.id);
          return result === undefined ? [] : [result];
        });
      } catch (err) {
        // `runWorkerTasks` is written not to throw; if it ever does, the
        // orchestrator still gets a readable result rather than a dead turn.
        // The checkpoint stays: what finished can still be resumed.
        run?.finish("interrupted");
        return error(
          `the fan-out failed: ${err instanceof Error ? err.message : String(err)}`,
          { reason: "fan-out-failed" },
        );
      } finally {
        if (budgetTimer !== undefined) clearTimeout(budgetTimer);
      }
      // Each task this call actually started is one attempt at it this
      // turn; the replan bound (ATO-941) is counted against these. A task
      // held or kept from starting has not been tried.
      if (autoReplan > 0) {
        // Rows carried from before a restart (ATO-617) were not run now.
        const carried = new Set(resume?.carried.map((r) => r.id) ?? []);
        for (const r of results) {
          if (!(r.error ?? "").startsWith("not started:") && !carried.has(r.id)) {
            turnBudget.noteAttempt(ctx.sessionId, r.id);
          }
        }
      }
      // What the failure breakers saw (ATO-1406): remembered for the
      // rest of the turn, so the next round on a broken leg is refused.
      const trips: BreakerTrip[] = [...breakers.values()]
        .map((b) => b.tripped())
        .filter((t): t is BreakerTrip => t !== undefined);
      // One trip per error per round: two legs stopping on the same
      // repeat are one round's evidence, not two.
      const seen = new Set<string>();
      for (const trip of trips) {
        if (seen.has(trip.signature)) continue;
        seen.add(trip.signature);
        turnBudget.noteTrip(ctx.sessionId, trip);
      }
      // Rows a cap cut short say so, so a cancelled worker is not read
      // as the operator's doing.
      const budgetStopped = stoppedBy as TurnBudgetStop | undefined;
      if (budgetStopped !== undefined && !ctx.signal.aborted) {
        results = results.map((r) =>
          r.status === "cancelled" && !r.error?.startsWith("not started:")
            ? {
                ...r,
                notes: [
                  ...(r.notes ?? []),
                  `stopped by the turn's cap: ${budgetStopped.message}`,
                ],
              }
            : r,
        );
      }

      // The contract's verdict, from the disk and the check runner, folded
      // into the rows BEFORE the head line counts them: a task whose
      // declared check failed is `failed` in the table the orchestrator
      // reads, not `ok` with a footnote.
      let contract: ContractReport | undefined;
      // Check outcomes in `contract.checks` order, for the judge.
      let checkOutcomes: readonly (ContractCheckOutcome | undefined)[] = [];
      // Folds the disk and the check runner into `rows`. Run once after
      // the waves and, for the tasks a judge sent back, once after their
      // retry — on the retried rows only, so nothing is applied twice.
      const evaluateContract = async (
        rows: WorkerTaskResult[],
        allRows: WorkerTaskResult[],
      ): Promise<WorkerTaskResult[]> => {
        if (parsed.contract === undefined) return rows;
        // `allRows` goes in so a task that never ran is not accused of
        // failing to provide: a cancelled fan-out leaves the disk empty
        // for reasons that are not the worker's.
        const provides = await inspectContractProvides(
          parsed.contract,
          parsed.tasks,
          ctx.workingDir,
          { results: allRows, signal: ctx.signal },
        );
        let out = applyContractFindings(rows, provides.findings);
        // The declared checks, then one call per provide `example`
        // (ATO-1362). Examples come last so the judge's indices into
        // `contract.checks` still land on the declared ones.
        const allChecks = checksWithExamples(parsed.contract);
        if (baseline && allChecks.length > 0) {
          testedSnapshot = await snapshot(ctx.workingDir,
            parsed.tasks.flatMap(t => outputsOf(t, allRows.find(r => t.id === r.id))));
        }
        const checks = await runContractChecks(
          allChecks,
          deps.runChecks,
          { workingDir: ctx.workingDir, signal: ctx.signal },
        );
        out = applyCheckOutcomes(out, checks.outcomes);
        checkOutcomes =
          checks.outcomes.length === allChecks.length
            ? checks.outcomes.slice(0, (parsed.contract.checks ?? []).length)
            : [];
        // What the call was run with despite the contract — a require
        // nobody provides, a provide nothing can check, a cycle in the
        // requires, a provider that had not delivered when its dependent
        // ran. The workers read it in their block; the orchestrator
        // reads it here, on the line and in the details.
        const warnings = [...(parsed.contract.warnings ?? []), ...waveWarnings];
        contract = {
          findings: provides.findings,
          ...(provides.providesSkipped === undefined
            ? {}
            : { providesSkipped: provides.providesSkipped }),
          checks: checks.outcomes,
          ...(checks.checksSkipped === undefined
            ? {}
            : { checksSkipped: checks.checksSkipped }),
          ...(warnings.length === 0 ? {} : { warnings }),
        };
        return out;
      };
      results = await evaluateContract(results, results);

      // The judge (ATO-944): a task closes on a green acceptance list, a
      // red list is re-run once with the findings, and a list still red
      // after that is a failed task, item by item. Its spend counts
      // toward the turn's cap.
      const history=new Map<string,JudgeVerdict[]>();
      const judgeAttempts=new Map<string,Attempt[]>();
      let judgeSpendUsd = 0;
      if (judging && judgeTarget !== null) {
        const judgePricing = deps.resolveWorkerPricing?.(
          judgeTarget.providerId,
          judgeTarget.model ?? judgeTarget.providerId,
        );
        const judgeable = (r: WorkerTaskResult): boolean =>
          (acceptance.get(r.id)?.length ?? 0) > 0 &&
          (r.status === "ok" ||
            (r.status === "failed" && (r.error ?? "").startsWith("checks:")));
        const judgeRows = async (
          rows: readonly WorkerTaskResult[],
        ): Promise<Map<string, JudgeVerdict>> => {
          const verdicts = new Map<string, JudgeVerdict>();
          const assess = async (row:WorkerTaskResult) => {
            if (!judgeable(row)) return;
            const task = parsed.tasks.find((t) => t.id === row.id)!;
            const stop = budgetStop();
            if (stop !== undefined || ctx.signal.aborted) {
              verdicts.set(row.id, {
                green: false,
                items: [],
                unverified:
                  stop === undefined
                    ? "the turn was cancelled"
                    : `not judged: ${stop.message}`,
                costUsd: null,
              });
              return;
            }
            const charge = (usd:number) => {
              judgeSpendUsd += usd;
              run?.addSpend(usd);
              turnBudget.addWorkerSpend(ctx.sessionId, usd);
            };
            let judgeStart=Date.now();
            const calls=judgeAttempts.get(row.id)??[];
            judgeAttempts.set(row.id,calls);
            const previous=calls.length;
            let actual: {providerId:string;model?:string|null} = judgeTarget;
            const record=(usage?:Attempt["usage"])=>{
              calls.push({id:row.id+"-judge-"+(calls.length+1),kind:"judge",provider:actual.providerId,
                model:actual.model??actual.providerId,steps:0,durationMs:Date.now()-judgeStart,
                status:"evidence requested",...(usage?{usage}:{})});
              judgeStart=Date.now();
            };
            let verdict = await judgeTask({
              onJudgeUsage:record,
              ...(proof && task.id === onlyTask?.id ? { resultProof:proof } : {}),
              ...(originalRequest ? {resultRequest:originalRequest} : {}),
              inputProofs:inputPins.get(task.id)??[],
              task,
              execution: actionTraces.get(row.id)?.snapshot(),
              trace: actionTraces.get(row.id)?.text() ?? "No tool trace available.",
              canRecover: () => budgetStop() === undefined && !ctx.signal.aborted,
              onCharge: charge,
              onRecover: () => notice(row.id,"INSUFFICIENT EVIDENCE — reviewing evidence (no worker retry)"),
              items: acceptance.get(row.id) ?? [],
              facts: {
                checkOutcomes,
                findings: contract?.findings ?? [],
              },
              reply: row.reply,
              contract: parsed.contract,
              workingDir: ctx.workingDir,
              target: judgeTarget,
              pricing: judgePricing,
              complete: async call => {
                actual=judgeTarget;
                const route=withReserve(sideComplete!,control?.judgeStandby ? reserve : undefined,
                  "judge",row.id,event=>{
                    record();
                    calls.at(-1)!.status="failed";
                    actual={providerId:event.to,model:event.model};
                  });
                try { return await route(call); }
                catch (error) { record(); throw error; }
              },
              signal: ctx.signal,
            });
            const delivery = proof?.delivery;
            if (delivery?.pending) {
              const published = row.status === "ok" && verdict.green && verdict.decision === "PASS" &&
                verdict.integrity === "MATCH" && verdict.execution?.resultCheck?.code === "MATCH" &&
                await delivery.publish(() => !runSignal.aborted && budgetStop() === undefined);
              verdict = { ...verdict, publication: published ? "published" : "held", corrected: delivery.corrected };
              if (!published && verdict.green) {
                verdict = { ...verdict, green:false, decision:"INSUFFICIENT_EVIDENCE", integrity:"UNVERIFIED",
                  technical:"INSUFFICIENT_EVIDENCE", unverified:"Publication held. Verify inputs and destination before retry.",
                  criteria:{...verdict.criteria, fact:"INSUFFICIENT_EVIDENCE"},
                  items:verdict.items.map(item => item.by !== "fact" ? item : {
                    ...item, pass:false, decision:"INSUFFICIENT_EVIDENCE", why:"Publication could not be verified",
                  }) };
              }
              notice(row.id, (published ? "Verified result published" : "Publication held") +
                (delivery.corrected ? " (numeric proposal corrected)" : ""));
            }
            if (!v24 && verdict.costUsd !== null && verdict.costUsd > 0) charge(verdict.costUsd);
            const reason = verdict.unverified ?? redItems(verdict).map(v => v.id+" "+v.why).join(", ");
            notice(row.id,verdict.unverified ?? ((verdict.decision ?? "UNVERIFIED")+(reason?" — "+reason:"")));
            if(v24 && verdict.technical) notice(row.id,"technical "+verdict.technical+" | documentation "+(verdict.criteria?.documentation??"n.d.")+
              " | procedure "+(verdict.criteria?.procedure??"n.d.")+" | integrity "+(verdict.integrity??"n.d."));
            if(previous!==calls.length) calls.at(-1)!.status=verdict.decision??verdict.unverified??(verdict.green?"PASS":"FAIL");
            verdicts.set(row.id, verdict);
          };
          const assessAll = async (row:WorkerTaskResult) => {
            if (!control || !judgeable(row)) return assess(row);
            try { await reviewGate.use(ctx.signal,()=>assess(row)); }
            catch(err) {
              if (!ctx.signal.aborted) throw err;
              verdicts.set(row.id,{green:false,items:[],unverified:"the turn was cancelled",costUsd:null});
            }
          };
          if (!control) {
            for (const row of rows) await assess(row);
          } else {
            await Promise.all(rows.map(assessAll));
            // Preserve input order for history and the optional retry wave.
            for (const row of rows) {
              const v = verdicts.get(row.id);
              if (v) { verdicts.delete(row.id); verdicts.set(row.id,v); }
            }
          }
          for(const [id,v] of verdicts) history.set(id,[...(history.get(id)??[]),v]);
          return verdicts;
        };
        const first = await judgeRows(results);
        const red = [...first].filter(
          ([id, v]) => !protectedRun && !v.green && v.publication !== "held" &&
            !parsed.tasks.find(t=>t.id===id)?.instructions.includes("[ATOMIC_NO_RETRY]") &&
            // A confirmed historical procedure violation cannot be undone by another worker.
            !v.items.some(i=>i.category==="procedure" && i.decision==="FAIL" && i.actionIds?.length) &&
            v.unverified === undefined && (!v24 || v.decision === "FAIL"),
        );
        const retryIds = new Set(
          budgetStop() === undefined && !ctx.signal.aborted
            ? red.map(([id]) => id)
            : [],
        );
        let second = new Map<string, JudgeVerdict>();
        if (retryIds.size > 0) {
          const findings = new Map(
            red.map(([id, verdict]) => [
              id,
              renderRetryFindings(acceptance.get(id) ?? [], verdict),
            ]),
          );
          // The retry keeps the right to split: a task judged red for being
          // too big would only fail again in one piece.
          for (const id of retryIds) {
            notice(id,"retry 1/1 — confirmed defect");
            // The original first action remains evidence even when a repair follows.
            actionTraces.get(id)?.retry();
          }
          const retryTasks = parsed.tasks.filter((t) => retryIds.has(t.id)).map(t=>{
            const v=first.get(t.id)!;
            if(!t.reportFiles || !v.items.some(i=>i.decision==="FAIL") ||
                v.items.some(i=>i.decision==="FAIL" && i.category!=="documentation"))return t;
            return {...t,repairOnly:t.reportFiles,files:t.reportFiles,requiredOutputs:t.reportFiles,
              instructions:"Only correct the cited documentary discrepancies. Use existing evidence. Preserve code and all prior logs. Do not execute commands. Original brief for reference only:\n"+t.instructions};
          });
          const retried = await expandWave(
            retryTasks,
            await runTasks(
              retryTasks,
              contractForWave(parsed.contract, [...waveWarnings]),
              (taskId) =>
                [waveSuffix?.(taskId), findings.get(taskId)]
                  .filter((part): part is string => part !== undefined)
                  .join("\n\n"),
              true,
            ),
          );
          const merged = results.map((r) => {
            const again = retried.find((x) => x.id === r.id);
            if (again === undefined) return r;
            // The first attempt's files stay changed in the folder: the
            // retry starts from them, so the card lists both (ATO-1700).
            const diffstats = sumDiffStats([r, again]);
            const updated = {...again,...(diffstats.length?{diffstats}:{}),
              ...(v24?{stepCount:r.stepCount+again.stepCount,durationMs:r.durationMs+again.durationMs,
                queueWaitMs:(r.queueWaitMs??0)+(again.queueWaitMs??0)}:{}),
              attempts:[...(r.attempts??[]),...(again.attempts??[])]};
            if(v24 && r.replacedInputs?.length) {
              // Preserve any real user-file warning across retry, even if the second run writes nothing.
              updated.replacedInputs=[...r.replacedInputs,...(again.replacedInputs??[])];
            }
            return baseline ? { ...updated,
              advisorPaths: [...new Set([...(r.advisorPaths ?? []), ...(again.advisorPaths ?? [])])],
              advisorUnknown: r.advisorUnknown || again.advisorUnknown,
            } : updated;
          });
          // The checkpoint keeps the same list (ATO-2488), or a resume
          // would report the retry's files alone.
          for (const r of merged) {
            if (retryIds.has(r.id)) run?.recordFiles(r.id, r.diffstats ?? []);
          }
          const evaluated = await evaluateContract(
            merged.filter((r) => retryIds.has(r.id)),
            merged,
          );
          results = merged.map(
            (r) => evaluated.find((x) => x.id === r.id) ?? r,
          );
          second = await judgeRows(results.filter((r) => retryIds.has(r.id)));
        }
        results = results.map((r) => {
          if (retryIds.has(r.id)) {
            const verdict = second.get(r.id);
            // A retry that did not come back judgeable (it failed or was
            // cancelled) keeps its own status; the first verdict stands
            // beside it.
            if (verdict !== undefined) return applyJudgeVerdict(r, verdict, true);
            const before = first.get(r.id)!;
            return {
              ...r,
              notes: [
                ...(r.notes ?? []),
                `judge: ${redItems(before).length} of ${before.items.length} acceptance items were not met before the retry; the retry ended ${r.status} and was not judged`,
              ],
            };
          }
          const verdict = first.get(r.id);
          return verdict === undefined ? r : applyJudgeVerdict(r, verdict, false);
        });
      }
      // Final disk after merges and any Judge retry. A green reply or a
      // previous check cannot override missing or stale verification.
      if (baseline && !results.some(r=>r.recovery)) {
        results = await gate(ctx.workingDir, parsed.tasks, results, baseline, testedSnapshot,
          contract, ctx.signal);
      }
      for(const [id,pins] of inputPins){
        let stable=false;
        try{ stable=JSON.stringify(pins)===JSON.stringify(await pinInputs(ctx.workingDir,pins.map(p=>p.path))); }catch{}
        if(!stable)results=results.map(row=>row.id!==id?row:{...row,status:"failed" as const,
          error:"Read-only input changed or unavailable",
          ...(row.advisorReport?{advisorReport:{...row.advisorReport,integrity:"UNVERIFIED" as const,
            verdict:"FAILED" as const,fileVerdict:"FAILED" as const,issues:[...row.advisorReport.issues,"Read-only input changed or unavailable"]}}:{})});
      }
      results=results.map(row=>{
        const attempts=[...(row.attempts??[]),...(judgeAttempts.get(row.id)??[])];
        if(!attempts.length) return row;
        const totals={buildAttempts:0,buildSteps:0,judgeMs:0,advisorMs:0,steps:0,workerMs:0,knownInput:0,knownOutput:0,knownCache:0,missingUsage:0};
        for(const a of attempts) {
          totals.steps+=a.steps;
          if(a.kind==="worker"){totals.buildAttempts++;totals.buildSteps+=a.steps;}
          if(a.kind==="judge")totals.judgeMs+=a.durationMs;
          if(a.kind==="advisor"||a.kind==="operate")totals.advisorMs+=a.durationMs;
          if(a.kind==="worker" || a.kind==="takeover") totals.workerMs+=a.durationMs;
          if(!a.usage && a.kind!=="recovery") totals.missingUsage++;
          totals.knownInput+=a.usage?.promptTokens??0;
          totals.knownOutput+=a.usage?.completionTokens??0;
          totals.knownCache+=a.usage?.cachedTokens??0;
        }
        if (v24 || attempts.some(a=>a.legs?.length)) for (const a of attempts) {
          if (a.kind==="recovery") continue;
          const items = a.legs?.length ? a.legs : [a];
          for (const part of items) {
            const phase = "phase" in part ? " "+part.phase : "";
            const incomplete = "missingUsage" in part && part.missingUsage ? " (partial)" : "";
            const usd = "costUsd" in part && part.costUsd != null ? "$"+part.costUsd.toFixed(5) : "n.d.";
            const u=part.usage;
            deps.emitEvent(ctx.sessionId,{type:"fusion_worker",taskId:FUSION_DELEGATE_TOOL,
              title:row.id,role:"orchestrator",phase:"escalated",model:orchestratorModel,
              summary:("Consumi V2.29 | "+row.id+" | "+a.kind+phase+" "+a.model+
                " | in "+(u?.promptTokens??"n.d.")+" cache "+(u?.cachedTokens??"n.d.")+
                " out "+(u?.completionTokens??"n.d.")+incomplete+" | "+part.durationMs+" ms | "+usd)
                .replace(/[\x00-\x1f]/g," ").slice(0,440)});
          }
        }
        if(v24 && totals.buildAttempts>1)notice(row.id,"Cumulative Build attempts "+totals.buildAttempts+
          " | Build steps "+totals.buildSteps+" | worker/takeover "+totals.workerMs+" ms | Judge "+totals.judgeMs+
          " ms | Advisor "+totals.advisorMs+" ms (overlap possible) | known input "+totals.knownInput+
          " cache "+totals.knownCache+" out "+totals.knownOutput+" | missing usage "+totals.missingUsage);
        const assessment = v24 && row.judge ? {
          documentation:row.judge.criteria?.documentation??"NOT_ASSESSED",
          technical:technicalStatus(row),
          procedure:row.judge.criteria?.procedure??"NOT_ASSESSED",
          integrity:row.advisorReport?.integrity??row.judge.integrity??"UNVERIFIED",
          judge:row.judge.decision??"INSUFFICIENT_EVIDENCE",
          judgeIntegrity:row.judge.integrity??"UNVERIFIED",
          scopeVerdict:row.advisorReport?.scope?.verdict??"NOT_ASSESSED",
          fileVerdict:row.advisorReport?.fileVerdict??"NOT_ASSESSED",
          ...(row.advisorReport?.operation?{operation:row.advisorReport.operation}:{}),
          disk:row.advisorReport?.verdict??"NOT_ASSESSED",
        } : undefined;
        const audit={attempts,totals,...(inputPins.has(row.id)?{inputProofs:inputPins.get(row.id)}:{}),...(row.delivery?{delivery:row.delivery}:{}),...(assessment?{assessment}:{}),judgeHistory:history.get(row.id)??[],
          ...(v24 && !row.judge?.execution && actionTraces.has(row.id)
            ? {actionEvidence:actionTraces.get(row.id)!.snapshot()}:{})};
        run?.recordAudit(row.id,audit);
        // Preserve the plain worker response contract. Audit data remains in the checkpoint.
        if(!protectedRun && !v24 && !judging && attempts.length===1 && row.status==="ok"){
          const {attempts:_attempts,...plain}=row;
          return plain;
        }
        return {...row,...audit};
      });
      const audited = results.filter(r => r.advisorReport);
      const label = "V2.29";
      const outcomeLabel = (r:WorkerTaskResult) => {
        if(r.recovery) return "TIMEOUT / "+r.recovery.decision+" / technical "+(r.recovery.technicalResult??"unknown");
        const disk=r.advisorReport?.verdict;
        const judged=r.judge?.decision;
        if(!v24)return disk;
        if (judged==="FAIL") return "FAIL";
        if (disk==="FAILED" && r.advisorReport?.files.some(f=>f.failed)) return "FAIL";
        if (judged==="INSUFFICIENT_EVIDENCE" || r.judge?.unverified && !judged) return "INSUFFICIENT EVIDENCE";
        if (disk==="FAILED") return "FAIL";
        if (judged==="PARTIAL" || disk==="PARTIAL" || r.status!=="ok" || !judged) return "PARTIAL";
        return "PASS";
      };
      const legacySummary = v24 ? "" : audited.map(r => r.id + " " + outcomeLabel(r)).join(", ").slice(0,360);
      if(v24) for (const r of audited) {
        const issues=r.advisorReport!.issues;
        if(issues.length) notice(r.id,"disk verification — "+issues.join(", "));
      }
      // Automatic replanning (ATO-941): what did not close, from the
      // facts above, with the attempts it has left. The planner's next
      // step is held to `fusion.delegate` by the loop while any task is
      // pending (`fusion-replan.ts`); exhausted tasks are to be reported.
      // A task waiting for the person's yes after a restart is theirs to
      // decide: held to `fusion.delegate`, the planner could only repeat
      // the commands the question exists to guard.
      const awaitingYes = new Set(
        resume?.needsConfirmation.map((r) => r.id) ?? [],
      );
      const replan =
        !protectedRun && !inputPins.size && autoReplan > 0 &&
        !parsed.tasks.some(t=>t.instructions.includes("[ATOMIC_NO_RETRY]")) &&
        stoppedBy === undefined &&
        trips.length === 0 &&
        !ctx.signal.aborted
          ? describeReplan(
              results.filter((r) => !awaitingYes.has(r.id) &&
                (!v24 || r.judge?.decision==="FAIL")),
              (id) => turnBudget.attempts(ctx.sessionId, id),
              autoReplan,
            )
          : undefined;
      const contractLine =
        contract === undefined ? undefined : renderContractLine(contract);
      // The run ended here. Stopped by the person or by a quit, its file
      // stays for a resume, and so it does while a task waits for the
      // person's yes: the confirm call resumes from it. Otherwise there
      // is nothing left to resume.
      run?.finish(
        ctx.signal.aborted || (resume?.needsConfirmation.length ?? 0) > 0
          ? "interrupted"
          : "complete",
      );
      const resumeNote =
        resume === undefined
          ? ""
          : `\n\nResumed run ${resume.runId}: ${resume.carried.length} task${resume.carried.length === 1 ? "" : "s"} reported from before the restart, ${resume.rerun.length} run again${
              resume.needsConfirmation.length === 0
                ? ""
                : `, ${resume.needsConfirmation.length} not run again until the person agrees (${resume.needsConfirmation.map((r) => r.id).join(", ")})`
            }.`;

      // The fit warnings ride their task's row (ATO-1363).
      if (fit.warnings.size > 0) {
        results = results.map((r) => {
          const warning = fit.warnings.get(r.id);
          return warning === undefined
            ? r
            : { ...r, notes: [...(r.notes ?? []), warning] };
        });
      }
      // The cost forecast beside the actual spend (ATO-1585), for every
      // task with an output estimate on a priced leg. Advisory only.
      const pricingFor = (taskId: string): WorkerPricing | undefined => {
        const leg = taskLegs.get(taskId);
        if (leg === undefined || leg.isWorkerLeg) return workerPricing;
        return rolePricing.get(legKey(leg));
      };
      const costEstimates: {
        id: string;
        estimateUsd: number;
        actualUsd: number | null;
      }[] = [];
      const taskById = new Map(parsed.tasks.map((t) => [t.id, t]));
      results = results.map((r) => {
        const task = taskById.get(r.id);
        const pricing = pricingFor(r.id);
        if (task === undefined || pricing === undefined) return r;
        const estimateUsd = estimateTaskCostUsd(
          {
            ...task,
            briefChars:
              task.instructions.length + (task.deliverable?.length ?? 0),
          },
          pricing,
        );
        if (estimateUsd === null) return r;
        const actualUsd =
          r.usage === undefined ? null : taskSpendUsd(r, pricing);
        costEstimates.push({ id: r.id, estimateUsd, actualUsd });
        return {
          ...r,
          notes: [
            ...(r.notes ?? []),
            describeCostEstimate(estimateUsd, actualUsd),
          ],
        };
      });
      const estimates = estimateRows(
        parsed.tasks,
        results,
        localTokensPerSecond,
        Math.min(maxWorkers, poolSize),
      );
      const estimateNote = renderEstimateBlock(estimates);
      // Critical path, total work and idle local slot time (ATO-1586).
      // Report only; tasks carried over from before a restart did not run
      // in this fan-out's clock.
      const carriedIds = new Set(resume?.carried.map((r) => r.id) ?? []);
      // Monotonic elapsed time through all waves, checks and verdicts.
      const wallMs = Math.ceil(performance.now() - delegateStarted);
      const current = results.filter((r) => !carriedIds.has(r.id));
      const timings = fanoutTimings(current);
      const timing = { wallMs, peakWorkers: workerGate.peakWorkers, maxWorkers, timings };
      const pathReport = fanoutPathReport({
        tasks: current,
        dependencies: plan.dependencies,
        wallMs,
        localSlots: localCount ? 1 : Number.isFinite(poolSize)
          ? Math.min(maxWorkers, poolSize)
          : null,
        isLocal: (id) => deps.isLocalWorker
          ? serial(taskLegs.get(id)?.providerId ?? workerProviderId)
          : taskLegs.get(id)?.isWorkerLeg !== false,
      });
      const pathNote = renderPathLine(pathReport);

      // Where each task ran (ATO-943): the model and role on the row, and
      // a note when it is not the worker leg or not where it asked to be.
      // Without roles and without a task naming a model, rows are as before.
      if (
        mode.roles !== undefined ||
        roleLegs.size > 0 ||
        mode.autoPlace !== undefined
      ) {
        results = results.map((r) => {
          const leg = taskLegs.get(r.id);
          if (leg === undefined) return r;
          const notes = [
            ...(leg.note === undefined ? [] : [leg.note]),
            ...(leg.isWorkerLeg
              ? []
              : [
                  `ran on ${leg.model}${leg.role === undefined ? "" : ` (role ${leg.role})`}`,
                ]),
          ];
          return {
            ...r,
            model: leg.model,
            ...(leg.role === undefined ? {} : { modelRole: leg.role }),
            ...(notes.length === 0 ? {} : { notes: [...(r.notes ?? []), ...notes] }),
          };
        });
      }
      let roleSpendUsd = 0;
      for (const [key, leg] of roleLegs) {
        const pricing = rolePricing.get(key);
        if (pricing === undefined) continue;
        roleSpendUsd += fanoutSpend(
          results.filter((r) => {
            const own = taskLegs.get(r.id);
            return own !== undefined && own.isWorkerLeg === false && legKey(own) === key;
          }),
          pricing,
          leg.providerId,
        ).usd;
      }

      // …and takes the turn back. One line, so the operator can see the
      // spend return to the cloud leg instead of guessing which of the
      // lines above was the last worker.
      const outcome = delegateOutcome(results);
      const review = v24 ? delegateReport(results, {
        runId: run?.runId, outcome, requested, limit: maxWorkers, peak: workerGate.peakWorkers,
        cloud: deps.isLocalWorker ? workerGate.peakFor("cloud") : undefined,
        local: deps.isLocalWorker ? workerGate.peakFor("local") : undefined,
        wallMs, queueMs: timings?.queuedMs ?? 0, slowestMs: timings?.slowest?.durationMs ?? 0,
        buildChanges: switches.length, reviewChanges: sideSwitches.length, contract,
      }, outcomeLabel, technicalStatus, deps.outputCharCap) : undefined;
      const okCount = results.filter((r) => r.status === "ok").length;
      deps.emitEvent(ctx.sessionId, {
        type: "fusion_worker",
        taskId: FUSION_DELEGATE_TOOL,
        title: `${results.length} task${results.length === 1 ? "" : "s"}`,
        phase: "finished",
        role: "orchestrator",
        model: orchestratorModel,
        summary: okCount + "/" + results.length + " ok — " + (review ? label + " " + review.event : legacySummary ? label + " " + legacySummary : "merging"),
      });

      // When the pool is what held the fan-out down, the orchestrator is
      // the party that can adapt — by splitting differently next time,
      // or by telling the operator which knob to turn. So the note names
      // all three things it needs: what was wanted, what actually ran
      // concurrently, and the config key that changes the second number.
      const hint = localCount > 1 && wanted > 1
        ? "\n\nLocal workers share one engine slot. Cloud workers retain the available parallel capacity."
        : poolIsBinding
        ? `\n\nNote: ${Math.max(wanted, legTaskCount)} workers' worth of work was sent but the local server has ${poolSize} request slot${poolSize === 1 ? "" : "s"}, so only ${maxWorkers} ran at a time and the rest queued. That number comes from the machine — every slot draws on one shared llama-server context pool (\`localModels.managed.parallel\`, \`"auto"\` by default). Split into fewer, larger tasks if the queueing is costing more than the parallelism buys.`
        : cloudCapIsBinding
          ? `\n\nNote: maxWorkers ${wanted} was clamped to ${maxWorkers}, the cloud worker cap (\`llm.runMode.fusion.cloudWorkers\`); the rest queued behind them.`
          : "";
      // The call's own status is the tasks' summary: a fan-out where
      // every worker failed used to come back `ok`, and an orchestrator
      // reading only the status merged nothing as if it were something.
      // Workers that were never served or timed out before a single step
      // count as nothing delivered too (ATO-234).
      const changedFiles = sumDiffStats(results);
      // What the fan-out cost on the worker leg, when its model is priced
      // (a cloud leg with a catalogue entry); a local leg resolves to no
      // pricing and the header says nothing.
      const spend =
        workerPricing === undefined
          ? null
          : fanoutSpend(
              roleLegs.size === 0
                ? results
                : results.filter(
                    (r) => taskLegs.get(r.id)?.isWorkerLeg !== false,
                  ),
              workerPricing,
              workerModel,
            );
      // The task tree, when any worker proposed a split (ATO-940); the
      // children themselves are summarised in their parent's block.
      const treeReport = tree?.report();
      const treeNote =
        treeReport === undefined ||
        treeReport.splits + treeReport.rejected === 0
          ? ""
          : `\n\nTask tree: ${treeReport.splits} task${treeReport.splits === 1 ? "" : "s"} split by their workers, ${treeReport.rejected} proposal${treeReport.rejected === 1 ? "" : "s"} refused, ${treeReport.nodes} of ${treeReport.maxNodes} nodes used (depth limit ${treeReport.maxDepth}).`;
      const budgetNote =
        budgetStopped === undefined
          ? ""
          : `\n\nStopped: ${budgetStopped.message}. ${TURN_BUDGET_INSTRUCTION}`;
      const breakerNote =
        trips.length === 0
          ? ""
          : `\n\nStopped: ${trips.map(describeTrip).join("; ")}. ${FAILURE_BREAKER_INSTRUCTION}`;
      return compressToolResult(
        {
          tool: FUSION_DELEGATE_TOOL,
          status: outcome === "all_failed" ? "error" : "ok",
          output: (outcome === "partial" && results.some(t => t.status === "needs_orchestrator" || t.status === "needs_input") &&
            results.every(t => t.status === "ok" || t.status === "needs_orchestrator" || t.status === "needs_input")
            ? "[Fusion/REVIEW] " : "") + (review ? review.text + "\nOnly PASS closes a task. On evidence gaps inspect existing artifacts, without rerunning the worker. Preserve valid changes.\n" :
            legacySummary ? "Advisor " + label + " " + legacySummary + "\nRecover partial changes in place. Check the diff and new files. Re-delegate only missing work. No acceptance on PARTIAL or FAILED.\n" : "") +
            (switches.length ? "Build fallback: " + switches.map(e=>e.id + " " + e.from + " -> " + e.to + " (" + e.cause + ")").join(", ") + "\n" : "") + `${formatDelegateOutput(results, v24 && results.length===1 && results[0]?.delivery && !contract && !results[0]?.replacedInputs?.length && !results[0]?.question
               ? Math.min(3600,deps.outputCharCap) : deps.outputCharCap, {
            timing,
            ...(contractLine === undefined ? {} : { contractLine }),
            spend,
            ...(ordered ? { waves: plan.waves } : {}),
            ...(readPlan.repairs.length ? { readPlanRepairs: readPlan.repairs } : {}),
          })}${hint}${fit.plannerNote ?? ""}${placed.plannerNote}${estimateNote}${
            escalationSpendUsd > 0
              ? `\n\nEscalations to ${escalationTarget?.chain ? "Advisor V2" : escalationTarget?.model ?? escalationTarget?.providerId ?? "the escalation model"} cost ${formatUsd(escalationSpendUsd)} this fan-out (each worker's row says what for).`
              : ""
          }${
            judgeSpendUsd > 0
              ? `\n\nThe judge (${judgeTarget?.model ?? judgeTarget?.providerId}) cost ${formatUsd(judgeSpendUsd)} this fan-out.`
              : ""
          }${
            roleSpendUsd > 0
              ? `\n\nRole models cost ${formatUsd(roleSpendUsd)} this fan-out.`
              : ""
          }${sayModelMismatch()}${renderLegSpeedLine(turnBudget.speeds(ctx.sessionId))}${pathNote}${treeNote}${replan === undefined ? "" : renderReplanBlock(replan)}${renderMergeBlock(merges)}${resumeNote}${budgetNote}${breakerNote}`,
          details: {
            ...(parsed.tasks.some(t=>t.requiredOutputs?.length)?{workspaceName:basename(ctx.workingDir)}:{}),
            tasks: results,
            ...(proof?.delivery ? { workerStructuredRetries:proof.delivery.structuredRetries } : {}),
            ...(roleUsage.hasCalls ? {roleUsage:roleUsage.report()} : {}),
            ...(v24 || parsed.contract || parsed.tasks.some(receiptOnly) ? {
            taskVerdicts: verdicts(results),
            listingByTask: parsed.tasks.filter(t=>t.listingPrerequisites?.length)
              .map(t=>({id:t.id,paths:t.listingPrerequisites})),
            dispatchPlan,
          } : {}),
            outcome,
            maxWorkers,
            requestedWorkers: requested,
            ...(control ? {fusionControl:control, buildSwitches:switches, sideSwitches,
              peakJudges:reviewGate.peak, peakAdvisorCalls:adviceGate.peak} : {}),
            peakWorkers: workerGate.peakWorkers,
            ...(deps.isLocalWorker ? {
              localWorkerLimit: LOCAL_WORKER_LIMIT,
              peakLocalWorkers: workerGate.peakFor("local"),
              peakCloudWorkers: workerGate.peakFor("cloud"),
            } : {}),
            wallMs,
            ...(judging && reviewContext ? {reviewContext:{sha256:reviewContext.sha256,chars:reviewContext.chars}} : {}),
            ...(judging ? {judgeEvidence:automatic?"automatic":v24?"configured":"standard"} : {}),
            slowestTaskMs: timings?.slowest?.durationMs ?? 0,
            queueSumMs: timings?.queuedMs ?? 0,
            ...(Number.isFinite(poolSize) ? { slotPoolSize: poolSize } : {}),
            // The wave plan, for the orchestrator and the trace's tool
            // row alike — only when the contract ordered anything.
            ...(ordered ? { waves: plan.waves } : {}),
            ...(readPlan.repairs.length ? { readPlanRepairs: readPlan.repairs } : {}),
            ...(contract === undefined ? {} : { contract }),
            ...(spend === null ? {} : { workerSpendUsd: spend.usd }),
            ...(escalationSpendUsd > 0 ? { escalationSpendUsd } : {}),
            ...(judgeSpendUsd > 0 ? { judgeSpendUsd } : {}),
            ...(roleSpendUsd > 0 ? { roleSpendUsd } : {}),
            ...(estimates.length === 0 ? {} : { estimates }),
            ...(costEstimates.length === 0 ? {} : { costEstimates }),
            ...(pathReport.critical.path.length === 0
              ? {}
              : {
                  criticalPath: {
                    tasks: pathReport.critical.path,
                    ms: pathReport.critical.ms,
                    totalWorkMs: pathReport.totalWorkMs,
                    ...(pathReport.idleLocalSlotMs === null
                      ? {}
                      : { idleLocalSlotMs: pathReport.idleLocalSlotMs }),
                  },
                }),
            ...(fit.oversized.length === 0
              ? {}
              : { oversizedTasks: fit.oversized }),
            ...(mode.autoPlace === undefined
              ? {}
              : {
                  autoPlace: {
                    cloud: placed.cloudIds,
                    ask: placed.askIds,
                    keptWithWarning: placed.keptWithWarning,
                  },
                }),
            ...(profileReports.length === 0 ? {} : { profiles: profileReports }),
            ...(merges.length === 0 ? {} : { merges }),
            // The files the workers changed, summed per path (ATO-1700),
            // for the chat's "Changed files" card (`diffstats` on the frame).
            ...(changedFiles.length === 0 ? {} : { diffstats: changedFiles }),
            ...(replan === undefined ||
            (replan.pending.length === 0 && replan.exhausted.length === 0)
              ? {}
              : { replan }),
            ...(treeReport === undefined ? {} : { taskTree: treeReport }),
            ...(run === undefined ? {} : { runId: run.runId }),
            ...(resume === undefined
              ? {}
              : {
                  resume: {
                    runId: resume.runId,
                    carried: resume.carried.map((r) => r.id),
                    rerun: resume.rerun,
                    needsConfirmation: resume.needsConfirmation.map(
                      (r) => r.id,
                    ),
                    carriedSpendUsd: resume.carriedSpendUsd,
                  },
                }),
            ...(budgetStopped === undefined
              ? {}
              : {
                  turnBudget: {
                    kind: budgetStopped.kind,
                    spentUsd: budgetStopped.spentUsd,
                    elapsedMs: budgetStopped.elapsedMs,
                  },
                }),
          },
        },
        { maxSummaryLength: deps.outputCharCap + 400, maxTailLines: review ? Number.MAX_SAFE_INTEGER : 2000 },
      );
    },
  };
}

/**
 * What this round adds to the turn, for the fan-out's approval line
 * (ATO-1406): the round number and the tasks so far, each against its
 * cap when one is on. A subscription leg has no price to show, so the
 * count is what the person weighs before saying yes.
 */
export function describeTurnCounts(
  before: { rounds: number; tasks: number },
  taskCount: number,
  mode: Pick<ResolvedRunMode, "maxRoundsPerTurn" | "maxTasksPerTurn">,
): string {
  const round = before.rounds + 1;
  const tasks = before.tasks + taskCount;
  const roundCap =
    mode.maxRoundsPerTurn === undefined ? "" : ` of at most ${mode.maxRoundsPerTurn}`;
  const taskCap =
    mode.maxTasksPerTurn === undefined ? "" : ` of at most ${mode.maxTasksPerTurn}`;
  return ` (round ${round}${roundCap} this turn, ${tasks} task${tasks === 1 ? "" : "s"}${taskCap} in all)`;
}

/**
 * The arguments a checkpoint replays: the call's own, without the
 * resume keys, so a resumed run's file still describes the run.
 */
function checkpointArgs(
  args: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).filter(([key]) => key !== "resume" && key !== "confirm"),
  );
}

function technicalStatus(row:WorkerTaskResult) {
  const operation=row.advisorReport?.operation;
  if(operation?.technical==="FAIL" || row.judge?.technical==="FAIL")return "FAIL";
  if(operation && operation.format!=="VALID")return "INSUFFICIENT_EVIDENCE";
  return row.judge?.technical??"INSUFFICIENT_EVIDENCE";
}
