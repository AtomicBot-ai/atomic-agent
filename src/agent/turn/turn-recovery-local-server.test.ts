import { describe, expect, it } from "vitest";
import { TransportError } from "../../llm/index.js";
import { attachFailingLink } from "../../llm/fallback/failed-attempts.js";
import {
  LOCAL_SERVER_NOT_ANSWERING_CODE,
  LocalServerNotAnsweringError,
  type LocalServerIdentity,
} from "../../llm/reliability/local-server-not-answering.js";
import { createEmptySessionState } from "../../session/session-state.js";
import type { AgentLoopEvent } from "../agent-contract.js";
import { recoverTurnStep, type TurnRecoveryContext } from "./turn-recovery.js";
import { createTurnLoopState } from "./turn-state.js";

/**
 * ATO-4038: Ollama or LM Studio on this machine refused the connection.
 * The waiting line and the failure name the app, its address and how to
 * start it; the wait itself is unchanged.
 */
function context(overrides: Partial<TurnRecoveryContext> = {}): TurnRecoveryContext {
  return {
    state: createEmptySessionState({ id: "ollama", workingDir: "/work" }),
    options: { maxSteps: 4, signal: new AbortController().signal },
    stepIndex: 0,
    finalizationStep: false,
    noticeForThisStep: undefined,
    effectiveTransport: "native_tools",
    requestDeadline: { dispose() {}, fired: () => false },
    resumesStoppedTask: false,
    taskStartedAt: 0,
    durationCeilingMs: 1_000_000,
    providerWaitCfg: { enabled: true, maxWaitMs: 300_000 },
    recoveryStepAvailable: () => true,
    ...overrides,
  };
}

const OLLAMA: LocalServerIdentity = { app: "ollama", url: "http://localhost:11434" };
const describeLocalServer = (id: string | undefined) => (id === "ollama" ? OLLAMA : null);

function failure(link: string, code: string): TransportError {
  const err = new TransportError("fetch failed", null, "http://localhost:11434/v1/chat/completions", {
    cause: Object.assign(new Error(`connect ${code} 127.0.0.1:11434`), { code }),
  });
  attachFailingLink(err, link);
  return err;
}

const SENTENCE = "Ollama isn't answering at http://localhost:11434. Open Ollama, or start it with: atomic-agent local-servers start ollama";

describe("turn recovery: Ollama / LM Studio not answering (ATO-4038)", () => {
  it("the waiting line names the app and how to start it, and the turn still waits", () => {
    const events: AgentLoopEvent[] = [];
    const decision = recoverTurnStep(failure("ollama", "ECONNREFUSED"), context(), { describeLocalServer, onEvent: (e) => events.push(e) }, createTurnLoopState());
    expect(decision.kind).toBe("wait");
    const waiting = events.find((e) => e.type === "provider_waiting");
    expect(waiting && "reason" in waiting ? waiting.reason : null).toBe(SENTENCE);
  });

  it("once the wait is spent the turn fails with the same sentence, the refusal kept as cause", () => {
    const turn = createTurnLoopState();
    turn.outageWaitedMs = 300_000;
    const err = failure("ollama", "ECONNREFUSED");
    const decision = recoverTurnStep(err, context(), { describeLocalServer }, turn);
    expect(decision.kind).toBe("failure");
    if (decision.kind !== "failure") return;
    expect(decision.category).toBe("transport");
    expect(decision.runError).toBeInstanceOf(LocalServerNotAnsweringError);
    expect(decision.runError.message).toBe(SENTENCE);
    expect((decision.runError as LocalServerNotAnsweringError).reasonCode).toBe(LOCAL_SERVER_NOT_ANSWERING_CODE);
    expect((decision.runError as { cause?: unknown }).cause).toBe(err);
  });

  it("leaves other links, other errnos and embedders without the dependency on the plain error", () => {
    const spent = () => { const t = createTurnLoopState(); t.outageWaitedMs = 300_000; return t; };
    for (const [err, deps] of [
      [failure("openrouter", "ECONNREFUSED"), { describeLocalServer }],
      [failure("ollama", "ETIMEDOUT"), { describeLocalServer }],
      [failure("ollama", "ECONNREFUSED"), {}],
    ] as const) {
      const decision = recoverTurnStep(err, context(), deps, spent());
      expect(decision.kind).toBe("failure");
      if (decision.kind !== "failure") continue;
      expect(decision.runError).not.toBeInstanceOf(LocalServerNotAnsweringError);
      expect(decision.runError.message).toBe("fetch failed");
    }
  });
});
