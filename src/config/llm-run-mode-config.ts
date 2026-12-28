import { parseAgentProfilesConfig, type UserAgentProfilesConfig } from "./agent-profiles-schema.js";
import { emitConfigNoticeOnce, isSetAsideString } from "./config-primitives.js";
import { ConfigValidationError } from "./config-validation-error.js";

/**
 * Operator-facing run mode. Names *how* a chat runs, not a single model:
 *
 * - `local`  — the active provider is a llama-server one; everything
 *   runs on this machine.
 * - `cloud`  — the active provider is a cloud one; everything runs there.
 * - `fusion` — a cloud model orchestrates and several local-model
 *   workers execute the parts it delegates. See README.md.
 *
 * `llm.activeTextProvider` stays authoritative in every mode; this block
 * is additive (see `resolveRunMode`).
 */
export type RunModeName = "local" | "cloud" | "fusion";

/** `llm.runMode.fusion.workerReasoning` — same levels as `ReasoningEffort`. */
export type FusionWorkerReasoning = "low" | "medium" | "high";
export const FUSION_WORKER_REASONING_LEVELS: readonly FusionWorkerReasoning[] = [
  "low",
  "medium",
  "high",
];
/** Upper bound on `workerMaxOutputTokens`; anything larger is a typo. */
export const FUSION_WORKER_MAX_OUTPUT_TOKENS_MAX = 1_000_000;

export type FusionEscalationTriggers = {
  /** Steps without a successful non-read tool. Default 6, 0 disables. */
  readOnlySteps?: number;
  resumeReadOnlySteps?: number;
  /** Identical consecutive step outcomes. Default 3, 0 disables. */
  sameResultSteps?: number;
  /** Consecutive tool steps without any success. Default 0 (off). */
  noSuccessSteps?: number;
  /** Elapsed ms without a successful tool step. Default 0 (off). */
  noSuccessMs?: number;
  /** Failed runs of the same test since its last pass. Default 0 (off). */
  sameTestFailures?: number;
  /** Ask when the first reply hits its time-fitted token cap. Default true. */
  firstAnswerCut?: boolean;
  /** Automatic advice limit. Two enables hand-back on the next stall. Default one. */
  maxAutoAdvice?: number;
};

/** Optional portable Judge policy. Absence preserves V2.3 behavior. */
export interface JudgeEvidenceConfig {
  maxActions?: number;
  fileChars: number;
  totalChars: number;
  instructionChars: number;
  maxOutputTokens: number;
  recover: boolean;
}

export type AdvisorStage = {
  action: "advisor"; providerId: string; model: string;
  /** No tool access unless explicitly opted in. */
  mode?: "advice" | "operate";
  maxSteps?: number;
};
export type AdvisorChain = {
  enabled: boolean;
  workerProvider: string;
  workerModel: string;
  stages: [AdvisorStage, AdvisorStage,
    { action: "replace"; providerId: string; model: string; maxSteps: number; timeoutMs: number },
    { action: "handBack" }];
};

export type FusionControl = {
  total: number;
  judges: number;
  advisors: number;
  /** Empty = disabled. Otherwise primary Build provider followed by one or two reserves. */
  standby: string[];
  judgeStandby?: "chatgpt-sub-2";
  advisorStandby?: "chatgpt-sub-2";
};
export type UserLlmFusionConfig = {
  control?: FusionControl;
  escalationChain?: AdvisorChain;
  /**
   * The orchestrator leg. Must name a configured provider whose kind is
   * NOT `llama-server`. Default: the active provider when it is a cloud
   * one, else the first cloud provider in `llm.providers`.
   */
  orchestratorProvider?: string;
  /**
   * The orchestrator model. On a provider that serves several models (a
   * cloud API, LM Studio, Ollama) the orchestrator's requests ask for it
   * instead of the entry's `defaultChatModel` (ATO-1560); it is also
   * what is displayed and priced. A `llama-server` entry serves the
   * model it loaded, so there it is only the label.
   */
  orchestratorModel?: string;
  /**
   * The worker leg. Must name a configured `llama-server` provider.
   * Default: the first `llama-server` provider in `llm.providers`.
   */
  workerProvider?: string;
  /**
   * The worker model. On a provider that serves several models (a cloud
   * API, LM Studio, Ollama) every worker turn asks for it instead of the
   * entry's `defaultChatModel` (ATO-1560). On a `llama-server` leg the
   * server serves whatever it loaded (the managed daemon:
   * `localModels.managed.modelId`), so there it only overrides the label.
   */
  workerModel?: string;
  /**
   * Default fan-out width, 1..8. Default 2.
   *
   * **Not a ceiling.** The orchestrator sizes each `fusion.delegate`
   * call itself — it is the party that knows how divisible the job is,
   * and the `### fusion` guidance tells it what this machine can serve
   * — so a call that names `maxWorkers` gets the number it asked for.
   * This value only fills in for a call that named nothing. What still
   * bounds the width is physical: the task count, and the llama-server
   * request slots (`localModels.managed.parallel`) on a worker leg with
   * slot affinity.
   */
  workers?: number;
  /**
   * Ceiling on the fan-out width when the workers run on a cloud leg,
   * 1..32. Default 4. A local leg is bounded by its request slots; a
   * cloud leg has no such limit, only a bill, so an over-ambitious
   * `maxWorkers` is clamped here and the result says so.
   */
  cloudWorkers?: number;
  /**
   * Reasoning effort sent with every worker completion, mapped per
   * provider family (OpenRouter `reasoning.effort`, OpenAI-compatible
   * `reasoning_effort`). Unset by default: the provider's own default.
   * A run spent 87 % of its worker output on hidden reasoning and 41K
   * tokens deciding to read a file; this is the knob for that.
   */
  workerReasoning?: FusionWorkerReasoning;
  /**
   * Per-step output cap for worker completions, in tokens. Unset by
   * default (the model's maximum). Keep it above the largest single
   * write a worker makes (~10K tokens) or it re-creates the 8192 wall.
   */
  workerMaxOutputTokens?: number;
  /** Step ceiling per worker turn. Default 40. */
  workerMaxSteps?: number;
  /** Wall-clock ceiling per worker turn, in ms. Default 600 000. */
  workerTimeoutMs?: number;
  /**
   * How many consecutive read-only orchestrator steps without a
   * `fusion.delegate` count as a stalled review (F41). At N the model
   * is told once to delegate or reply; at 2N the step admits only
   * `fusion.delegate`, `reply` and `finish`. Halved (rounded up) when
   * the turn's message reads as a repair request. `0` disables both.
   * Default 6. See `src/agent/review-stall.ts`.
   */
  reviewStallSteps?: number;
  /**
   * Spend cap for one fusion turn, in USD (ATO-947): the orchestrator's
   * own priced completions plus every worker's, counted with the prompt
   * cache discount. Once reached, the turn starts no new delegation and
   * no new worker, and the orchestrator is told to say so plainly. Unset
   * or `0`: no cap, as before. Unpriced (local) tokens count as $0.
   */
  turnBudgetUsd?: number;
  /**
   * Wall-clock cap for one fusion turn, in ms, measured from the turn's
   * start (ATO-947). Same effect as `turnBudgetUsd` when reached. Unset
   * or `0`: no cap.
   */
  turnTimeBudgetMs?: number;
  /**
   * Most delegations (`fusion.delegate` calls, "rounds") one fusion turn
   * may start (ATO-1406). Counted rather than priced, because a
   * subscription leg's limit is requests, not dollars. Unset: the
   * default (`DEFAULT_FUSION_MAX_ROUNDS_PER_TURN`); `0`: no cap.
   */
  maxRoundsPerTurn?: number;
  /**
   * Most worker tasks one fusion turn may start across its delegations
   * (ATO-1406). Unset: `DEFAULT_FUSION_MAX_TASKS_PER_TURN`; `0`: no cap.
   */
  maxTasksPerTurn?: number;
  /**
   * Automatic escalation of a stuck worker (ATO-942). `"advisor"`: when a
   * worker stalls (by default, same result 3x or read-only for 6 steps) or its first
   * answer is cut by its time limit, the escalation model reads a
   * compressed trace of that node and sends the worker a short hint; the
   * worker carries on. At most one automatic escalation per worker.
   * Default `"off"`: nothing is escalated unless the person asks for it.
   */
  escalation?: FusionEscalationMode;
  /** Optional automatic advisor triggers. Manual escalation and hand-back keep their own rules. */
  escalationTriggers?: FusionEscalationTriggers;
  /**
   * Behind a flag, default `false`: a worker that stays stuck after its
   * advisor hint is stopped and its task re-run on the escalation model
   * with what was found so far. Needs a priced escalation model, so the
   * per-escalation cap can be enforced.
   */
  escalationReplace?: boolean;
  /**
   * The model escalations go to. Must name a configured provider that is
   * not the worker leg. Default: the orchestrator leg.
   */
  escalationProvider?: string;
  /** Spend cap for one escalation, in USD. Default 0.25. */
  escalationMaxUsd?: number;
  /**
   * The trimmed judge (ATO-944). `"on"`: every task gets an acceptance
   * checklist in its brief, built from the contract (checks, provides,
   * declared files) plus its deliverable; after the work, failed facts
   * and a fresh-context judge decide whether the task closes. A red list
   * re-runs the task once, then is reported as failed. Default `"off"`.
   */
  judge?: "off" | "on";
  /** The judge's model: a configured provider. Default: the orchestrator leg. */
  judgeEvidence?: JudgeEvidenceConfig;
  judgeProvider?: string;
  /**
   * Automatic replanning (ATO-941): how many times one task may be sent
   * back to the planner after it did not close (failed, judged red,
   * handed back, out of steps or time). After a fan-out with such tasks
   * the planner's next step admits only `fusion.delegate`, with the
   * facts in front of it, so the turn goes on without the person typing
   * "continue"; tasks that depend on a failed one in a later wave are
   * held for the replan instead of run against missing inputs. Once a
   * task's attempts are used, the planner is told to report it plainly.
   * `0` (default): off, as before.
   */
  autoReplan?: number;
  /**
   * Models by role (ATO-943): each names a configured provider, the same
   * shape as `escalationProvider`. A provider entry serves one model, so
   * a role's model IS its provider entry (two cloud models = two
   * entries). The planner tags a task with `role` (or names one of these
   * models in `model`) and that task runs there; a task with neither runs
   * on the worker leg, as before. `review` is also the judge's model when
   * `judgeProvider` is unset. `plan` is listed to the planner and usable
   * by a task, but does not switch the orchestrator itself (that stays
   * `orchestratorProvider`). Unset: every task runs on the worker leg.
   */
  roles?: FusionRoleProviders;
  /**
   * The model each role asks its provider for, beside `roles` the way
   * `orchestratorModel` sits beside `orchestratorProvider`. One provider
   * entry (an OpenRouter key, a cloud API, LM Studio) can then serve
   * several roles with a different model each, instead of one entry per
   * model. A role without one here runs the model its entry would give
   * it, as before; a name here for a role with no `roles` pin is unused.
   * A `llama-server` entry serves the model it loaded, so there the name
   * is not used at all. A separate key, not an object inside `roles`, so
   * an older build that reads this file still starts: it does not know
   * the key and runs each role on its entry's model.
   */
  roleModels?: FusionRoleModelPins;
  /**
   * This machine can serve a second local model next to the session's
   * own (ATO-943). Without it, a role whose provider is another
   * llama-server entry is not used while the session already holds a
   * local model: its tasks run on the worker leg and the row says so.
   * Default `false`. Cloud role models never need it.
   */
  mixLocalModels?: boolean;
  /**
   * Send a task that will not fit its time limit on this machine to the
   * cloud (ATO-1589). Behind a flag, default `false` until the bench has
   * measured it. Only a task on the local worker leg with an output
   * estimate and a measured speed is considered; the planner's explicit
   * `model` or `role` always wins.
   */
  autoPlace?: boolean;
  /**
   * The one model such a task may go to (ATO-2813, decision C): a
   * configured provider, never guessed from the other legs. Unset with
   * `autoPlace` on: the person is asked, or, with nobody to ask, the task
   * stays local with a warning. Only within the turn's spend cap.
   */
  autoPlaceProvider?: string;
  /**
   * The outcome journal (ATO-949): every finished worker task leaves a
   * row of counts and labels in `<stateDir>/fusion-outcomes.jsonl`, and
   * the planner's `### fusion` block states what past runs showed.
   * Default `true`; `false` writes no rows and states no summary.
   */
  outcomeJournal?: boolean;
  /**
   * Branch isolation (ATO-946). `"worktree"`: every task of a fan-out
   * works in a workspace of its own (a detached git worktree inside a
   * git repo, a folder copy elsewhere); after its wave the changes are
   * merged back into the working directory file by file with a
   * three-way merge, a conflicting file is left as it was and handed to
   * the planner as a merge task, and a failed task's changes are
   * dropped with its workspace. `"off"` (default): workers write
   * straight into the working directory, as before.
   */
  isolation?: FusionIsolationMode;
  /**
   * The task tree (ATO-940). Off by default. On, a worker whose task is
   * too big (no write by half its step budget, or its first answer cut
   * off) may reply with a `split_proposal` instead of failing; the
   * delegate validates it like delegate args and hands the subtasks out
   * as a new wave under the parent task, which then closes on its
   * children and its own contract. Workers still never call
   * `fusion.delegate` themselves.
   */
  taskTree?: UserFusionTaskTreeConfig;
};

/** Roles a fusion task can be given (ATO-943). */
export type FusionRole = "plan" | "build" | "review" | "explore" | "utility";
export const FUSION_ROLES: readonly FusionRole[] = [
  "plan",
  "build",
  "review",
  "explore",
  "utility",
];
/** `llm.runMode.fusion.roles`: role → configured provider id. */
export type FusionRoleProviders = Partial<Record<FusionRole, string>>;
/** `llm.runMode.fusion.roleModels`: role → model name on that role's provider. */
export type FusionRoleModelPins = Partial<Record<FusionRole, string>>;

export type FusionIsolationMode = "off" | "worktree";
export const FUSION_ISOLATION_MODES: readonly FusionIsolationMode[] = [
  "off",
  "worktree",
];

export type UserFusionTaskTreeConfig = {
  /** Default `false`: the tree is flat, as before. */
  enabled?: boolean;
  /**
   * How deep the tree may grow, counting the orchestrator's own tasks as
   * depth 1. Default 2 (one level of split); hard-capped at 3.
   */
  maxDepth?: number;
  /** Every node of one fan-out, the orchestrator's tasks included. Default 24. */
  maxNodes?: number;
};

/** The tree never grows deeper than this, whatever the file says (ATO-940). */
export const FUSION_TASK_TREE_MAX_DEPTH = 3;
export const DEFAULT_FUSION_TASK_TREE_DEPTH = 2;
export const DEFAULT_FUSION_TASK_TREE_MAX_NODES = 24;
/** Upper bound on `taskTree.maxNodes`: each node is one worker turn. */
export const FUSION_TASK_TREE_MAX_NODES_MAX = 64;

export type FusionEscalationMode = "off" | "advisor";
export const FUSION_ESCALATION_MODES: readonly FusionEscalationMode[] = [
  "off",
  "advisor",
];
export const DEFAULT_FUSION_ESCALATION_MAX_USD = 0.25;

export const FUSION_JUDGE_MODES: readonly NonNullable<UserLlmFusionConfig["judge"]>[] = ["off", "on"];

export type UserLlmRunModeConfig = {
  mode?: RunModeName;
  fusion?: UserLlmFusionConfig;
  /**
   * Subagent profiles written in the settings (ATO-1667), keyed by name:
   * the same roles as `agents/*.md` files, with `description`, `prompt`
   * (the file's body), `model` and `tools`. A name follows the file rule
   * (letters, digits, `-`, `_`; lower-cased). The profile loader reads
   * them after the user's files and before plugins (ATO-1668).
   *
   * A sibling of `fusion`, not inside it: a profile is a role a task is
   * handed to, wider than the Fusion legs, and a map keyed by name like
   * Codex `[agents.<name>]` and OpenCode `agent`. It stays under
   * `llm.runMode` rather than at the top level so the change keeps to
   * the run-mode owner and the `llm` key lists. See
   * `agent-profiles-schema.ts`.
   */
  agentProfiles?: UserAgentProfilesConfig;
};

export const RUN_MODE_NAMES: readonly RunModeName[] = [
  "local",
  "cloud",
  "fusion",
];

/** Provider kind that identifies a local (worker-capable) leg. */
export const LOCAL_PROVIDER_KIND = "llama-server";

export const FUSION_WORKERS_MIN = 1;
export const FUSION_WORKERS_MAX = 8;
export const DEFAULT_FUSION_WORKERS = 2;
export const FUSION_CLOUD_WORKERS_MAX = 32;
/**
 * Cloud fan-out cap. Four, not `workers`' two: a seven-task cloud fan-out
 * took three minutes at full width and would take ten at two, and the
 * cap exists to stop a runaway forty, not to slow an ordinary fan-out.
 */
export const DEFAULT_FUSION_CLOUD_WORKERS = 4;
export const DEFAULT_FUSION_WORKER_MAX_STEPS = 60;
/**
 * How long one worker may take before its leg is cancelled.
 *
 * 45 minutes, and both earlier figures were guesses that cut real work
 * in half. At 600s two of three tasks died; at 1200s a worker that had
 * already written four of its six files was cancelled mid-run, and
 * another was cut after writing one. Neither was stuck — a 12B model
 * writing a module and its tests takes the time it takes.
 *
 * The asymmetry is the argument. A worker that is genuinely stuck still
 * ends, and the orchestrator gets a task it can split and re-send; a
 * worker cut while working loses everything it had not yet written and
 * teaches the orchestrator that the fan-out does not work, which is how
 * a turn ends with the cloud model doing the job itself.
 */
export const DEFAULT_FUSION_WORKER_TIMEOUT_MS = 2_700_000;
/**
 * Read-only orchestrator steps before a review counts as stalled. Six:
 * live, two local planners each read for 90 minutes on one failing
 * check line and never fanned out; a planner that has read for six
 * steps has what it needs to brief a worker or to say what stands.
 */
export const DEFAULT_FUSION_REVIEW_STALL_STEPS = 6;
export const FUSION_REVIEW_STALL_STEPS_MAX = 1000;
/** Upper bound on `autoReplan`: replans per task in one turn. */
export const FUSION_AUTO_REPLAN_MAX = 5;
/**
 * Default count caps for one fusion turn (ATO-1406). Generous on
 * purpose: an orchestrator that reviews and re-delegates runs four or
 * five fan-outs for one honest job, and the failure breaker is what
 * stops a loop on one error. These stop the rest: a plan that keeps
 * growing without converging.
 */
export const DEFAULT_FUSION_MAX_ROUNDS_PER_TURN = 6;
export const DEFAULT_FUSION_MAX_TASKS_PER_TURN = 48;
export const FUSION_MAX_ROUNDS_PER_TURN_MAX = 100;
export const FUSION_MAX_TASKS_PER_TURN_MAX = 1000;
/** Upper bound on `turnBudgetUsd`; anything larger is a typo. */
export const FUSION_TURN_BUDGET_USD_MAX = 10_000;

export type RunModeProviderRef = { readonly id: string; readonly kind: string };

function parseLegProviderId(
  raw: unknown,
  providers: ReadonlyArray<RunModeProviderRef>,
  field: string,
): string {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new ConfigValidationError(field, "expected non-empty string");
  }
  const entry = providers.find((p) => p.id === raw);
  if (!entry) {
    throw new ConfigValidationError(
      field,
      `unknown provider id ${JSON.stringify(raw)}`,
    );
  }
  // Neither leg is nailed to a kind. Cloud orchestrator + local workers
  // is the default pairing and the economics the mode was built for, but
  // a local model planning for cloud executors is a legitimate setup and
  // the schema is the wrong place to forbid it — it does not refuse a
  // file, it refuses to BOOT on one, which is how an operator ends up
  // hand-editing JSON to start the app again.
  //
  // What is still checked is that the id names a configured provider,
  // above. The one pairing the runtime rejects — both legs on the same
  // provider — is caught by `resolveRunMode`, which can see both at once
  // and degrades instead of throwing.
  return raw;
}

function parseBoundedInt(
  raw: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < min ||
    raw > max
  ) {
    throw new ConfigValidationError(
      field,
      `expected an integer ${min}-${max}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw;
}

function parseBoundedNumber(
  raw: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (
    typeof raw !== "number" ||
    !Number.isFinite(raw) ||
    raw < min ||
    raw > max
  ) {
    throw new ConfigValidationError(
      field,
      `expected a number ${min}-${max}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw;
}

function parseOptionalLabel(raw: unknown, field: string): string {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new ConfigValidationError(field, "expected non-empty string");
  }
  return raw;
}

function parseFusion(
  raw: unknown,
  providers: ReadonlyArray<RunModeProviderRef>,
  field: string,
): UserLlmFusionConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigValidationError(field, "expected object");
  }
  const obj = raw as Record<string, unknown>;
  const out: UserLlmFusionConfig = {};
  if (obj.control !== undefined) {
    const key = field + ".control";
    const p = obj.control as Record<string, unknown>;
    if (!p || typeof p !== "object" || Array.isArray(p) ||
        Object.keys(p).some(k => !["total", "judges", "advisors", "standby", "advisorStandby", "judgeStandby"].includes(k)) ||
        !Array.isArray(p.standby) || ![0, 2, 3].includes(p.standby.length)) {
      throw new ConfigValidationError(key, "expected limits and an optional Build route");
    }
    const standby = p.standby.map(id => parseLegProviderId(id,providers,key));
    if (new Set(standby).size !== standby.length) throw new ConfigValidationError(key, "duplicate provider");
    for (const role of ["judgeStandby","advisorStandby"]) {
      if (p[role] === undefined) continue;
      if (p[role] !== "chatgpt-sub-2" ||
          !providers.some(v=>v.id==="claude-cli" && v.kind==="subscription-cli") ||
          !providers.some(v=>v.id===p[role] && ["subscription-cli","subscription-oauth"].includes(v.kind))) {
        throw new ConfigValidationError(key+"."+role,"expected Claude CLI and a configured ChatGPT subscription");
      }
    }
    out.control = {
      ...(p.judgeStandby ? {judgeStandby:"chatgpt-sub-2" as const} : {}),
      ...(p.advisorStandby ? {advisorStandby:"chatgpt-sub-2" as const} : {}),
      total: parseBoundedInt(p.total, key + ".total", 1, 32),
      judges: parseBoundedInt(p.judges, key + ".judges", 1, 8),
      advisors: parseBoundedInt(p.advisors, key + ".advisors", 1, 8),
      standby,
    };
  }
  if (obj.orchestratorProvider !== undefined) {
    out.orchestratorProvider = parseLegProviderId(
      obj.orchestratorProvider,
      providers,
      `${field}.orchestratorProvider`,
    );
  }
  if (obj.orchestratorModel !== undefined) {
    out.orchestratorModel = parseOptionalLabel(
      obj.orchestratorModel,
      `${field}.orchestratorModel`,
    );
  }
  if (obj.workerProvider !== undefined) {
    out.workerProvider = parseLegProviderId(
      obj.workerProvider,
      providers,
      `${field}.workerProvider`,
    );
  }
  if (obj.workerModel !== undefined) {
    out.workerModel = parseOptionalLabel(
      obj.workerModel,
      `${field}.workerModel`,
    );
  }
  if (obj.workers !== undefined) {
    out.workers = parseBoundedInt(
      obj.workers,
      `${field}.workers`,
      FUSION_WORKERS_MIN,
      FUSION_WORKERS_MAX,
    );
  }
  if (obj.cloudWorkers !== undefined) {
    out.cloudWorkers = parseBoundedInt(
      obj.cloudWorkers,
      `${field}.cloudWorkers`,
      FUSION_WORKERS_MIN,
      FUSION_CLOUD_WORKERS_MAX,
    );
  }
  if (obj.workerReasoning !== undefined && !isSetAsideString(
    obj.workerReasoning, FUSION_WORKER_REASONING_LEVELS, `${field}.workerReasoning`, undefined,
  )) {
    // ATO-1241: a level a newer build added is left unset (the provider's default).
    const level = obj.workerReasoning;
    if (
      typeof level !== "string" ||
      !FUSION_WORKER_REASONING_LEVELS.includes(level as FusionWorkerReasoning)
    ) {
      throw new ConfigValidationError(
        `${field}.workerReasoning`,
        `expected ${FUSION_WORKER_REASONING_LEVELS.join("|")}`,
      );
    }
    out.workerReasoning = level as FusionWorkerReasoning;
  }
  if (obj.workerMaxOutputTokens !== undefined) {
    out.workerMaxOutputTokens = parseBoundedInt(
      obj.workerMaxOutputTokens,
      `${field}.workerMaxOutputTokens`,
      1,
      FUSION_WORKER_MAX_OUTPUT_TOKENS_MAX,
    );
  }
  if (obj.workerMaxSteps !== undefined) {
    out.workerMaxSteps = parseBoundedInt(
      obj.workerMaxSteps,
      `${field}.workerMaxSteps`,
      1,
      1000,
    );
  }
  if (obj.workerTimeoutMs !== undefined) {
    out.workerTimeoutMs = parseBoundedInt(
      obj.workerTimeoutMs,
      `${field}.workerTimeoutMs`,
      1_000,
      86_400_000,
    );
  }
  if (obj.reviewStallSteps !== undefined) {
    out.reviewStallSteps = parseBoundedInt(
      obj.reviewStallSteps,
      `${field}.reviewStallSteps`,
      0,
      FUSION_REVIEW_STALL_STEPS_MAX,
    );
  }
  if (obj.turnBudgetUsd !== undefined) {
    out.turnBudgetUsd = parseBoundedNumber(
      obj.turnBudgetUsd,
      `${field}.turnBudgetUsd`,
      0,
      FUSION_TURN_BUDGET_USD_MAX,
    );
  }
  // ATO-1241: a value a newer build added to these three is left unset (off).
  if (obj.escalation !== undefined && !isSetAsideString(
    obj.escalation, FUSION_ESCALATION_MODES, `${field}.escalation`, undefined,
  )) {
    if (
      typeof obj.escalation !== "string" ||
      !FUSION_ESCALATION_MODES.includes(obj.escalation as FusionEscalationMode)
    ) {
      throw new ConfigValidationError(
        `${field}.escalation`,
        `expected ${FUSION_ESCALATION_MODES.join("|")}`,
      );
    }
    out.escalation = obj.escalation as FusionEscalationMode;
  }
  if (obj.escalationChain !== undefined) {
    out.escalationChain = parseChain(obj.escalationChain, providers, `${field}.escalationChain`);
  }
  if (obj.escalationTriggers !== undefined) {
    out.escalationTriggers = parseEscalationTriggers(
      obj.escalationTriggers, `${field}.escalationTriggers`,
    );
  }
  if (obj.escalationReplace !== undefined) {
    if (typeof obj.escalationReplace !== "boolean") {
      throw new ConfigValidationError(
        `${field}.escalationReplace`,
        "expected boolean",
      );
    }
    out.escalationReplace = obj.escalationReplace;
  }
  if (obj.escalationProvider !== undefined) {
    out.escalationProvider = parseLegProviderId(
      obj.escalationProvider,
      providers,
      `${field}.escalationProvider`,
    );
  }
  if (obj.escalationMaxUsd !== undefined) {
    out.escalationMaxUsd = parseBoundedNumber(
      obj.escalationMaxUsd,
      `${field}.escalationMaxUsd`,
      0,
      1_000,
    );
  }
  if (obj.judge !== undefined && !isSetAsideString(obj.judge, FUSION_JUDGE_MODES, `${field}.judge`, undefined)) {
    if (obj.judge !== "off" && obj.judge !== "on") {
      throw new ConfigValidationError(`${field}.judge`, "expected off|on");
    }
    out.judge = obj.judge;
  }
  if (obj.judgeEvidence !== undefined) {
    const key = field + ".judgeEvidence";
    const e = obj.judgeEvidence as Record<string, unknown>;
    if (!e || typeof e !== "object" || Array.isArray(e) ||
        Object.keys(e).some(k => !["fileChars","totalChars","instructionChars","maxOutputTokens","recover","maxActions"].includes(k)) ||
        typeof e.recover !== "boolean") {
      throw new ConfigValidationError(key, "invalid judge evidence options");
    }
    const fileChars = parseBoundedInt(e.fileChars, key+".fileChars", 512, 80000);
    out.judgeEvidence = {
      fileChars, totalChars: parseBoundedInt(e.totalChars, key+".totalChars", fileChars, 240000),
      instructionChars: parseBoundedInt(e.instructionChars, key+".instructionChars", 512, 80000),
      maxOutputTokens: parseBoundedInt(e.maxOutputTokens, key+".maxOutputTokens", 512, 8192),
      recover:e.recover,
      ...(e.maxActions===undefined?{}:{maxActions:parseBoundedInt(e.maxActions,key+".maxActions",16,256)}),
    };
  }
  if (obj.judgeProvider !== undefined) {
    out.judgeProvider = parseLegProviderId(
      obj.judgeProvider,
      providers,
      `${field}.judgeProvider`,
    );
  }
  if (obj.autoReplan !== undefined) {
    out.autoReplan = parseBoundedInt(
      obj.autoReplan,
      `${field}.autoReplan`,
      0,
      FUSION_AUTO_REPLAN_MAX,
    );
  }
  if (obj.isolation !== undefined && !isSetAsideString(obj.isolation, FUSION_ISOLATION_MODES, `${field}.isolation`, undefined)) {
    if (obj.isolation !== "off" && obj.isolation !== "worktree") {
      throw new ConfigValidationError(
        `${field}.isolation`,
        "expected off|worktree",
      );
    }
    out.isolation = obj.isolation;
  }
  if (obj.maxRoundsPerTurn !== undefined) {
    out.maxRoundsPerTurn = parseBoundedInt(
      obj.maxRoundsPerTurn,
      `${field}.maxRoundsPerTurn`,
      0,
      FUSION_MAX_ROUNDS_PER_TURN_MAX,
    );
  }
  if (obj.maxTasksPerTurn !== undefined) {
    out.maxTasksPerTurn = parseBoundedInt(
      obj.maxTasksPerTurn,
      `${field}.maxTasksPerTurn`,
      0,
      FUSION_MAX_TASKS_PER_TURN_MAX,
    );
  }
  if (obj.turnTimeBudgetMs !== undefined) {
    out.turnTimeBudgetMs = parseBoundedInt(
      obj.turnTimeBudgetMs,
      `${field}.turnTimeBudgetMs`,
      0,
      86_400_000,
    );
  }
  if (obj.roles !== undefined) {
    out.roles = parseRoles(obj.roles, providers, `${field}.roles`);
  }
  if (obj.roleModels !== undefined) {
    out.roleModels = parseRoleModels(obj.roleModels, `${field}.roleModels`);
  }
  if (obj.mixLocalModels !== undefined) {
    if (typeof obj.mixLocalModels !== "boolean") {
      throw new ConfigValidationError(
        `${field}.mixLocalModels`,
        "expected boolean",
      );
    }
    out.mixLocalModels = obj.mixLocalModels;
  }
  if (obj.autoPlace !== undefined) {
    if (typeof obj.autoPlace !== "boolean") {
      throw new ConfigValidationError(`${field}.autoPlace`, "expected boolean");
    }
    out.autoPlace = obj.autoPlace;
  }
  if (obj.autoPlaceProvider !== undefined) {
    out.autoPlaceProvider = parseLegProviderId(
      obj.autoPlaceProvider,
      providers,
      `${field}.autoPlaceProvider`,
    );
  }
  if (obj.outcomeJournal !== undefined) {
    if (typeof obj.outcomeJournal !== "boolean") {
      throw new ConfigValidationError(
        `${field}.outcomeJournal`,
        "expected boolean",
      );
    }
    out.outcomeJournal = obj.outcomeJournal;
  }
  if (obj.taskTree !== undefined) {
    out.taskTree = parseTaskTree(obj.taskTree, `${field}.taskTree`);
  }
  return out;
}

function parseRoles(
  raw: unknown,
  providers: ReadonlyArray<RunModeProviderRef>,
  field: string,
): FusionRoleProviders {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigValidationError(field, "expected object");
  }
  const out: FusionRoleProviders = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!FUSION_ROLES.includes(key as FusionRole)) {
      // ATO-1241: a role a newer build added; `keepSetAsideConfigValues` keeps its pin on a write.
      emitConfigNoticeOnce(
        `[atomic-agent] ${field}.${key} is a role this build does not know (a newer app may have written it); it is not used here — update atomic-agent to use it`,
      );
      continue;
    }
    out[key as FusionRole] = parseLegProviderId(
      value,
      providers,
      `${field}.${key}`,
    );
  }
  return out;
}

function parseRoleModels(raw: unknown, field: string): FusionRoleModelPins {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigValidationError(field, "expected object");
  }
  const out: FusionRoleModelPins = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!FUSION_ROLES.includes(key as FusionRole)) {
      // Same as an unknown key in `roles` (ATO-1241): skipped, kept on a write.
      emitConfigNoticeOnce(
        `[atomic-agent] ${field}.${key} is a role this build does not know (a newer app may have written it); it is not used here. Update atomic-agent to use it.`,
      );
      continue;
    }
    out[key as FusionRole] = parseOptionalLabel(value, `${field}.${key}`);
  }
  return out;
}

function parseChain(raw: unknown, providers: ReadonlyArray<RunModeProviderRef>, field: string): AdvisorChain {
  const fail = (): never => { throw new ConfigValidationError(field, "expected pinned worker, two advisors, one bounded replacement and handBack"); };
  const record = (value: unknown, keys: string[]): Record<string, unknown> => {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) return fail();
    return value as Record<string, unknown>;
  };
  const model = (value: unknown): string =>
    typeof value === "string" && /^[a-zA-Z0-9._:/-]{1,160}$/.test(value) ? value : fail();
  const c = record(raw, ["enabled", "workerProvider", "workerModel", "stages"]);
  const stages = c.stages;
  if (typeof c.enabled !== "boolean" || !Array.isArray(stages) || stages.length !== 4) return fail();
  const workerProvider = parseLegProviderId(c.workerProvider, providers, field);
  const pin = (s: Record<string, unknown>) => {
    const providerId = parseLegProviderId(s.providerId, providers, field);
    if (providerId === workerProvider) return fail();
    return { providerId, model: model(s.model) };
  };
  const advisor = (n: number): AdvisorStage => {
    const s = record(stages[n], ["action", "providerId", "model", "mode", "maxSteps"]);
    if (s.action !== "advisor") return fail();
    if (s.mode !== undefined && s.mode !== "advice" && s.mode !== "operate") return fail();
    if (s.mode === "operate" && s.maxSteps === undefined) return fail();
    return {
      action: "advisor", ...pin(s),
      ...(s.mode === undefined ? {} : { mode: s.mode }),
      ...(s.maxSteps === undefined ? {} : { maxSteps: parseBoundedInt(s.maxSteps, field, 1, 30) }),
    };
  };
  const r = record(stages[2], ["action", "providerId", "model", "maxSteps", "timeoutMs"]);
  if (r.action !== "replace" || record(stages[3], ["action"]).action !== "handBack") return fail();
  return { enabled: c.enabled, workerProvider, workerModel: model(c.workerModel), stages: [
    advisor(0), advisor(1),
    { action: "replace", ...pin(r), maxSteps: parseBoundedInt(r.maxSteps, field, 1, 60),
      timeoutMs: parseBoundedInt(r.timeoutMs, field, 1000, 1800000) },
    { action: "handBack" },
  ] };
}

function parseEscalationTriggers(raw: unknown, field: string): FusionEscalationTriggers {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigValidationError(field, "expected object");
  }
  const obj = raw as Record<string, unknown>;
  const out: FusionEscalationTriggers = {};
  for (const key of ["readOnlySteps", "resumeReadOnlySteps", "sameResultSteps", "noSuccessSteps", "noSuccessMs", "sameTestFailures"] as const) {
    const value = obj[key];
    if (value === undefined) continue;
    const min = key === "sameResultSteps" ? 2 : key === "noSuccessMs" ? 1_000 : 1;
    const max = key === "noSuccessMs" ? 86_400_000 : 1_000;
    out[key] = value === 0 ? 0 : parseBoundedInt(value, `${field}.${key}`, min, max);
  }
  if (obj.firstAnswerCut !== undefined) {
    if (typeof obj.firstAnswerCut !== "boolean") {
      throw new ConfigValidationError(`${field}.firstAnswerCut`, "expected boolean");
    }
    out.firstAnswerCut = obj.firstAnswerCut;
  }
  if (obj.maxAutoAdvice !== undefined) {
    out.maxAutoAdvice = parseBoundedInt(obj.maxAutoAdvice, `${field}.maxAutoAdvice`, 1, 2);
  }
  return out;
}

function parseTaskTree(raw: unknown, field: string): UserFusionTaskTreeConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigValidationError(field, "expected object");
  }
  const obj = raw as Record<string, unknown>;
  const out: UserFusionTaskTreeConfig = {};
  if (obj.enabled !== undefined) {
    if (typeof obj.enabled !== "boolean") {
      throw new ConfigValidationError(`${field}.enabled`, "expected boolean");
    }
    out.enabled = obj.enabled;
  }
  if (obj.maxDepth !== undefined) {
    out.maxDepth = parseBoundedInt(
      obj.maxDepth,
      `${field}.maxDepth`,
      1,
      FUSION_TASK_TREE_MAX_DEPTH,
    );
  }
  if (obj.maxNodes !== undefined) {
    out.maxNodes = parseBoundedInt(
      obj.maxNodes,
      `${field}.maxNodes`,
      1,
      FUSION_TASK_TREE_MAX_NODES_MAX,
    );
  }
  return out;
}

/**
 * Validate the `llm.runMode` block against the sibling `llm.providers`
 * array. A pinned leg that names a provider which does not exist, or
 * one of the wrong kind, is a config error rather than a silent
 * degradation: the operator meant something specific.
 */
export function parseLlmRunModeConfig(
  raw: unknown,
  providers: ReadonlyArray<RunModeProviderRef>,
  field: string,
): UserLlmRunModeConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigValidationError(field, "expected object");
  }
  const obj = raw as Record<string, unknown>;
  const out: UserLlmRunModeConfig = {};
  // ATO-1241: a mode a newer build added is left unset, which resolves as before the block existed.
  if (obj.mode !== undefined && !isSetAsideString(obj.mode, RUN_MODE_NAMES, `${field}.mode`, undefined)) {
    const mode = obj.mode;
    if (
      typeof mode !== "string" ||
      !RUN_MODE_NAMES.includes(mode as RunModeName)
    ) {
      throw new ConfigValidationError(
        `${field}.mode`,
        `expected ${RUN_MODE_NAMES.join("|")}`,
      );
    }
    out.mode = mode as RunModeName;
  }
  if (obj.fusion !== undefined) {
    out.fusion = parseFusion(obj.fusion, providers, `${field}.fusion`);
  }
  const agentProfiles = parseAgentProfilesConfig(obj.agentProfiles, `${field}.agentProfiles`);
  if (agentProfiles !== undefined) out.agentProfiles = agentProfiles;
  return out;
}

/**
 * Drop fusion leg pins that name a provider being removed. The parser
 * refuses a pin to an unknown id, so leaving one behind would make the
 * file unreadable on the next start. A leg's model pin goes with its
 * provider pin: it named a model of the removed provider, and left
 * behind it would label and price the leg that takes over. The
 * escalation and judge pins (ATO-1264) go the same way; both fall back
 * to the orchestrator leg when unset, which is what the parser would
 * have chosen had they never been pinned. Returns the input untouched
 * when nothing is pinned to `removedId`.
 */
export function scrubRunModeProviderPins(
  runMode: UserLlmRunModeConfig | undefined,
  removedId: string,
): UserLlmRunModeConfig | undefined {
  if (!runMode?.fusion) return runMode;
  const {
    orchestratorProvider,
    orchestratorModel,
    workerProvider,
    workerModel,
    roles,
    roleModels,
    escalationProvider,
    escalationChain,
    control,
    judgeProvider,
    autoPlaceProvider,
    ...rest
  } = runMode.fusion;
  const keepOrchestrator = orchestratorProvider !== removedId;
  const keepWorker = workerProvider !== removedId;
  // A role pinned to the removed provider goes too (ATO-943); the task
  // tagged with it then runs on the worker leg.
  const keptRoles =
    roles === undefined
      ? undefined
      : (Object.fromEntries(
          Object.entries(roles).filter(([, id]) => id !== removedId),
        ) as FusionRoleProviders);
  const rolesChanged =
    roles !== undefined &&
    Object.keys(keptRoles ?? {}).length !== Object.keys(roles).length;
  // A role's model goes with its provider pin, as a leg's model does.
  const keptRoleModels =
    roleModels === undefined
      ? undefined
      : (Object.fromEntries(
          Object.entries(roleModels).filter(
            ([role]) => roles?.[role as FusionRole] !== removedId,
          ),
        ) as FusionRoleModelPins);
  const keepChain = escalationChain?.workerProvider !== removedId &&
    !escalationChain?.stages.some(s => s.action !== "handBack" && s.providerId === removedId);
  const keepEscalation = escalationProvider !== removedId;
  const keepControl = !control?.standby.includes(removedId);
  const clearSide = (removedId==="claude-cli" || removedId==="chatgpt-sub-2") &&
    !!(control?.judgeStandby || control?.advisorStandby);
  const updatedControl = control && {...control, standby:keepControl ? control.standby : []};
  if (updatedControl && clearSide) {
    delete updatedControl.judgeStandby;
    delete updatedControl.advisorStandby;
  }
  const keepJudge = judgeProvider !== removedId;
  // The auto-place target goes too (ATO-2813): unset, a task that does not
  // fit asks the person, which is what removing the only target means.
  const keepAutoPlace = autoPlaceProvider !== removedId;
  if (
    keepOrchestrator &&
    keepWorker &&
    !rolesChanged &&
    keepControl && !clearSide && keepChain && keepEscalation &&
    keepJudge &&
    keepAutoPlace
  ) {
    return runMode;
  }
  return {
    ...runMode,
    fusion: {
      ...rest,
      ...(keptRoles !== undefined && Object.keys(keptRoles).length > 0
        ? { roles: keptRoles }
        : {}),
      ...(keptRoleModels !== undefined && Object.keys(keptRoleModels).length > 0
        ? { roleModels: keptRoleModels }
        : {}),
      ...(updatedControl ? {control:updatedControl} : {}),
      ...(keepChain ? (escalationChain ? { escalationChain } : {}) : { escalation: "off" as const }),
      ...(escalationProvider && keepEscalation ? { escalationProvider } : {}),
      ...(judgeProvider && keepJudge ? { judgeProvider } : {}),
      ...(autoPlaceProvider && keepAutoPlace ? { autoPlaceProvider } : {}),
      ...(orchestratorProvider && keepOrchestrator
        ? { orchestratorProvider }
        : {}),
      ...(orchestratorModel !== undefined && keepOrchestrator
        ? { orchestratorModel }
        : {}),
      ...(workerProvider && keepWorker ? { workerProvider } : {}),
      ...(workerModel !== undefined && keepWorker ? { workerModel } : {}),
    },
  };
}
