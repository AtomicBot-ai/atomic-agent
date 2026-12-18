import type { AgentLoopEvent } from "../../agent/agent-contract.js";
import { classifyFailure, LlmFailure, type LlmFailureCategory } from "../../llm/reliability/index.js";

/**
 * Why a turn failed (ATO-4753), for `message_sent`'s `error_category`:
 * the category the loop announced on `loop_failed`, else, for a turn
 * that threw a typed `LlmFailure`, that failure's own category. Any
 * other throw (a hook refusal, a full disk on save) carries no category:
 * guessing `tool` for it would mislabel it. Category words only; the
 * error's text never leaves here.
 */
export interface TurnErrorCategoryWatch {
  /** Feed every loop event of the turn here. */
  observe(event: AgentLoopEvent): void;
  /** The category of the turn's `loop_failed`, when one was emitted. */
  category(): LlmFailureCategory | undefined;
}

export function createTurnErrorCategoryWatch(): TurnErrorCategoryWatch {
  let category: LlmFailureCategory | undefined;
  return {
    observe(event) {
      if (event.type === "loop_failed") category = event.category;
    },
    category: () => category,
  };
}

/**
 * The error field of a `message_sent` for a turn that ended with
 * `outcome`: only on `failed`. `thrown` is the value a turn that did not
 * resolve threw; the loop's own announcement wins over it, and only a
 * typed `LlmFailure` names a category of its own.
 */
export function errorCategoryFieldsFor(
  outcome: string,
  watch: TurnErrorCategoryWatch,
  thrown?: { error: unknown },
): { errorCategory?: LlmFailureCategory } {
  if (outcome !== "failed") return {};
  const announced = watch.category();
  if (announced) return { errorCategory: announced };
  if (thrown && thrown.error instanceof LlmFailure) return { errorCategory: thrown.error.category };
  return {};
}

/**
 * The `outcome` of a turn that threw instead of resolving: `cancelled`
 * when it was stopped (its signal aborted, or the throw is an abort,
 * e.g. a turn stopped while still queued behind another), else `failed`.
 */
export function thrownTurnOutcome(
  error: unknown,
  signal: AbortSignal | undefined,
): "cancelled" | "failed" {
  if (signal?.aborted) return "cancelled";
  return classifyFailure(error) === "cancelled" ? "cancelled" : "failed";
}
