import type { AgentLoopEvent } from "../../agent/agent-contract.js";
import { classifyFailure, type LlmFailureCategory } from "../../llm/reliability/index.js";

/**
 * Why a turn failed (ATO-4753), for `message_sent`'s `error_category`:
 * the category the loop announced on `loop_failed`, else, for a turn
 * that threw, the category `classifyFailure` gives the thrown value.
 * Category words only; the error's text never leaves here.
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
 * resolve threw; the loop's own announcement wins over it.
 */
export function errorCategoryFieldsFor(
  outcome: string,
  watch: TurnErrorCategoryWatch,
  thrown?: { error: unknown },
): { errorCategory?: LlmFailureCategory } {
  if (outcome !== "failed") return {};
  const category = watch.category() ?? (thrown ? classifyFailure(thrown.error) : undefined);
  return category ? { errorCategory: category } : {};
}
