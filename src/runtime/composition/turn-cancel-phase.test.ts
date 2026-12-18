import { describe, expect, it } from "vitest";
import type { AgentLoopEvent } from "../../agent/agent-contract.js";
import { TurnCancelledError } from "../../agent/turn-cancel-reason.js";
import { cancelFieldsFor, createTurnCancelPhaseWatch } from "./turn-cancel-phase.js";

const step = (event: object): AgentLoopEvent =>
  ({ type: "llm_event", event }) as unknown as AgentLoopEvent;

function phaseAfter(events: AgentLoopEvent[]): string {
  const watch = createTurnCancelPhaseWatch();
  for (const event of events) watch.observe(event);
  return watch.phase();
}

describe("turn cancel phase (ATO-4565)", () => {
  it("is waiting_first until anything comes back", () => {
    expect(phaseAfter([])).toBe("waiting_first");
    expect(phaseAfter([step({ type: "prompt_built" }), step({ type: "step_started" })])).toBe("waiting_first");
  });

  it("is generating once the first token arrives", () => {
    expect(phaseAfter([step({ type: "first_token", stepIndex: 0 })])).toBe("generating");
    expect(phaseAfter([step({ type: "reasoning_delta", stepIndex: 0, text: "x" })])).toBe("generating");
  });

  it("follows a tool call and its answer", () => {
    const parsed = step({ type: "tool_call_parsed" });
    const executed = step({ type: "tool_call_executed" });
    expect(phaseAfter([parsed])).toBe("tool");
    expect(phaseAfter([parsed, executed])).toBe("waiting_next");
  });

  it("names a provider outage and goes back to the right wait after it", () => {
    const waiting = { type: "provider_waiting" } as unknown as AgentLoopEvent;
    const recovered = { type: "provider_recovered" } as unknown as AgentLoopEvent;
    expect(phaseAfter([waiting])).toBe("provider_wait");
    expect(phaseAfter([waiting, recovered])).toBe("waiting_first");
    expect(phaseAfter([step({ type: "first_token", stepIndex: 0 }), waiting, recovered])).toBe("waiting_next");
  });

  it("reports the fields on a cancelled turn only, cancel_by only when the host said", () => {
    const watch = createTurnCancelPhaseWatch();
    const stopped = new AbortController();
    stopped.abort(new TurnCancelledError("app"));
    expect(cancelFieldsFor("reply", stopped.signal, watch)).toEqual({});
    expect(cancelFieldsFor("cancelled", stopped.signal, watch)).toEqual({ cancelPhase: "waiting_first", cancelBy: "app" });
    const bare = new AbortController();
    bare.abort();
    expect(cancelFieldsFor("cancelled", bare.signal, watch)).toEqual({ cancelPhase: "waiting_first" });
    expect(cancelFieldsFor("cancelled", undefined, watch)).toEqual({ cancelPhase: "waiting_first" });
  });
});
