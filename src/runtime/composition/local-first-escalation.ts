import type { AgentLoopEvent } from "../../agent/agent-contract.js";
import type { ProviderFallbackChain } from "../../llm/fallback/index.js";
import type { LlmFallbackConfig } from "../../llm/provider/registry/provider-types.js";
import type { StructuredLogger } from "../../tracing/structured-logger.js";
import { createWeakAnswerWatch, weakAnswerReason, type WeakAnswerWatch } from "./local-first-weak-answer.js";

/**
 * The cloud part of a local-first turn (ATO-2434): a weak local answer
 * goes on in the cloud mid-turn, and the cloud spend of such turns has a
 * per-turn and a per-day ceiling.
 *
 * `begin` is called by `executeTurn` when the cascade put the local link
 * first for the turn (`routeTurnProvider`), `end` when the turn is over.
 * `observe` sees every loop event of the session (bootstrap's loop
 * `onEvent`); the first weak-answer sign (`local-first-weak-answer.ts`)
 * while the turn is still on its local head moves the session's chain
 * to the next link for the rest of the turn
 * (`ProviderFallbackChain.escalateTurnHead`), announced like a fallover.
 */
export interface LocalFirstEscalation {
  begin(sessionId: string, headId: string): void;
  end(sessionId: string): void;
  observe(sessionId: string | undefined, event: AgentLoopEvent): void;
}

export interface LocalFirstEscalationDeps {
  chain: Pick<ProviderFallbackChain, "escalateTurnHead" | "standingOverrideFor">;
  logger: Pick<StructuredLogger, "info">;
}

export function createLocalFirstEscalation(deps: LocalFirstEscalationDeps): LocalFirstEscalation {
  const turns = new Map<string, { headId: string; watch: WeakAnswerWatch }>();
  return {
    begin(sessionId, headId) {
      turns.set(sessionId, { headId, watch: createWeakAnswerWatch() });
    },
    end(sessionId) {
      turns.delete(sessionId);
    },
    observe(sessionId, event) {
      if (sessionId === undefined) return;
      const turn = turns.get(sessionId);
      if (turn === undefined) return;
      const signal = turn.watch.observe(event);
      if (signal === null) return;
      turns.delete(sessionId);
      // A provider failure already moved the turn: nothing to escalate.
      if (deps.chain.standingOverrideFor(sessionId) !== turn.headId) return;
      const to = deps.chain.escalateTurnHead(sessionId, weakAnswerReason(signal));
      if (to === null) return;
      deps.logger.info("local-first cascade: weak local answer, turn goes on in the cloud", {
        sessionId,
        signal,
        providerId: to,
      });
    },
  };
}

/**
 * The loop's `onEvent` with the watch in front: the watch sees the event
 * (and may move the chain) before it is fanned out.
 */
export function withLocalFirstWatch(
  escalation: Pick<LocalFirstEscalation, "observe">,
  sessionIdOf: () => string | undefined,
  emit: (event: AgentLoopEvent) => void,
): (event: AgentLoopEvent) => void {
  return (event) => {
    escalation.observe(sessionIdOf(), event);
    emit(event);
  };
}

/** What a local-first turn may do in the cloud. */
export interface LocalFirstTurnPolicy {
  /** Hand a weak local answer to the cloud. */
  escalate: boolean;
  /** The turn's spend ceiling, USD, when one applies. */
  maxCostUsd?: number;
  /**
   * The setting that set `maxCostUsd`: the smallest cap wins, and the
   * stop message names it as the one to raise (ATO-2802).
   */
  maxCostSetting?: LocalFirstCostSetting;
}

/** The config keys a local-first turn's ceiling can come from. */
export type LocalFirstCostSetting =
  | "llm.fallback.localFirstMaxTurnUsd"
  | "llm.fallback.localFirstMaxDayUsd"
  | "agent.task.maxCostUsd";

/**
 * The smallest ceiling the loop honours: `0` means "no cap" there, so a
 * spent day budget is a ceiling of a fraction of a cent, reached by the
 * first priced step (the loop checks after each step).
 */
export const SPENT_BUDGET_CEILING_USD = 0.000001;

/**
 * The cloud allowance of a local-first turn. `escalate` follows
 * `localFirstEscalate` (default true) and is off once today's spend
 * reaches `localFirstMaxDayUsd`. The ceiling is the smallest of
 * `localFirstMaxTurnUsd`, what is left of `localFirstMaxDayUsd` today,
 * and the turn's own task ceiling (`taskMaxCostUsd`, `0` = none). Local
 * steps are unpriced, so only the cloud part counts.
 */
export function localFirstTurnPolicy(input: {
  fallback: Pick<LlmFallbackConfig, "localFirstEscalate" | "localFirstMaxTurnUsd" | "localFirstMaxDayUsd"> | undefined;
  todayUsd: number | undefined;
  taskMaxCostUsd: number | undefined;
}): LocalFirstTurnPolicy {
  const fallback = input.fallback ?? {};
  const dayCap = fallback.localFirstMaxDayUsd;
  const left = dayCap === undefined ? undefined : dayCap - (input.todayUsd ?? 0);
  const candidates: Array<{ usd: number | undefined; setting: LocalFirstCostSetting }> = [
    // The day cap is listed first: on a tie it names the stop, because a
    // spent day is not fresh on the next turn while a per-turn cap is.
    { usd: left, setting: "llm.fallback.localFirstMaxDayUsd" },
    { usd: fallback.localFirstMaxTurnUsd, setting: "llm.fallback.localFirstMaxTurnUsd" },
    {
      usd: input.taskMaxCostUsd !== undefined && input.taskMaxCostUsd > 0 ? input.taskMaxCostUsd : undefined,
      setting: "agent.task.maxCostUsd",
    },
  ];
  const caps = candidates.filter(
    (c): c is { usd: number; setting: LocalFirstCostSetting } => c.usd !== undefined && Number.isFinite(c.usd),
  );
  const escalate = fallback.localFirstEscalate !== false && (left === undefined || left > 0);
  if (caps.length === 0) return { escalate };
  // The smallest cap is the one that will stop the turn; on a tie the
  // first listed names it (the day cap, then the per-turn cap).
  const binding = caps.reduce((min, c) => (c.usd < min.usd ? c : min));
  return {
    escalate,
    maxCostUsd: Math.max(binding.usd, SPENT_BUDGET_CEILING_USD),
    maxCostSetting: binding.setting,
  };
}
