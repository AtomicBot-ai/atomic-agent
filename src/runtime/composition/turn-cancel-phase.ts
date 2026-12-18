import type { AgentLoopEvent } from "../../agent/agent-contract.js";
import { turnCancelBy, type TurnCancelBy } from "../../agent/turn-cancel-reason.js";

/**
 * What a turn was doing when it was stopped (ATO-4565), for
 * `message_sent`'s `cancel_phase`. The names and the rules are the
 * desktop's `chat_turn_ui.cancel_phase` (ATO-1026, desktop
 * `analytics/chat-turns.ts` `phaseAfter`), so a dashboard can read both
 * surfaces with one breakdown:
 *
 *  - `waiting_first`: nothing came back yet. The "stopped before the
 *    first token" case: the provider was still reading the prompt.
 *  - `provider_wait`: parked on a provider outage.
 *  - `tool`: a tool call was parsed or is running (an approval prompt
 *    for that call reads as `tool`; the terminal has no loop event for it).
 *  - `waiting_next`: a tool answered, the next step had not started
 *    producing yet.
 *  - `generating`: the model was producing output.
 *
 * Enum values only, never content.
 */
export const TURN_CANCEL_PHASES = [
  "waiting_first",
  "provider_wait",
  "tool",
  "waiting_next",
  "generating",
] as const;
export type TurnCancelPhase = (typeof TURN_CANCEL_PHASES)[number];

export interface TurnCancelPhaseWatch {
  /** Feed every loop event of the turn here. */
  observe(event: AgentLoopEvent): void;
  /** The phase the turn is in now. */
  phase(): TurnCancelPhase;
}

export function createTurnCancelPhaseWatch(): TurnCancelPhaseWatch {
  let phase: TurnCancelPhase = "waiting_first";
  let worked = false;
  return {
    observe(event) {
      const next = phaseAfter(event, worked);
      if (next === null) return;
      if (next !== "waiting_first" && next !== "provider_wait") worked = true;
      phase = next;
    },
    phase: () => phase,
  };
}

function phaseAfter(event: AgentLoopEvent, worked: boolean): TurnCancelPhase | null {
  switch (event.type) {
    case "provider_waiting":
      return "provider_wait";
    case "provider_recovered":
      return worked ? "waiting_next" : "waiting_first";
    case "tool_progress":
      return "tool";
    case "llm_event":
      switch (event.event.type) {
        case "first_token":
        case "assistant_delta":
        case "reasoning_delta":
        case "reasoning":
        case "llm_completed":
          return "generating";
        case "tool_call_parsed":
          return "tool";
        case "tool_call_executed":
          return "waiting_next";
        default:
          return null;
      }
    default:
      return null;
  }
}

/**
 * The cancel fields of a `message_sent` for a turn that ended with
 * `outcome`: both only on a cancelled turn, `cancel_by` only when the
 * host said who stopped it.
 */
export function cancelFieldsFor(
  outcome: string,
  signal: AbortSignal | undefined,
  watch: TurnCancelPhaseWatch,
): { cancelPhase?: TurnCancelPhase; cancelBy?: TurnCancelBy } {
  if (outcome !== "cancelled") return {};
  const by = turnCancelBy(signal);
  return { cancelPhase: watch.phase(), ...(by ? { cancelBy: by } : {}) };
}
