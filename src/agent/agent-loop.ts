import { loopDetectorVerdict } from "../llm/reliability/failure-catalog.js";
import { resolveModelMode } from "../llm/model-mode.js";
import { prepareStepPrompt, refreshStepWorkspace } from "./step/step-inference.js";
import type { StepContext, StepDependencies } from "./step/step-contract.js";
import type { BuildPromptInput } from "../prompt/build-prompt-types.js";
import { contextWindowExhaustedError, isConversationSizeRefusal, planOverflowCompaction } from "./turn/overflow-compaction.js";
import { createTurnLoopState } from "./turn/turn-state.js";
import { checkpointStep } from "./turn/turn-checkpoint.js";
import { recoverTurnStep, abortableSleep, reportTurnFailure } from "./turn/turn-recovery.js";
import { recoverFromOutOfMemory } from "./turn/out-of-memory-recovery.js";
import type { AgentLoopDependencies, RunTurnOptions, RunTurnResult } from "./agent-contract.js";
export type { AgentLoopDependencies, ReflectionSegmentationConfig, ResolvedTurnLlmSlice, MemoryContextProviderInput, MemoryContext, MemoryContextProvider, LessonLifecycleOutcome, LessonLifecycleHook, SteeringChannel, TaskStopCause, RunTurnOptions, AgentLoopReason, AgentLoopEvent, RunTurnResult } from "./agent-contract.js";
import { prepareAgentTurn, prepareTurnPolicies, prepareTurnBudgets, createTurnLoopTracker } from "./turn/turn-preparation.js";
import { refreshMemoryContext, createSurfacedMemoryTracker, profileFactsForPrompt } from "./turn/turn-memory-context.js";
export { MAX_SURFACED_NOTE_ALLOWLIST } from "./turn/turn-memory-context.js";
import { finalizeAgentTurn, finalizeFailedAgentTurn } from "./turn/turn-finalization.js";
import { armApprovalDeadline } from "./turn/approval-deadline.js";
import { budgetStepPlan, costCeilingNotice, recordCompactionSpend, recordStepSpend } from "./turn/turn-spend.js";
export { formatTaskStoppedReply } from "./turn/turn-finalization.js";
import { delegationProducedWork, recordDelegation, wouldRefuse as fusionGateWouldRefuse } from "./policies/fusion-orchestrator-mode.js";
import { isRefusedResult, observeReviewStep, reviewStallSignal, reviewStallToolSet, takeReviewStallNotice, type ReviewStallSignal } from "./review-stall.js";
import { FusionReceipts } from "./fusion-receipts.js";
import { observeReplanStep, replanToolSet, takeReplanNotice } from "./fusion-replan.js";
import type { StepToolSet } from "./policies/step-tool-set.js";

import type { CompletionResult } from "../llm/llama-server-client.js";

import type { ToolCallTransport } from "../llm/provider/completion-types.js";

import { PLAIN_INSTRUCT_PROFILE } from "../llm/model-profile.js";

import type { SessionState } from "../session/session-state.js";
import { recordTurn } from "../session/session-state.js";
import { steeredUserTurn } from "../session/conversation-turn.js";
import { formatProgressNoteStepSummary, isProgressNoteResult } from "./progress-note-reply.js";

import type { ProfileFact } from "../memory/profile-store.js";

import { executeStep } from "./step-executor.js";
import {
  FINALIZATION_REQUEST_DEADLINE_MS,
  createRequestDeadline,
} from "./request-deadline.js";

import { OUTCOME_REPEAT_WARNING_THRESHOLD, READ_REPEAT_WARNING_THRESHOLD, TEST_REPEAT_WARNING_THRESHOLD } from "./progress/loop-constants.js";
import { formatOutcomeRepeatNotice, formatReadRepeatNotice, formatRepeatNotice, formatTestRepeatNotice, formatWanderingRedirect } from "./progress/loop-notices.js";
import { LOOP_FINAL_STEP_NOTICE, loopFinalStepFrom, recordForcedLoopReply, type LoopFinalStep } from "./progress/loop-final-step.js";
import type { BatchLoopSignal } from "./dispatch/batch-contract.js";
import { composeSteerNotice } from "./steer-notice.js";
import { planReminderNotice } from "./plan/plan-snapshot.js";
import { countReplanCadenceStep, resetReplanCadence, takeReplanCadenceNotice } from "./plan/replan-cadence.js";

import { getConfig } from "../config/index.js";

import { ProfileClipWarnings, reportProfileClip } from "./profile-clip-warning.js";
import { HistoryTrimWarnings, reportHistoryTrim } from "./history-trim-warning.js";
import { toolDisabledEvents } from "./tool-disabled-notice.js";
import { CliOutdatedWarnings, cliOutdatedEvent } from "./cli-outdated-notice.js";
import { PrefixDriftTracker, reportPrefixDrift } from "./prefix-drift-warning.js";
import { CompactPromptLatch } from "../prompt/compact-prompt.js";
import { PersonaLatch } from "../prompt/persona-latch.js";

/**
 * What the user reads when the step loop ran out before the model
 * finished the task.
 *
 * The old text was `(stopped: max_steps reached without a reply)` — a
 * parenthetical naming an internal counter, offering nothing. Someone
 * watching a browser job stop after three minutes had no way to tell a
 * crash from a budget, and nothing to do about it but retype the task,
 * which starts it over. This says which ceiling was hit, how far the
 * work got, and that "continue" resumes from here rather than restarts.
 */

export class AgentLoop {
  /** Once-per-session dedupe for the `### profile` clip warning. */
  private readonly profileClipWarnings = new ProfileClipWarnings();
  /** Once-per-cut notice that the packer left older history out (ATO-295). */
  private readonly historyTrimWarnings = new HistoryTrimWarnings();
  /** ATO-2523: sessions told that their subscription CLI is outdated. */
  private readonly cliOutdatedWarnings = new CliOutdatedWarnings();
  /** Stable-prefix change between steps of a session, by section (ATO-316). */
  private readonly prefixDrift = new PrefixDriftTracker();
  /**
   * Compact-prompt decision per session (ATO-1116): keeps the stable
   * prefix from flipping when a step cannot see the model's window.
   */
  private readonly compactPromptLatch = new CompactPromptLatch();
  private readonly personaLatch = new PersonaLatch();

  constructor(private readonly deps: AgentLoopDependencies) {}

  /**
   * Whether the local llama-server is the route this turn takes. No gate
   * wired (test / legacy deps) reads as `true` so the profile manager
   * behaves exactly as it did before issue #112.
   */
  private localBackendActive(): boolean {
    return this.deps.localBackend?.isActive() ?? true;
  }

  /**
   * Drive one macro-turn:
   *   user message → 0..N tool steps → `reply` (or `finish` / max_steps).
   *
   * The loop:
   *  - Appends the user message (when supplied) to the transcript.
   *  - Executes steps until a terminal tool is emitted or the budget runs out.
   *  - On `reply`: returns with `reason: "reply"`, session stays open.
   *  - On `finish`: returns with `reason: "finish"`, session marked completed.
   *  - On `max_steps`: synthesises a fallback assistant reply so the user
   *    is never left without a turn closing.
   *
   * The wrapper owns the mid-turn steering window: it is open for
   * exactly the lifetime of this call, and it closes in the same
   * indivisible step as the loop's final drain (see `flushSteering`).
   * A `steer()` that lands after that is refused, not stranded.
   */
  async runTurn(
    session: SessionState,
    options: RunTurnOptions,
  ): Promise<RunTurnResult> {
    this.deps.steeringInbox?.open(session.id);
    this.deps.compaction?.open(session.id, options.signal);
    // Like the fan-out grant: forgotten when a turn starts rather than
    // when it ends, so an aborted turn cannot carry a no into the next.
    this.deps.forgetDeclinedApprovals?.(session.id);
    this.deps.clearUntrustedContent?.(session.id);
    try {
      return await this.runTurnInner(session, options);
    } finally {
      this.deps.compaction?.close(session.id);
      // Every ordinary exit already closed the window through
      // `flushSteering` — a `return` expression is evaluated before
      // this block runs, so `undelivered` is unaffected and this call
      // is a no-op. What it catches is the throw path (a programming
      // bug escaping the classified-error handling above): without it
      // the session would stay open forever and every later `steer()`
      // would be accepted into an inbox nobody drains.
      const stranded = this.deps.steeringInbox?.closeAndDrain(session.id) ?? [];
      if (stranded.length > 0) {
        this.deps.logger?.warn("mid-turn steering stranded by a failed turn", {
          sessionId: session.id,
          count: stranded.length,
        });
      }
    }
  }

  private async runTurnInner(
    session: SessionState,
    options: RunTurnOptions,
  ): Promise<RunTurnResult> {
    const preparedTurn = prepareAgentTurn(session, options, this.deps);
    let state = preparedTurn.state;
    const {
      resumesStoppedTask, turnIndex, turnStartedAt, pinnedSlice, visibleToolDescriptors,
    } = preparedTurn;
    state = await refreshMemoryContext(this.deps, state, options);
    await preparedTurn.profileSynced;
    const policies = prepareTurnPolicies(session.id, options, this.deps);
    let delegated = false;
    const plannerUsage = new Map<string,{input:number;cache?:number;output:number;missing:number}>();
    const { fusionOrchestratorTurn, toolRole, claimEvidence, linkEvidence, progressNotes, unknownTools } = policies;
    let { fusionState, reviewStall, replan } = policies;
    const receipts = fusionOrchestratorTurn ? new FusionReceipts(options.userMessage) : undefined;
    const turn = createTurnLoopState();
    // ATO-1417: tools a provider left out of this turn's requests (the
    // server refused their schema), each said once per turn.
    const announcedDroppedTools = new Set<string>();
    // ATO-486: a new message on a session whose plan is still open gets
    // one short reminder on the turn's first step, so the model carries
    // the checklist on or says it is dropped. Never on a plan that is
    // complete, never past the first step.
    if (options.userMessage !== undefined) {
      turn.pendingNotice = planReminderNotice(state.plan);
    }
    // One overflow compaction per turn (ATO-1028): a refused request is
    // compacted and retried once, never in a loop.
    let overflowCompactionAttempted = false;
    let overflowCompacted = false;
    // The window the last built prompt was packed to.
    let lastPromptWindow: number | null = null;
    // After an overflow, the window the server proved (in estimate units):
    // the rest of the turn's automatic compaction triggers against it, so
    // history is compacted before the next refusal rather than after.
    let overflowWindow: number | null = null;
    const compactionPlanInput = (input: BuildPromptInput): BuildPromptInput =>
      overflowWindow !== null && (lastPromptWindow === null || lastPromptWindow > overflowWindow)
        ? { ...input, contextWindow: overflowWindow, profileWindowApplies: false }
        : input;
    const {
      legSteps, stepCeiling, durationCeilingMs, costCeilingUsd, taskStartedAt, replanEveryNSteps,
    } = prepareTurnBudgets(options);
    // ATO-609: a new message starts the re-plan cadence over (the plan
    // reminder above covers this boundary); a resumed task keeps it.
    if (options.userMessage !== undefined) {
      state = resetReplanCadence(state, replanEveryNSteps);
    }
    // Provider-outage parking. A transport failure means "this link is
    // not answering", which is a state of the world, not a verdict on
    // the turn — so the turn waits for it rather than dying and taking
    // the work in flight with it. Reset after a recovery so a second
    // outage later in a long task gets its own budget; the task's
    // wall-clock ceiling is what bounds the total.
    const providerWaitDefaults = getConfig().agent.providerWait;
    const providerWaitCfg = {
      enabled: options.providerWaitEnabled ?? providerWaitDefaults.enabled,
      maxWaitMs: options.providerWaitMaxMs ?? providerWaitDefaults.maxWaitMs,
    };
    /**
     * Is there a step left for a recovery to actually be spent in?
     *
     * A recovery that "spends a step" is a promise of another
     * inference: the operator is told the turn is trying again, and the
     * failure is dropped on the strength of that. The LEG boundary is
     * the one ceiling that can make that promise entirely false, and it
     * is the one this predicate exists for. A recovery taken on the
     * final step of a leg that has produced nothing usable lands on the
     * `no_progress` break, which leaves the loop before `executeStep`
     * runs again: the announced retry never happens, the step is burnt
     * for nothing, and the model diagnosis is swallowed into "ran out
     * of steps" — taking the error report with it, since only
     * `loop_failed` is captured.
     *
     * The step and duration ceilings are deliberately NOT solved here.
     * The finalization guard preempts a recovery on a step that is
     * already final, but nothing stops one from LANDING on the final
     * step — and there the retry genuinely runs, so refusing it would
     * forfeit a real inference (and, on the last step of a long task,
     * the summary it might still produce). What that case needs is for
     * its failure to be reported instead of swallowed, which is
     * `repeatedEmptyAfterAnnouncedRetry` in the catch below. The
     * `stepCeiling` test that follows is therefore only a floor: it
     * rejects a retry with no step at all left to run in, which the
     * finalization guard already makes unreachable.
     *
     * Reading `legMadeProgress` here is reading exactly what the
     * boundary will read: a recovery cannot set it (it produced nothing
     * usable, by definition), and nothing else runs in between.
     */
    const recoveryStepAvailable = (stepIndex: number): boolean => {
      const next = stepIndex + 1;
      if (next >= stepCeiling) return false;
      const boundaryRuns =
        next > 0 && next % legSteps === 0 && next !== turn.lastBoundaryIndex;
      return !boundaryRuns || turn.legMadeProgress;
    };
    const loopTracker = createTurnLoopTracker();
    // What the model's own completions have cost (compaction excluded),
    // and that figure at the previous step's start, so the next step can
    // tell what one step costs (ATO-1472, the summary step's reserve).
    let completionSpendUsd = 0;
    let completionSpendBeforeLastStep = 0;
    // Once the budget asked for the summary step it stays asked for: a
    // cheap retry of that step must not read as room for more work.
    let budgetSummaryDue = false;
    // The loop breaker tripped (ATO-2004): the next step is the turn's
    // last, a terminal-only summary; its canned reply is the fallback.
    let loopFinal: LoopFinalStep | null = null;
    const closeWithForcedLoopReply = (pending: LoopFinalStep): void => {
      state = recordForcedLoopReply(state, pending, (text) =>
        this.deps.onEvent?.({
          type: "llm_event",
          event: { type: "assistant_reply", text },
        }),
      );
      turn.reason = "reply";
    };
    // Non-terminal tools that ran in this turn (ATO-1476): a turn that
    // fails after one ran says so in its failure record, so "Try again"
    // never treats the turn as one that changed nothing.
    const toolsRan: string[] = [];
    // Follow-up to #827: once history this turn wrote leaves the model's
    // view (a compaction summarized it, or the packer cut it), a re-read
    // of a file is how the model gets the content back, so the tracker
    // forgets its read state. Rows before `turnFirstRow` were written by
    // earlier turns and the tracker knows nothing about them: losing
    // them is no reason to forget the reads still in view. Each point
    // only moves forward, so a held cut or an unchanged checkpoint
    // never forgets twice, and a cut moving back and forth cannot keep
    // a read loop clear of its veto.
    const turnFirstRow = state.turns.length;
    let forgottenThrough = turnFirstRow;
    const forgetReadsBefore = (row: number): void => {
      if (row <= forgottenThrough) return;
      forgottenThrough = row;
      loopTracker.forgetReads();
    };

    const {
      surfacedLessonIds, surfacedProcedureIds, surfacedNoteIds,
      recordSurfacedLessons, recordSurfacedProcedures, recordSurfacedNotes,
    } = createSurfacedMemoryTracker(state);

    state = { ...state, status: "running" };

    // The step loop below is where coding work actually happens. On each
    // step the model sees the freshly built prompt (transcript + tool
    // catalog + memory tail) and either emits tool calls — reading files,
    // editing, running commands through the approval gate — or a terminal
    // `reply`/`finish`. Tool results are appended to the conversation, so
    // the next step's prompt carries everything the previous step learned.
    for (let i = 0; i < stepCeiling; i += 1) {
      if (options.signal.aborted) {
        turn.reason = "cancelled";
        break;
      }
      // Leg boundary. Everything the task needs to keep running is
      // decided here, once per `legSteps` steps, and never mid-leg.
      if (loopFinal === null && i > 0 && i % legSteps === 0 && i !== turn.lastBoundaryIndex) {
        turn.lastBoundaryIndex = i;
        if (!turn.legMadeProgress) {
          // A whole leg with nothing usable coming back is the honest
          // place to stop: the loop detector's breaker catches a model
          // repeating itself, but not a model whose every call fails.
          turn.stopCause = "no_progress";
          turn.reason = "max_steps";
          break;
        }
        turn.legMadeProgress = false;
        this.deps.onEvent?.({
          type: "task_continued",
          stepsTaken: turn.stepsTaken,
          elapsedMs: Date.now() - taskStartedAt,
          stepCeiling,
        });
        this.deps.logger?.info("task leg finished; continuing", {
          sessionId: state.id,
          stepsTaken: turn.stepsTaken,
          stepCeiling,
          elapsedMs: Date.now() - taskStartedAt,
        });
      }
      // Reactive refresh between steps: if the previous completion
      // observed a foreign `modelId`, rebuild profile + grammar so the
      // next prompt matches what `llama-server` is actually serving.
      // Same cloud-turn gate as the turn-start refresh (issue #112).
      // Nothing is lost on a cloud turn that falls over: the fallback
      // seam's `prepareLink` runs this same `refreshIfStale` for a
      // `llama-server` link at the point the link is picked, which is
      // strictly later than here and strictly closer to the request —
      // the completion that flagged the manager stale may not even have
      // happened yet when this line runs.
      if (this.deps.profileManager && this.localBackendActive()) {
        if (!(await this.deps.localBackend?.ensureProbed())) {
          await this.deps.profileManager.refreshIfStale();
        }
      }
      // The spend ceiling's plan for this step (ATO-1472, a hard cap).
      // When not even the summary fits, the task ends here, before any
      // event or model call, and closes with a card from its records.
      const lastStepUsd = completionSpendUsd - completionSpendBeforeLastStep;
      completionSpendBeforeLastStep = completionSpendUsd;
      let budgetPlan = budgetStepPlan(turn.spendUsd, lastStepUsd, costCeilingUsd);
      if (budgetPlan === "work" && budgetSummaryDue) budgetPlan = "summary";
      if (budgetPlan === "summary") budgetSummaryDue = true;
      // No time or money left for the breaker's summary step: the
      // canned stop reply closes the turn, as it did before ATO-2004.
      if (
        loopFinal !== null &&
        (budgetPlan === "stop" ||
          turn.ceilingFiredMidRequest ||
          Date.now() - taskStartedAt >= durationCeilingMs)
      ) {
        closeWithForcedLoopReply(loopFinal);
        break;
      }
      if (budgetPlan === "stop") {
        turn.stopCause = "cost_ceiling";
        turn.reason = "max_steps";
        break;
      }
      this.deps.onEvent?.({ type: "step_started", stepIndex: i });
      const started = Date.now();
      // Mid-turn steering: anything the user sent since the previous
      // step boundary joins this step's prompt. It is recorded as a
      // real `user` turn, marked `steered` (the transcript must reflect
      // what was said, and that it joined a turn already under way,
      // and `packConversation` always keeps the last user turn visible)
      // AND repeated in `### notice`, which is the tail-most block the
      // model reads before `### respond`. `composeSteerNotice` appends
      // to whatever the loop detector already left in `pendingNotice`
      // rather than overwriting it — both nudges matter.
      const steered = this.deps.steeringInbox?.drain(state.id) ?? [];
      for (const text of steered) {
        state = recordTurn(state, steeredUserTurn(text));
        this.deps.onEvent?.({ type: "steer_applied", text, stepIndex: i });
      }
      if (steered.length > 0) {
        // A new user instruction may request a call declined earlier.
        this.deps.forgetDeclinedApprovals?.(state.id);
        turn.pendingNotice = composeSteerNotice(turn.pendingNotice, steered);
        this.deps.logger?.info("mid-turn steering applied", {
          sessionId: state.id,
          stepIndex: i,
          count: steered.length,
        });
      }
      let noticeForThisStep = turn.pendingNotice;
      const receiptNotice = receipts?.takeNotice();
      if (receiptNotice) noticeForThisStep = [noticeForThisStep, receiptNotice].filter(Boolean).join("\n\n");
      turn.pendingNotice = undefined;
      // On the final allowed step only the two terminal tools may run, so
      // a long coding session ends with a summary of what was changed
      // instead of being cut off mid-edit. The catalog in the prompt is
      // NOT narrowed for it: `### tools` is stable-prefix bytes, and a
      // narrowed catalog moved the session to a cold slot for its last
      // step. The restriction travels as `terminalOnly` — the batch
      // executor answers a non-terminal call with a refusal, and the
      // local grammar is built from the same flag.
      // One step is always reserved for a summary, whichever ceiling is
      // about to bite — being cut off mid-edit is what made the old
      // stop unreadable.
      const elapsedMs = Date.now() - taskStartedAt;
      const outOfTime =
        turn.ceilingFiredMidRequest || elapsedMs >= durationCeilingMs;
      // The spend ceiling (ATO-1108) is read here too, after the last
      // step's completion was priced and before this one starts. The
      // summary step is budgeted for (ATO-1472): it starts while the
      // spend still has room for it, estimated at the last step's cost,
      // and a cap already reached makes no further paid call at all.
      const outOfBudget = !outOfTime && budgetPlan === "summary";
      if (outOfTime) turn.stopCause = "time_ceiling";
      else if (outOfBudget) turn.stopCause = "cost_ceiling";
      const ceilingFinal = i === stepCeiling - 1 || outOfTime || outOfBudget;
      const finalizationStep = ceilingFinal || loopFinal !== null;
      // Re-plan cadence (ATO-609): every `replanEveryNSteps` completed
      // steps the model is asked, in this step's `### notice`, to check
      // its live plan against what it has found and resend it. No extra
      // inference; off by default. Not on the reserved final step.
      if (!finalizationStep) {
        const cadence = takeReplanCadenceNotice(state, replanEveryNSteps);
        state = cadence.state;
        if (cadence.notice !== undefined) {
          noticeForThisStep =
            noticeForThisStep === undefined
              ? cadence.notice
              : `${noticeForThisStep}\n\n${cadence.notice}`;
          this.deps.logger?.info("re-plan requested", {
            sessionId: state.id,
            stepIndex: i,
            everyNSteps: replanEveryNSteps,
          });
        }
      }
      // The stalled-review phase this step runs under, read before the
      // prompt is built (`review-stall.ts`): the notice joins the step's
      // `### notice` — inside `noticeForThisStep`, so a retry of the
      // step carries it like every other notice — and the cut narrows
      // the step's tool set. Not on the reserved final step, which is
      // narrower already.
      // A fan-out left tasks open (ATO-941): this step is held to
      // `fusion.delegate`, which outranks the stalled-review cut (a
      // subset of it). Not on the reserved final step.
      let replanSet: StepToolSet | null = null;
      if (replan !== null && !finalizationStep) {
        replanSet = replanToolSet(replan);
        const taken = takeReplanNotice(replan);
        replan = taken.state;
        if (taken.notice !== null) {
          noticeForThisStep =
            noticeForThisStep === undefined
              ? taken.notice
              : `${noticeForThisStep}\n\n${taken.notice}`;
        }
      }
      if (options.fusionReceipt?.mode === "result") {
        noticeForThisStep = [noticeForThisStep,options.fusionReceipt.notice].filter(Boolean).join("\n\n") || undefined;
      } else if (options.fusionReceipt?.due) {
        const receiptNotice="Shell step closed. Now use reply only, with the three required receipt lines. Report any failure truthfully.";
        noticeForThisStep=[noticeForThisStep,receiptNotice].filter(Boolean).join("\n\n");
      }
      let stallSignal: ReviewStallSignal | null = null;
      if (reviewStall !== null && !finalizationStep) {
        stallSignal = reviewStallSignal(reviewStall);
        if (stallSignal !== null) {
          const taken = takeReviewStallNotice(reviewStall, stallSignal);
          reviewStall = taken.state;
          if (taken.notice !== null) {
            noticeForThisStep =
              noticeForThisStep === undefined
                ? taken.notice
                : `${noticeForThisStep}\n\n${taken.notice}`;
            this.deps.logger?.info("fusion review stalled", {
              sessionId: state.id,
              stepIndex: i,
              readOnlySteps: stallSignal.steps,
              phase: stallSignal.phase,
            });
          }
        }
      }
      const effectiveTransport: ToolCallTransport =
        pinnedSlice?.toolTransport ?? this.deps.toolTransport ?? "grammar";
      const ceilingNotice = outOfBudget
        ? costCeilingNotice(turn.spendUsd, costCeilingUsd)
        : "This is the final allowed step. Do not call any non-terminal tool; " +
          "summarize the completed work with reply, or end the session with finish.";
      const finalizationNotice =
        loopFinal === null
          ? ceilingNotice
          : outOfBudget
            ? `${LOOP_FINAL_STEP_NOTICE}\n\n${ceilingNotice}`
            : LOOP_FINAL_STEP_NOTICE;
      // The ceiling holds while waiting on a provider: the step's
      // completion request gets the task's remaining time as a deadline
      // (composed with the user's signal), so a turn parked in a queue
      // or a long prompt evaluation cannot run past its window. The
      // summary step gets at least its own five minutes — it is
      // reserved whichever ceiling bit, and llama-server keeps decoding
      // the abandoned request until it notices the closed connection.
      // Reset right before the model call: a slow compaction ahead of it
      // must not count as a long reply.
      let requestStartedAt = Date.now();
      const requestDeadline = createRequestDeadline(
        options.signal,
        finalizationStep
          ? Math.max(
              durationCeilingMs - elapsedMs,
              FINALIZATION_REQUEST_DEADLINE_MS,
            )
          : durationCeilingMs - elapsedMs,
      );
      let compactionInput: BuildPromptInput | undefined;
      // Read by the truncation retry in the catch below: a cloud cap
      // is held, a local one raised (`planTruncationRetry`).
      let stepModelMode: "local" | "cloud" | undefined;
      try {
        // `profileFactsProvider` is a raw `profileStore.listForPrompt()`.
        // Dropping the facts is a real loss — `profile-renderer` emits
        // pinned facts regardless of the contextual gate, so this step
        // renders with no `### profile` section at all — but it is the
        // lesser one: a throw here lands in the
        // catch below, where a `TypeError` from a closed SQLite handle
        // classifies `tool` and fails the turn outright.
        let profileFacts: readonly ProfileFact[] | undefined;
        try {
          // None in an incognito chat (ATO-586, decision 8).
          profileFacts = profileFactsForPrompt(this.deps.profileFactsProvider, state);
        } catch (err) {
          this.deps.logger?.warn("profile facts unavailable for this step", {
            sessionId: state.id,
            stepIndex: i,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        const activeProfile =
          this.deps.profileManager?.getProfile() ??
          this.deps.profile ??
          PLAIN_INSTRUCT_PROFILE;
        const activeGrammar =
          this.deps.profileManager?.getGrammar() ?? this.deps.grammar;
        const stepContext: StepContext = {
            session: state,
            toolDescriptors: visibleToolDescriptors(),
            capabilities: this.deps.capabilities,
            skillCatalog: this.deps.skillCatalog,
            ...(this.deps.skillCatalogDropped !== undefined
              ? { skillCatalogDropped: this.deps.skillCatalogDropped }
              : {}),
            stepIndex: i,
            signal: options.signal,
            requestSignal: requestDeadline.signal,
            ...(finalizationStep || noticeForThisStep !== undefined
              ? {
                  transientNotice: [
                    noticeForThisStep,
                    ...(finalizationStep ? [finalizationNotice] : []),
                  ]
                    .filter((notice): notice is string => notice !== undefined)
                    .join("\n\n"),
                }
              : {}),
            ...(options.fusionReceipt ? {fusionReceipt:options.fusionReceipt} : {}),
            ...(finalizationStep && !options.fusionReceipt?.due ? { terminalOnly: true } : {}),
            ...(options.fusionReceipt?.due
              ? { toolSet: {names:["reply"], reason:options.fusionReceipt.mode==="result" ? "Result reply is due" : "Shell receipt is due"} }
              : replanSet !== null
              ? { toolSet: replanSet }
              : stallSignal?.phase === "cut"
                ? { toolSet: reviewStallToolSet() }
                : {}),
            ...(options.toolFilter ? { toolFilter: options.toolFilter } : {}),
            toolRole,
            ...(turn.truncationRetry?.stepIndex === i &&
            turn.truncationRetry.maxTokens !== undefined
              ? { maxTokens: turn.truncationRetry.maxTokens }
              : {}),
            ...(profileFacts !== undefined ? { profileFacts } : {}),
            ...(options.userMessage !== undefined
              ? { userMessage: options.userMessage }
              : {}),
            ...(options.originalRequest !== undefined
              ? { originalRequest: options.originalRequest }
              : {}),
            ...(options.routeNote !== undefined
              ? { routeNote: options.routeNote }
              : {}),
            ...(options.hookContext !== undefined
              ? { hookContext: options.hookContext }
              : {}),
            ...(options.sessionHookContext !== undefined
              ? { sessionHookContext: options.sessionHookContext }
              : {}),
            ...(options.answerChannel !== undefined
              ? { answerChannel: options.answerChannel }
              : {}),
            ...(options.reasoningEffort !== undefined
              ? { reasoningEffort: options.reasoningEffort }
              : {}),
            ...(options.reasoningOverride !== undefined
              ? { reasoningOverride: options.reasoningOverride }
              : {}),
            ...(options.maxOutputTokens !== undefined
              ? { maxOutputTokens: options.maxOutputTokens }
              : {}),
          };
        const contextProviderId = options.providerId ?? this.deps.contextProviderId?.(state.id);
        // A pinned turn on its own model (ATO-1148/1559) is sized, moded
        // and given its strict-tools flag for that model, not the entry's.
        const turnModel = options.providerId !== undefined && contextProviderId === options.providerId
          ? options.model
          : undefined;
        const initialMode = options.modelModePolicy ? resolveModelMode(options.modelModePolicy, options.providerId, turnModel) : undefined;
        const modelMode = options.modelModePolicy ? resolveModelMode(options.modelModePolicy, contextProviderId, turnModel) : undefined;
        stepModelMode = modelMode?.mode;
        // Cloud transitions must use the sticky link before planning maintenance,
        // not only at send time. All-local preparation retains its existing path.
        const contextSlice = contextProviderId && (initialMode?.mode === "cloud" || modelMode?.mode === "cloud")
          ? this.deps.resolveLlmSlice?.(contextProviderId, turnModel) ?? pinnedSlice : pinnedSlice;
        const stepDeps: StepDependencies = {
            prepareWorkspace: this.deps.prepareWorkspace,
            preparePathRules: this.deps.preparePathRules,
            registry: this.deps.registry,
            compactPromptLatch: this.compactPromptLatch,
            personaLatch: this.personaLatch,
            commitSession: (next) => {
              state = next;
              stepContext.session = next;
              if (!options.ephemeral) this.deps.persistContext?.(next);
            },
            ...(this.deps.isPlanMode
              ? { isPlanMode: () => this.deps.isPlanMode?.(state.id) ?? false }
              : {}),
            ...(this.deps.approvalPosture
              ? { approvalPosture: this.deps.approvalPosture }
              : {}),
            ...(fusionOrchestratorTurn
              ? {
                  isFusionOrchestrator: () => true,
                  fusionState: () => fusionState,
                  reconcileDelegations: (text) => receipts!.reconcile(text),
                  onDelegated: (result) => {
                    receipts!.observe(result);
                    fusionState = recordDelegation(
                      fusionState,
                      delegationProducedWork(result),
                    );
                  },
                }
              : {}),
            claimEvidence,
            linkEvidence,
            progressNotes,
            unknownTools,
            slotManager: this.deps.slotManager,
            grammar: activeGrammar,
            profile: activeProfile,
            ...(contextSlice?.contextWindow !== undefined || this.deps.contextWindow
              ? { contextWindow: contextSlice?.contextWindow !== undefined ? contextSlice.contextWindow : this.deps.contextWindow?.() ?? null }
              : {}),
            // The `/props` profile describes the local llama-server. It
            // is the right window only when this step is routed there:
            // a pinned turn answers from its own link, an unpinned one
            // from the active provider. In Fusion those differ, and
            // budgeting a cloud orchestrator against the workers'
            // per-slot `n_ctx` packed a 128k model to 16k.
            profileWindowApplies:
              contextSlice?.isLlamaServer ?? this.localBackendActive(),
            ...(this.deps.liveWorkerSlots
              ? { liveWorkerSlots: this.deps.liveWorkerSlots }
              : {}),
            ...(this.deps.fusionPastRuns
              ? { fusionPastRuns: this.deps.fusionPastRuns }
              : {}),
            toolTransport: contextSlice?.toolTransport ?? effectiveTransport,
            ...(options.modelModePolicy ? {
              modelModePolicy: options.modelModePolicy,
              modelMode,
            } : {}),
            toolCallAdapter:
              contextSlice?.toolCallAdapter ?? this.deps.toolCallAdapter ?? null,
            supportsSlotAffinity:
              contextSlice?.supportsSlotAffinity ??
              this.deps.supportsSlotAffinity ??
              true,
            supportsParallelTools:
              contextSlice?.supportsParallelTools ??
              this.deps.supportsParallelTools ??
              true,
            strictTools:
              contextSlice?.strictTools ?? this.deps.strictTools ?? false,
            ...(options.providerId !== undefined
              ? { providerId: options.providerId }
              : {}),
            ...(options.providerId !== undefined && options.model !== undefined
              ? { model: options.model }
              : {}),
            turnId: `${state.id}#${turnIndex}@${turnStartedAt}`,
            // A tool that runs paid turns of its own (subagent.run) adds
            // their spend here, so the ceiling check before the next step
            // counts it (ATO-1670). Only with a ceiling set.
            ...(costCeilingUsd > 0
              ? {
                  turnSpend: {
                    ceilingUsd: costCeilingUsd,
                    spentUsd: () => turn.spendUsd,
                    add: (usd: number) => recordCompactionSpend(turn, usd),
                  },
                }
              : {}),
            llmComplete: this.deps.llmComplete,
            ...(this.deps.llmCompleteStream
              ? { llmCompleteStream: this.deps.llmCompleteStream }
              : {}),
            ...(this.deps.profileManager
              ? {
                  onCompletion: (completion: CompletionResult) =>
                    this.deps.profileManager?.observeCompletionModelId(
                      completion.modelId,
                    ),
                  fusionTokensPerSecond: () =>
                    this.deps.profileManager?.getTokensPerSecond() ?? null,
                }
              : {}),
            onEvent: (event) => {
              this.deps.onEvent?.({ type: "llm_event", event });
              // A tool that ran this turn (ATO-1476), not one the runtime
              // refused before dispatch: a failure record names it.
              if (
                event.type === "tool_call_executed" &&
                event.durationMs !== undefined &&
                event.result.tool !== "reply" &&
                event.result.tool !== "finish" &&
                !isRefusedResult(event.result)
              ) {
                toolsRan.push(event.result.tool);
                if (fusionOrchestratorTurn && event.result.tool==="fusion.delegate") delegated = true;
              }
              // Every completion the provider bills is priced (ATO-1108),
              // not only the one a step commits: a repair attempt, an
              // answer continuation, and a completion that is then
              // thrown away (unparseable, truncated, empty, retried)
              // all cost money, and they are the runaway cases the
              // spend ceiling exists for.
              if (event.type === "llm_completed") {
                if (fusionOrchestratorTurn) {
                  const name=event.completion.modelId || turnModel || contextProviderId || "n.d.";
                  const p=plannerUsage.get(name)??{input:0,output:0,missing:0};
                  const u=event.completion.usage;
                  if (u) {
                    p.input+=u.promptTokens;
                    p.output+=u.completionTokens;
                    if (u.cachedTokens!==undefined) p.cache=(p.cache??0)+u.cachedTokens;
                  } else p.missing++;
                  plannerUsage.set(name,p);
                }
                const spendBefore = turn.spendUsd;
                recordStepSpend(turn, event.completion, contextProviderId, this.deps.priceCompletion);
                completionSpendUsd += turn.spendUsd - spendBefore;
                for (const disabled of toolDisabledEvents(
                  event.completion.droppedTools,
                  announcedDroppedTools,
                  i,
                )) {
                  this.deps.onEvent?.(disabled);
                }
                // ATO-2523: an outdated subscription CLI, once per session.
                const outdated = options.ephemeral === true ? null : cliOutdatedEvent(
                  event.completion.cliOutdated,
                  this.cliOutdatedWarnings,
                  state.id,
                  i,
                );
                if (outdated) this.deps.onEvent?.(outdated);
              }
              if (event.type === "prompt_built") {
                turn.lastPromptTokens = event.prompt.tokens.total;
                lastPromptWindow = event.prompt.contextWindow;
                // The packer cut into this turn's history: a read it
                // dropped renders in full again if the model re-reads the
                // file, so that re-read is a recovery, not a repeat.
                forgetReadsBefore(event.prompt.conversationPackStart?.index ?? 0);
                if (event.prompt.cloudContext && state.cloudContext !== event.prompt.cloudContext) {
                  state = { ...state, cloudContext: event.prompt.cloudContext };
                  stepContext.session = state;
                  if (!options.ephemeral) this.deps.persistContext?.(state);
                }
              }
              // Issue #407. Skipped on a fusion worker's throwaway
              // session: it renders the same store as the orchestrator,
              // which already warned, and would repeat it per worker.
              if (event.type === "prompt_built" && options.ephemeral !== true) {
                reportProfileClip({
                  warnings: this.profileClipWarnings,
                  sessionId: state.id,
                  stepIndex: i,
                  clip: event.prompt.profileClip,
                  ...(this.deps.logger ? { logger: this.deps.logger } : {}),
                  emit: (clipped) => this.deps.onEvent?.(clipped),
                });
                // ATO-295: the packer cut older history (compaction off,
                // failed or not possible). Said once per cut, not per step.
                reportHistoryTrim({
                  warnings: this.historyTrimWarnings,
                  sessionId: state.id,
                  stepIndex: i,
                  prompt: event.prompt,
                  ...(this.deps.logger ? { logger: this.deps.logger } : {}),
                  emit: (trimmed) => this.deps.onEvent?.(trimmed),
                });
                // ATO-316: a prefix that moved between steps throws the
                // KV cache away; say so now, not only in `trace replay`.
                const mode = event.prompt.modelMode;
                reportPrefixDrift({
                  tracker: this.prefixDrift,
                  sessionId: state.id,
                  stepIndex: i,
                  stablePrefix: event.prompt.stablePrefix,
                  shapeKey: [
                    options.providerId ?? mode?.providerId ?? "",
                    mode?.modelId ?? "",
                    mode?.mode ?? "",
                    this.deps.isFusionMode?.() === true ? "fusion" : "",
                  ].join("|"),
                  ...(this.deps.prefixInvalidations ? { ledger: this.deps.prefixInvalidations } : {}),
                  ...(this.deps.logger ? { logger: this.deps.logger } : {}),
                  emit: (drift) => this.deps.onEvent?.(drift),
                });
              }
            },
            ...(this.deps.metrics ? { metrics: this.deps.metrics } : {}),
            ...(this.deps.logger ? { logger: this.deps.logger } : {}),
            tracker: loopTracker,
          };
        refreshStepWorkspace(stepContext, stepDeps);
        if (this.deps.compaction) {
          compactionInput = prepareStepPrompt(stepContext, stepDeps).promptInput;
          let maintenance = this.deps.compaction.beforeStep(compactionPlanInput(compactionInput), {
            signal: requestDeadline.signal,
            ...(options.providerId ? { providerId: options.providerId } : {}),
            ...(options.ephemeral ? { ephemeral: true } : {}),
            onSpend: (usd) => recordCompactionSpend(turn, usd),
          });
          while (maintenance) {
            state = await maintenance;
            // Messages arriving during summarization join this inference, not the next one.
            const late = this.deps.steeringInbox?.drain(state.id) ?? [];
            for (const text of late) {
              state = recordTurn(state, steeredUserTurn(text));
              this.deps.onEvent?.({ type: "steer_applied", text, stepIndex: i });
            }
            if (late.length) {
              this.deps.forgetDeclinedApprovals?.(state.id);
              stepContext.transientNotice = composeSteerNotice(stepContext.transientNotice, late);
            }
            stepContext.session = state;
            if (!late.length) break;
            compactionInput = prepareStepPrompt(stepContext, stepDeps).promptInput;
            maintenance = this.deps.compaction.beforeStep(compactionPlanInput(compactionInput), {
              signal: requestDeadline.signal,
              ...(options.providerId ? { providerId: options.providerId } : {}),
              ...(options.ephemeral ? { ephemeral: true } : {}),
              onSpend: (usd) => recordCompactionSpend(turn, usd),
            });
          }
          // A compaction summarized away the reads it covered (#827).
          forgetReadsBefore(state.compaction?.coveredThrough ?? 0);
        }
        requestStartedAt = Date.now();
        // A task's time limit also ends a wait on an approval prompt
        // nobody is there to answer (ATO-1367).
        const disposeApprovalDeadline =
          options.taskMaxDurationMs !== undefined && this.deps.denyPendingApprovals
            ? armApprovalDeadline({
                msLeft: durationCeilingMs - (Date.now() - taskStartedAt),
                deny: (reason) => this.deps.denyPendingApprovals?.(state.id, reason),
              })
            : () => undefined;
        let outcome: Awaited<ReturnType<typeof executeStep>>;
        try {
          outcome = await executeStep(stepContext, stepDeps);
        } finally {
          disposeApprovalDeadline();
        }
        requestDeadline.dispose();
        const durationMs = Date.now() - started;
        if (turn.awaitingRecovery) {
          // The step that came back after the wait. Say so once, then
          // hand the next outage a fresh budget.
          this.deps.onEvent?.({
            type: "provider_recovered",
            waitedMs: turn.outageWaitedMs,
          });
          this.deps.logger?.info("provider answered again; turn resumed", {
            sessionId: state.id,
            stepIndex: i,
            waitedMs: turn.outageWaitedMs,
          });
          turn.awaitingRecovery = false;
          turn.outageWaitedMs = 0;
          turn.outageAttempts = 0;
          turn.engineWaitVerdicts = null;
          turn.lockNoProcessSinceWaitedMs = null;
        }
        state = outcome.nextSession;
        state = countReplanCadenceStep(state, replanEveryNSteps, outcome.toolResults);
        turn.stepsTaken += 1;
        // A step that came back ends a run of out-of-memory restarts.
        turn.oomRestarts = 0;
        // A step that came back whole ends a run of cut steps: the turn's
        // truncation budget bounds a model cut on every step, not a long
        // task with a cut here and there.
        if (turn.truncationRetry?.stepIndex !== i) turn.truncationRetries = 0;
        // A completed step is what the review-stall count observes: a
        // fan-out resets it, a step of reading (or of refusals) adds
        // one. The mutation predicate is the orchestrator gate's own.
        if (replan !== null) {
          replan = observeReplanStep(replan, outcome.toolResults);
        }
        if (reviewStall !== null) {
          reviewStall = observeReviewStep(reviewStall, {
            results: outcome.toolResults,
            mutates: (tool) =>
              fusionGateWouldRefuse(tool, { registry: this.deps.registry }),
          });
        }
        // A completion the step could act on. Whatever run of empty
        // completions was in progress is over: the link has just proved
        // it answers, so an empty one later in this turn is a fresh
        // event and is owed its own retry, and the terminal message can
        // keep saying "twice in a row" and mean it.
        turn.emptyRecoveries = 0;
        const tokensUsed =
          (outcome.completion.timing?.promptTokens ??
            outcome.prompt.tokens.total) +
          (outcome.completion.timing?.predictedTokens ?? 0);
        // The server just held more than the runtime thought it could:
        // a learned window was wrong, and packing to it would only
        // throw context away.
        const believedWindow = this.deps.contextWindow?.() ?? null;
        const usage = outcome.completion.usage;
        if (
          usage !== undefined &&
          believedWindow !== null &&
          usage.promptTokens + usage.completionTokens > believedWindow
        ) {
          this.deps.onContextWindowExceeded?.(
            usage.promptTokens + usage.completionTokens,
          );
        }
        // Step-level outcome rolls up batched results: any failed call
        // marks the step as `error` so metrics catch partial failures.
        const stepStatus: "ok" | "error" = outcome.toolResults.some(
          (r) => r.status === "error",
        )
          ? "error"
          : "ok";
        // Progress for the leg check is "something usable came back",
        // not "the step was clean": a batch where three calls of four
        // succeeded moved the task forward. What it excludes is a leg
        // whose every call failed — a dead tool, a dead network, a
        // rejected approval loop — which is the case worth stopping on.
        // A progress note is a kept reply, not a tool that ran, so it
        // is not the evidence this check is after.
        if (
          outcome.toolResults.some(
            (r) => r.status === "ok" && !isProgressNoteResult(r),
          )
        ) {
          turn.legMadeProgress = true;
        }
        // Feed summary mirrors the legacy single-call shape for solo
        // steps; for a batch we render `N tools: t1, t2, …` so the TUI
        // and trace consumer see at a glance that this was a batch. A
        // step that kept a progress note says so.
        const summary =
          outcome.progressNote !== undefined
            ? formatProgressNoteStepSummary(outcome.toolResults)
            : outcome.toolResults.length === 1
              ? outcome.toolResults[0]!.summary
              : `${outcome.toolResults.length} tools: ${outcome.toolResults
                  .map((r) => `${r.tool}[${r.status}]`)
                  .join(", ")}`;
        this.deps.metrics?.recordStep({
          sessionId: state.id,
          stepIndex: i,
          tokensUsed,
          durationMs,
          outcome: stepStatus,
        });
        this.deps.onEvent?.({
          type: "step_finished",
          stepIndex: i,
          summary,
          durationMs,
          ...(turn.spendPriced ? { spendUsd: turn.spendUsd } : {}),
          ...(outcome.progressNote !== undefined ? { progressNote: true } : {}),
          ...(stallSignal !== null ? { reviewStall: stallSignal } : {}),
        });
        if (outcome.terminal === "session") {
          turn.reason = "finish";
          turn.endedOnFinalizationStep = ceilingFinal;
          state = { ...state, status: "completed" };
          break;
        }
        if (outcome.terminal === "turn") {
          turn.reason = "reply";
          turn.endedOnFinalizationStep = ceilingFinal;
          break;
        }
        // The reserved final step ran and the model still did not close
        // the turn: its non-terminal calls were refused at dispatch
        // (`final step: only reply or finish run here`), nothing more
        // may execute, and the ceiling that made the step final is what
        // ends the turn — `stopCause` already names it. On the breaker's
        // summary step the canned stop reply closes the turn instead.
        if (loopFinal !== null) {
          closeWithForcedLoopReply(loopFinal);
          break;
        }
        if (finalizationStep) {
          turn.reason = "max_steps";
          break;
        }
        // The step is done and the turn goes on: make it durable now, so
        // a crash before the turn's end loses only the step in flight.
        checkpointStep(options, state, { stepIndex: i, stepsTaken: turn.stepsTaken }, this.deps.logger);
        // A trimmed-batch step (auto-split: approval-gated solo) seeds
        // the next step's `pendingNotice` so the model sees which calls
        // were dropped and can retry them as length-1 arrays. The
        // loop-signal path below may overwrite this with a repeat
        // notice — that is intentional: a loop hint outranks a trim
        // hint since the loop indicates the model failed to make
        // progress over multiple steps. A wave-split step (issue #111)
        // seeds its notice the same way — nothing was dropped, but the
        // model should know its oversized read array ran in bounded
        // waves.
        if (outcome.trimmedBatchNotice !== undefined) {
          turn.pendingNotice = outcome.trimmedBatchNotice;
        } else if (outcome.waveSplitNotice !== undefined) {
          turn.pendingNotice = outcome.waveSplitNotice;
        }

        // The synchronous batch gate (inside `executeStep`) already
        // produced graduated loop signals for this step. Terminal verbs
        // are never gated, so `reply`/`finish` steps carry no signals.
        // Additionally feed a composite-batch observation for multi-call
        // steps so two identical batches in a row (whose individual calls
        // each have unique args and therefore never trip the per-call
        // gate) are still flagged — a permuted batch is not (the hash is
        // order-sensitive). Composite hits are advisory only (notice),
        // never a veto: the calls already executed.
        const loopSignals: BatchLoopSignal[] = [...outcome.loopSignals];
        if (outcome.toolCalls.length > 1) {
          const composite = loopTracker.observeBatchComposite(
            outcome.toolCalls.map((call) => ({
              tool: call.tool,
              args: call.args,
            })),
            outcome.toolResults,
          );
          if (composite.level !== "ok") {
            loopSignals.push({
              kind: "warn",
              tool: composite.tool,
              count: composite.count,
              detector: composite.detector,
              warningKey: composite.warningKey,
            });
          }
        }

        // Breaker: the model ignored repeated vetoes of the same call, or
        // a wandering spread crossed the escalation cap. No more work
        // runs (NOT a `loop_failed`; the session stays usable): the next
        // step is a terminal-only summary of what the turn gathered, the
        // wrap-up Claude Code and Codex ask for at a turn cap (ATO-2004).
        const breaker = loopSignals.find((s) => s.kind === "breaker");
        if (breaker) {
          loopFinal = loopFinalStepFrom(breaker);
          // A trim notice asks for calls the summary step may not make.
          turn.pendingNotice = undefined;
          this.deps.onEvent?.({
            type: "loop_detected",
            tool: breaker.tool,
            count: breaker.count,
            stepIndex: i,
            level: "breaker",
            detector: breaker.detector,
            failure: loopDetectorVerdict(breaker.detector),
          });
          this.deps.logger?.warn(
            "loop breaker tripped; asking for a final summary step",
            {
              sessionId: state.id,
              stepIndex: i,
              tool: breaker.tool,
              count: breaker.count,
              detector: breaker.detector,
            },
          );
          continue;
        }

        // Critical vetoes: the synthetic veto result already carries the
        // instruction in the transcript. Surface the event so UIs/traces
        // flag it; no extra notice needed.
        for (const sig of loopSignals) {
          if (sig.kind !== "critical") continue;
          this.deps.onEvent?.({
            type: "loop_detected",
            tool: sig.tool,
            count: sig.count,
            stepIndex: i,
            level: "critical",
            detector: sig.detector,
          });
          this.deps.logger?.warn("no-progress loop: call vetoed", {
            sessionId: state.id,
            stepIndex: i,
            tool: sig.tool,
            count: sig.count,
          });
        }

        // Warn repeats: inject a one-shot `### notice` for the next step,
        // de-duplicated per `warningKey` so the same nudge is not
        // re-injected on every subsequent identical step.
        for (const sig of loopSignals) {
          if (sig.kind !== "warn") continue;
          // Two detectors carry their own floor because their signal is
          // conclusive earlier than a byte-identical repeat is. A 2nd
          // test run against an unchanged workspace cannot produce new
          // evidence; a 2nd consecutive read of an unchanged file that
          // returned nothing new cannot produce new text. Waiting for
          // the generic threshold (default 3) would burn another step in
          // both cases.
          const emit =
            sig.detector === "test_repeat"
              ? loopTracker.shouldEmitWarning(
                  sig.warningKey,
                  sig.count,
                  TEST_REPEAT_WARNING_THRESHOLD,
                )
              : sig.detector === "read_repeat"
                ? loopTracker.shouldEmitWarning(
                    sig.warningKey,
                    sig.count,
                    READ_REPEAT_WARNING_THRESHOLD,
                  )
                : sig.detector === "outcome_repeat"
                  ? loopTracker.shouldEmitWarning(
                      sig.warningKey,
                      sig.count,
                      OUTCOME_REPEAT_WARNING_THRESHOLD,
                    )
                  : loopTracker.shouldEmitWarning(sig.warningKey, sig.count);
          if (!emit) {
            continue;
          }
          turn.pendingNotice =
            sig.detector === "wandering"
              ? formatWanderingRedirect(sig.tool, sig.count)
              : sig.detector === "test_repeat"
                ? formatTestRepeatNotice(sig)
                : sig.detector === "read_repeat" && sig.read !== undefined
                  ? formatReadRepeatNotice({ count: sig.count, ...sig.read })
                  : sig.detector === "outcome_repeat"
                    ? formatOutcomeRepeatNotice(sig)
                    : formatRepeatNotice(sig);
          this.deps.onEvent?.({
            type: "loop_detected",
            tool: sig.tool,
            count: sig.count,
            stepIndex: i,
            level: "warn",
            detector: sig.detector,
            ...(sig.read !== undefined
              ? {
                  read: {
                    path: sig.read.path,
                    startLine: sig.read.startLine,
                    endLine: sig.read.endLine,
                    previousFingerprint: sig.read.previousFingerprint,
                    fingerprint: sig.read.fingerprint,
                  },
                }
              : {}),
          });
          this.deps.logger?.warn("no-progress loop detected", {
            sessionId: state.id,
            stepIndex: i,
            tool: sig.tool,
            count: sig.count,
            detector: sig.detector,
            // Path, range and fingerprints only — enough to reconstruct
            // WHY the detector fired without putting a line of the file
            // into the log.
            ...(sig.read !== undefined
              ? {
                  path: sig.read.path,
                  range: `${sig.read.startLine}-${sig.read.endLine}`,
                  fingerprint: sig.read.fingerprint,
                  previousFingerprint: sig.read.previousFingerprint,
                }
              : {}),
          });
        }
        state = await refreshMemoryContext(this.deps, state, options);
        recordSurfacedLessons(state);
        recordSurfacedProcedures(state);
        recordSurfacedNotes(state);
      } catch (err) {
        // A refused inference has executed no tools. Spend at most one compaction
        // retry, before recovery emits a terminal failure or touches step counters.
        const overflow = planOverflowCompaction({
          error: err, attempted: overflowCompactionAttempted, aborted: requestDeadline.signal.aborted,
          canCompact: this.deps.compaction !== undefined && compactionInput !== undefined,
          promptTokens: turn.lastPromptTokens, believedWindow: lastPromptWindow,
        });
        if (overflow !== null && this.deps.compaction && compactionInput) {
          overflowCompactionAttempted = true;
          const logFields = {
            sessionId: state.id, stepIndex: i, promptTokens: turn.lastPromptTokens,
            believedWindow: lastPromptWindow, serverWindow: overflow.serverWindow,
            serverPromptTokens: overflow.serverPromptTokens,
            compactionWindow: overflow.compactionWindow, source: overflow.source,
          };
          this.deps.logger?.warn("model server refused the request as too large for its context window; compacting history and retrying the step once", logFields);
          const before = state.compaction;
          try {
            state = await (this.deps.compaction.beforeStep({ ...compactionInput, session: state,
              ...(overflow.compactionWindow !== null ? { contextWindow: overflow.compactionWindow, profileWindowApplies: false } : {}),
            }, {
              signal: requestDeadline.signal, requested: "overflow",
              ...(options.providerId ? { providerId: options.providerId } : {}),
              ...(options.ephemeral ? { ephemeral: true } : {}),
              onSpend: (usd) => recordCompactionSpend(turn, usd),
            }) ?? Promise.resolve(state));
          } catch (compactionError) {
            this.deps.logger?.warn("overflow compaction failed", { ...logFields,
              error: compactionError instanceof Error ? compactionError.message : String(compactionError) });
          }
          if (state.compaction !== before) {
            overflowCompacted = true;
            forgetReadsBefore(state.compaction?.coveredThrough ?? 0);
            overflowWindow = overflow.compactionWindow;
            // Learned only once the retry is certain: a learned window
            // would otherwise disarm the native-tools repack below.
            // Filed under the link that refused (a Fusion worker, a sticky
            // fallback), never under the active provider's model.
            if (overflow.learnedWindow !== null) {
              this.deps.onContextWindowObserved?.(overflow.learnedWindow, options.providerId ?? this.deps.contextProviderId?.(state.id));
            }
            const shownWindow = overflow.serverWindow ?? overflow.compactionWindow;
            if (shownWindow !== null) {
              this.deps.onEvent?.({ type: "prompt_repacked", stepIndex: i, contextWindow: shownWindow,
                source: overflow.serverWindow !== null ? "provider" : "estimate", promptTokens: turn.lastPromptTokens });
            }
            this.deps.logger?.info("overflow compaction freed room; retrying the step", logFields);
            requestDeadline.dispose();
            turn.sizeRepackRetry = { stepIndex: i };
            turn.pendingNotice = noticeForThisStep;
            i -= 1;
            continue;
          }
          this.deps.logger?.warn("overflow compaction could not free room", logFields);
        }
        // The breaker's summary step failed: the canned stop reply closes
        // the turn, never a retry or a failure. A user stop stays a stop.
        if (loopFinal !== null && !options.signal.aborted) {
          requestDeadline.dispose();
          this.deps.logger?.warn("loop breaker summary step failed; sending the stop reply", {
            sessionId: state.id, stepIndex: i,
            error: err instanceof Error ? err.message : String(err),
          });
          closeWithForcedLoopReply(loopFinal);
          break;
        }
        // Still too large after the turn's one overflow compaction (or none
        // could free room): if the step fails, it fails with plain words, in
        // the one `loop_failed` recovery emits. Not when the turn was
        // stopped or ran out of time mid-compaction, and not when the
        // refusal blames the reply reserve rather than the conversation.
        const contextExhausted = overflowCompactionAttempted && !requestDeadline.signal.aborted &&
          !options.signal.aborted && isConversationSizeRefusal(err)
          ? contextWindowExhaustedError({ cause: err, compacted: overflowCompacted }) : undefined;
        const decision = recoverTurnStep(err, {
          state, options, stepIndex: i, finalizationStep, noticeForThisStep,
          effectiveTransport, requestDeadline, resumesStoppedTask, taskStartedAt,
          durationCeilingMs, providerWaitCfg, recoveryStepAvailable,
          requestElapsedMs: Date.now() - requestStartedAt,
          ...(stepModelMode !== undefined ? { modelMode: stepModelMode } : {}),
          ...(contextExhausted !== undefined ? { contextExhausted } : {}),
        }, this.deps, turn);
        if (decision.kind === "wait") {
          const nextRetryMs = decision.nextRetryMs;
          await abortableSleep(nextRetryMs, options.signal);
          turn.outageWaitedMs += nextRetryMs;
          // The retried step still owes the model the notice this
          // attempt carried.
          turn.pendingNotice = noticeForThisStep;
          if (options.signal.aborted) {
            // Stopped while parked. The close below the loop does the
            // rest — status, `loop_completed`, the turn count — exactly
            // once; doing it here as well closed the turn twice: two
            // `loop_completed` events and a turn counted double.
            turn.reason = "cancelled";
            break;
          }
          // Retry the very same step index: `i += 1` runs on `continue`,
          // so step back one to land on it again.
          i -= 1;
          continue;
        }
        if (decision.kind === "local_out_of_memory") {
          // ATO-334: restart the local model with a smaller window (asking
          // first when someone is watching), then replay the same step.
          const recovered = await recoverFromOutOfMemory({
            sessionId: state.id, contextWindow: decision.contextWindow, cause: decision.cause, options,
          }, this.deps, turn);
          if (recovered.kind === "retry_same") {
            turn.pendingNotice = noticeForThisStep;
            i -= 1;
            continue;
          }
          if (recovered.kind === "cancelled" || options.signal.aborted) {
            turn.reason = "cancelled";
            break;
          }
          const failed = reportTurnFailure(recovered.error, {
            category: "transport", cancelled: false, creditRefused: false,
          }, { state, stepIndex: i }, this.deps, turn);
          return finalizeFailedAgentTurn({
            state, options, cancelled: false, category: failed.category,
            runError: failed.runError, creditRefused: false,
            stepsTaken: turn.stepsTaken, turnIndex, turnStartedAt, surfacedLessonIds, toolsRan,
            ...(this.deps.priceCompletion ? { spendUsd: turn.spendUsd } : {}),
          }, this.deps, (sessionId) => this.flushSteering(sessionId));
        }
        if (decision.kind === "retry_same") { i -= 1; continue; }
        if (decision.kind === "retry_next") {
          // The empty-answer re-ask waits a moment first (ATO-1676), in
          // case the empty answer was the service and not the model.
          if (decision.delayMs !== undefined && decision.delayMs > 0) {
            await abortableSleep(decision.delayMs, options.signal);
            if (options.signal.aborted) {
              // Stopped during the wait: closed once below the loop, as
              // the outage park does.
              turn.reason = "cancelled";
              break;
            }
          }
          continue;
        }
        if (decision.kind === "stop") break;
        if (contextExhausted !== undefined && decision.runError === contextExhausted) {
          this.deps.logger?.warn("conversation does not fit the model's context window after overflow compaction; ending the turn", {
            sessionId: state.id, stepIndex: i, compacted: overflowCompacted, promptTokens: turn.lastPromptTokens,
          });
        }
        return finalizeFailedAgentTurn({
          state, options, cancelled: decision.cancelled, category: decision.category,
          runError: decision.runError, creditRefused: decision.creditRefused,
          stepsTaken: turn.stepsTaken, turnIndex, turnStartedAt, surfacedLessonIds, toolsRan,
          ...(this.deps.priceCompletion ? { spendUsd: turn.spendUsd } : {}),
        }, this.deps, (sessionId) => this.flushSteering(sessionId));

      }
    }

    if (delegated) for (const [model,p] of plannerUsage) {
      this.deps.onEvent?.({type:"fusion_worker",taskId:"fusion.delegate",title:"Fusion",
        role:"orchestrator",phase:"escalated",model,
        summary:"Consumi V2.29 | orchestrator "+model+" | in "+p.input+" cache "+(p.cache??"n.d.")+
          " out "+p.output+(p.missing?" (partial)":"")});
    }
    return finalizeAgentTurn({
      state, options, reason: turn.reason, stepsTaken: turn.stepsTaken, turnIndex, turnStartedAt,
      taskStartedAt, stepCeiling, stopCause: turn.stopCause, creditStop: turn.creditStop, endedOnFinalizationStep: turn.endedOnFinalizationStep,
      surfacedLessonIds, surfacedProcedureIds, surfacedNoteIds, costCeilingUsd,
      ...(this.deps.priceCompletion ? { spendUsd: turn.spendUsd } : {}),
    }, this.deps, (sessionId) => this.flushSteering(sessionId));

  }

  /**
   * Close the steering window and empty the inbox on the way out of a
   * turn — one indivisible step, which is the whole point.
   *
   * A message pushed after the loop's last drain — during the final
   * inference, or at any point in a turn that was cancelled before it
   * stepped — would otherwise sit in the inbox until some unrelated
   * later turn happened to pick it up, out of order and out of context.
   * What is already pending is handed back to the caller as
   * `undelivered`; what arrives from here on is refused at `push`, so
   * the sender learns immediately that it was not steered. Together
   * that keeps "the message you sent always goes somewhere" true on
   * every exit path, with no window in between.
   */
  private flushSteering(sessionId: string): readonly string[] {
    return this.deps.steeringInbox?.closeAndDrain(sessionId) ?? [];
  }
}
