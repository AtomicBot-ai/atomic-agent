import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { RunTurnResult } from "../../agent/agent-loop.js";
import type { AgentLoopEvent } from "../../agent/agent-contract.js";
import type { SessionState } from "../../session/session-state.js";
import type { FusionWorkerMeta } from "../../session/fusion-worker-session.js";
import { createEmptySessionState } from "../../session/session-state.js";
import { FUSION_WORKER_ID_PREFIX } from "../../session/fusion-worker-session.js";
import type { FusionEscalationTarget } from "../../llm/run-mode/index.js";
import { runWorkerTasks, type WorkerRunnerDeps } from "./worker-runner.js";
import { FusionLiveWorkers, type EscalationComplete } from "./escalation.js";
import type { DelegateTask } from "./delegate-args.js";

type TurnOptions = Parameters<WorkerRunnerDeps["runTurn"]>[2];

const TARGET: FusionEscalationTarget = {
  providerId: "cloud",
  model: "big",
  auto: true,
  replace: false,
  maxUsd: 0.25,
};
const PRICING = { input: 1, output: 4 };
const TASK: DelegateTask[] = [{ id: "t0", title: "T0", instructions: "write a.txt" }];
const BASE = {
  parentSessionId: "s-parent",
  providerId: "local",
  workerModel: "small",
  workerMaxSteps: 20,
  workerTimeoutMs: 600_000,
  maxWorkers: 1,
};

/** One completed step whose only result is the same failing read. */
function sameStep(hook: TurnOptions["eventHook"], i: number): void {
  hook?.({
    type: "llm_event",
    event: {
      type: "tool_call_executed",
      result: { tool: "os.fs.read", status: "error", summary: "not found: a.txt", details: {} },
    },
  } as never);
  hook?.({ type: "step_finished", stepIndex: i, summary: "", durationMs: 1 } as AgentLoopEvent);
}

function done(): RunTurnResult {
  return {
    session: createEmptySessionState({ id: "s-x", workingDir: "/repo" }),
    reason: "reply",
    stepCount: 3,
  } as RunTurnResult;
}

function harness(
  runTurn: (session: SessionState, options: TurnOptions) => Promise<RunTurnResult>,
  extra: Partial<WorkerRunnerDeps> = {},
) {
  let minted = 0;
  const events: AgentLoopEvent[] = [];
  const steers: string[] = [];
  const calls: string[] = [];
  const complete: EscalationComplete = async ({ providerId }) => {
    calls.push(providerId);
    return {
      content: "Stop reading a.txt; it does not exist yet. Write it with os.fs.write.",
      usage: { promptTokens: 1_000, completionTokens: 200, totalTokens: 1_200 },
    };
  };
  const deps: WorkerRunnerDeps = {
    runTurn: (session, _msg, options) => runTurn(session, options),
    createEphemeralSession: (meta: FusionWorkerMeta) => {
      minted += 1;
      return createEmptySessionState({
        id: `${FUSION_WORKER_ID_PREFIX}${minted}`,
        workingDir: "/repo",
        metadata: { fusionWorker: { ...meta } },
      });
    },
    approvals: { setSessionPolicy: () => {}, clearSessionPolicy: () => {} },
    emitEvent: (_id, event) => events.push(event),
    workingDir: "/repo",
    escalationComplete: complete,
    steerWorker: (_id, text) => {
      steers.push(text);
      return true;
    },
    ...extra,
  };
  return { deps, events, steers, calls };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("configurable automatic advisor triggers", () => {
  const disabled = { sameResultSteps: 0, readOnlySteps: 0 };
  const run = (h: ReturnType<typeof harness>, triggers: FusionEscalationTarget["triggers"]) =>
    runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, triggers }, pricing: PRICING },
    });

  it.each([6, 12, 0])("uses the read-only threshold %i independently of repeats", async (limit) => {
    const h = harness(async (_s, options) => {
      for (let i = 1; i <= 14; i += 1) {
        sameStep(options.eventHook, i);
        expect(h.calls).toHaveLength(limit && i >= limit ? 1 : 0);
      }
      await flush();
      return done();
    });
    await run(h, { sameResultSteps: 0, ...(limit === 6 ? {} : { readOnlySteps: limit }) });
  });

  it("keeps the original hand-back rule with automatic stall triggers disabled", async () => {
    const h = harness(async (_s, options) => {
      for (let i = 0; i < 4; i += 1) sameStep(options.eventHook, i);
      expect(options.signal?.aborted).toBe(true);
      return { ...done(), reason: "cancelled", stepCount: 4 };
    });
    const [row] = await runWorkerTasks(h.deps, {
      ...BASE, workerMaxSteps: 8, tasks: [{ ...TASK[0]!, files: ["a.txt"] }],
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, triggers: disabled }, pricing: PRICING },
    });
    expect(h.calls).toHaveLength(0);
    expect(row!.status).toBe("needs_orchestrator");
  });

  it("does not ask for late advice when a failed tool returns after cancellation", async () => {
    const controller = new AbortController();
    const h = harness(async (_s, { eventHook }) => {
      controller.abort();
      sameStep(eventHook, 1);
      return { ...done(), reason: "cancelled", stepCount: 1 };
    });
    await runWorkerTasks(h.deps, {
      ...BASE, tasks: TASK, signal: controller.signal,
      escalation: { target: { ...TARGET, triggers: { noSuccessSteps: 1 } }, pricing: PRICING },
    });
    expect(h.calls).toHaveLength(0);
  });

  it("waits for the configured number of identical outcomes", async () => {
    const h = harness(async (_s, options) => {
      for (let i = 0; i < 4; i += 1) sameStep(options.eventHook, i);
      expect(h.calls).toHaveLength(0);
      sameStep(options.eventHook, 4);
      await flush();
      return done();
    });
    const [row] = await run(h, { readOnlySteps: 0, sameResultSteps: 5 });
    expect(row!.notes?.join(" ")).toContain("same result 5×");
  });

  it("resets the failure streak on a successful read, even in a mixed step", async () => {
    const h = harness(async (_s, { eventHook }) => {
      sameStep(eventHook, 1);
      eventHook?.({ type: "llm_event", event: { type: "tool_call_executed",
        result: { tool: "os.fs.read", status: "ok", summary: "abc", details: {} } } } as never);
      sameStep(eventHook, 2);
      sameStep(eventHook, 3);
      expect(h.calls).toHaveLength(0);
      sameStep(eventHook, 4);
      await flush();
      return done();
    });
    const [row] = await run(h, { ...disabled, noSuccessSteps: 2 });
    expect(row!.notes?.join(" ")).toContain("no successful tool in 2 tool steps");
  });

  it("excludes queue time and checks elapsed time only after an unsuccessful tool step", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    try {
      const h = harness(async (_s, { eventHook }) => {
        clock.mockReturnValue(100_000);
        sameStep(eventHook, 1);
        clock.mockReturnValue(104_999);
        sameStep(eventHook, 2);
        clock.mockReturnValue(105_000);
        expect(h.calls).toHaveLength(0);
        sameStep(eventHook, 3);
        await flush();
        return done();
      });
      const [row] = await run(h, { ...disabled, noSuccessMs: 5_000 });
      expect(row!.notes?.join(" ")).toContain("no successful tool for at least 5000 ms");
    } finally {
      clock.mockRestore();
    }
  });

  it.each([true, false])("allows first-answer-cut advice to be switched off (%s)", async (enabled) => {
    const h = harness(async (_s, options) => {
      expect(options.maxOutputTokens).toBeGreaterThan(0);
      options.eventHook?.({ type: "llm_event", event: { type: "llm_completed",
        completion: { timing: { predictedTokens: options.maxOutputTokens } } } } as never);
      await flush();
      return done();
    });
    await runWorkerTasks(h.deps, {
      ...BASE, localTokensPerSecond: 1, workerMaxOutputTokens: 32_000,
      tasks: TASK, signal: new AbortController().signal,
      escalation: { target: { ...TARGET, triggers: enabled ? {} : { firstAnswerCut: false } } },
    });
    expect(h.calls).toHaveLength(enabled ? 1 : 0);
  });
});

describe("progressive advisor escalation", () => {
  const target: FusionEscalationTarget = {
    ...TARGET,
    triggers: { maxAutoAdvice: 2, readOnlySteps: 3, sameResultSteps: 3 },
  };
  const opts = () => ({
    ...BASE,
    tasks: TASK,
    signal: new AbortController().signal,
    escalation: { target, pricing: PRICING },
  });

  it("asks on three failures of the same verification with different errors and shares the existing limit", async () => {
    const h = harness(async (_s, { eventHook, signal }) => {
      for (let i = 1; i <= 9; i += 1) {
        eventHook?.({
          type: "llm_event",
          event: {
            type: "tool_call_parsed",
            batchIndex: 0,
            call: {
              tool: "verify.run",
              args: { kind: "command", cmd: "python", args: ["-m", "unittest", "tests.test_ir"], cwd: "cad" },
            },
          },
        } as never);
        eventHook?.({
          type: "llm_event",
          event: {
            type: "tool_call_executed",
            batchIndex: 0,
            result: {
              tool: "verify.run", status: "error", summary: `assertion failure at check ${i}`,
              details: { exitCode: 0, timedOut: false, checks: [{ ok: false }] },
            },
          },
        } as never);
        eventHook?.({ type: "step_finished", stepIndex: i, summary: "", durationMs: 1 });
        await flush();
        expect(h.calls).toHaveLength(Math.min(2, Math.floor(i / 3)));
        expect(signal?.aborted).toBe(i === 9);
      }
      return { ...done(), reason: "cancelled", stepCount: 9 };
    });
    const [row] = await runWorkerTasks(h.deps, {
      ...opts(),
      escalation: {
        target: {
          ...target,
          triggers: { maxAutoAdvice: 2, readOnlySteps: 0, sameResultSteps: 0, sameTestFailures: 3 },
        },
        pricing: PRICING,
      },
    });
    expect(row).toMatchObject({ status: "needs_orchestrator", stepCount: 9 });
    expect(row!.reply).toContain("same test failed 3 or more times");
    expect(h.steers).toHaveLength(2);
  });

  it("gives two hints on distinct stalls and hands the third back with findings", async () => {
    const prompts: string[] = [];
    const providers: string[] = [];
    const complete: EscalationComplete = async ({ prompt }) => {
      prompts.push(prompt);
      return {
        content: prompts.length === 1 ? "Write the missing module." : "Check the path from the repo root.",
        usage: { promptTokens: 1_000, completionTokens: 200, totalTokens: 1_200 },
      };
    };
    const h = harness(async (_s, options) => {
      providers.push(options.providerId ?? "");
      options.eventHook?.({
        type: "llm_event",
        event: {
          type: "tool_call_executed",
          result: { tool: "verify.run", status: "ok", summary: "focused check passed", details: {} },
        },
      } as never);
      options.eventHook?.({ type: "step_finished", stepIndex: 0, summary: "", durationMs: 1 });
      for (let i = 0; i < 9; i += 1) {
        sameStep(options.eventHook, i + 1);
        await flush();
        expect(prompts).toHaveLength(Math.min(2, Math.floor((i + 1) / 3)));
        expect(options.signal?.aborted).toBe(i === 8);
      }
      return { ...done(), reason: "cancelled", stepCount: 10 };
    }, { escalationComplete: complete });
    const options = opts();
    const [row] = await runWorkerTasks(h.deps, {
      ...options,
      escalation: { ...options.escalation, target: { ...target, replace: true } },
    });
    expect(providers).toEqual(["local"]);
    expect(prompts[0]).not.toContain("Advice already sent");
    expect(prompts[1]).toContain("Write the missing module.");
    expect(prompts[1]).toContain("not found: a.txt");
    expect(h.steers).toHaveLength(2);
    expect(row).toMatchObject({ status: "needs_orchestrator", stepCount: 10 });
    expect(row!.reply).toContain("handed back after 2 advice attempts");
    expect(row!.reply).toContain("stalled: same result 3× / read-only for 3 steps");
    expect(row!.reply).toContain("not found: a.txt");
    expect(row!.reply).toContain("Last command or check: verify.run ok: focused check passed");
    expect(row!.notes?.join("\n")).toContain("[advice 2/2], 1000 input / 200 output tokens");
  });

  it("starts a fresh observation window after a slow hint", async () => {
    let release!: () => void;
    let calls = 0;
    const complete: EscalationComplete = async () => {
      calls += 1;
      if (calls === 1) await new Promise<void>((resolve) => { release = resolve; });
      return { content: "Try a different approach." };
    };
    const h = harness(async (_s, options) => {
      for (let i = 0; i < 9; i += 1) sameStep(options.eventHook, i);
      expect(calls).toBe(1);
      release();
      await flush();
      sameStep(options.eventHook, 9);
      sameStep(options.eventHook, 10);
      expect(calls).toBe(1);
      sameStep(options.eventHook, 11);
      await flush();
      expect(calls).toBe(2);
      expect(options.signal?.aborted).toBe(false);
      return done();
    }, { escalationComplete: complete });
    await runWorkerTasks(h.deps, opts());
    expect(h.steers).toHaveLength(2);
  });

  it("counts a manual advice attempt toward the same two-attempt limit", async () => {
    const live = new FusionLiveWorkers();
    const h = harness(async (_s, options) => {
      await live.escalate("s-parent", "t0");
      for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
      await flush();
      expect(await live.escalate("s-parent", "t0")).toContain("already escalated 2 times");
      for (let i = 3; i < 6; i += 1) sameStep(options.eventHook, i);
      expect(options.signal?.aborted).toBe(true);
      return { ...done(), reason: "cancelled", stepCount: 6 };
    }, { liveWorkers: live });
    const [row] = await runWorkerTasks(h.deps, opts());
    expect(h.calls).toHaveLength(2);
    expect(row!.status).toBe("needs_orchestrator");
  });

  it("cancels a pending advisor call at the original worker deadline", async () => {
    vi.useFakeTimers();
    try {
      let adviceSignal: AbortSignal | undefined;
      const complete: EscalationComplete = async ({ signal }) => {
        adviceSignal = signal;
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
        return { content: "Late advice" };
      };
      const h = harness(async (_s, options) => {
        for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
        await new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve()));
        sameStep(options.eventHook, 3);
        return { ...done(), reason: "cancelled" };
      }, { escalationComplete: complete });
      const pending = runWorkerTasks(h.deps, { ...opts(), workerTimeoutMs: 60_000 });
      await vi.advanceTimersByTimeAsync(59_999);
      expect(adviceSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const [row] = await pending;
      expect(adviceSignal?.aborted).toBe(true);
      expect(h.steers).toHaveLength(0);
      expect(row!.status).toBe("timeout");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("advisor escalation of a stuck worker (ATO-942)", () => {
  it.each([undefined, 1])("asks once with maxAutoAdvice=%s and leaves the worker running", async (limit) => {
    const h = harness(async (_s, options) => {
      for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
      await flush();
      for (let i = 3; i < 9; i += 1) sameStep(options.eventHook, i);
      await flush();
      expect(options.signal?.aborted).toBe(false);
      return done();
    });
    const [row] = await runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: {
        target: { ...TARGET, ...(limit === undefined ? {} : { triggers: { maxAutoAdvice: limit } }) },
        pricing: PRICING,
      },
    });
    expect(h.calls).toEqual(["cloud"]);
    expect(h.steers[0]).toMatch(/Advice from a stronger model \(big\)/);
    // 1000 in at $1/M + 200 out at $4/M.
    expect(row!.notes?.join("\n")).toMatch(
      /escalated to big as advisor \(stalled: same result 3×\): \$0\.0018/,
    );
    const escalated = h.events.filter(
      (e) => e.type === "fusion_worker" && e.phase === "escalated",
    );
    expect(escalated.length).toBeGreaterThanOrEqual(2);
  });

  it("asks the escalation provider for the target's own model when it has one (ATO-1560)", async () => {
    const asked: Array<string | undefined> = [];
    const h = harness(
      async (_s, options) => {
        for (let i = 0; i < 6; i += 1) sameStep(options.eventHook, i);
        await flush();
        return done();
      },
      {
        escalationComplete: async ({ model }) => {
          asked.push(model);
          return { content: "Write a.txt with os.fs.write." };
        },
      },
    );
    await runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, turnModel: "big" }, pricing: PRICING },
    });
    expect(asked).toEqual(["big"]);
  });

  it("does nothing automatically when escalation is not turned on", async () => {
    const h = harness(async (_s, options) => {
      for (let i = 0; i < 6; i += 1) sameStep(options.eventHook, i);
      return done();
    });
    await runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, auto: false }, pricing: PRICING },
    });
    expect(h.calls).toEqual([]);
  });

  it("does not make a call whose worst case is over the escalation cap", async () => {
    const h = harness(async (_s, options) => {
      for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
      await flush();
      return done();
    });
    const [row] = await runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, maxUsd: 0.000001 }, pricing: PRICING },
    });
    expect(h.calls).toEqual([]);
    expect(row!.notes?.join("\n")).toMatch(/over the escalation cap/);
  });

  it("counts the escalation in the turn's spend and stops escalating once the cap is reached", async () => {
    const spent: number[] = [];
    const h = harness(async (_s, options) => {
      for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
      await flush();
      return done();
    });
    await runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: TARGET, pricing: PRICING },
      onEscalationSpend: (_t, usd) => spent.push(usd),
    });
    expect(spent[0]).toBeCloseTo(0.0018);

    const capped = harness(async (_s, options) => {
      for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
      await flush();
      return done();
    });
    await runWorkerTasks(capped.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: TARGET, pricing: PRICING },
      // The task itself was allowed to start; the cap is reached by then.
      shouldStart: (() => {
        let first = true;
        return () => {
          if (first) {
            first = false;
            return undefined;
          }
          return "the spend cap for this turn is reached";
        };
      })(),
    });
    expect(capped.calls).toEqual([]);
  });

  it("re-runs the task on the escalation model only behind the replace flag", async () => {
    const providers: string[] = [];
    const h = harness(async (_s, options) => {
      providers.push(options.providerId ?? "");
      if (options.providerId === "cloud") return done();
      for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
      await flush();
      for (let i = 3; i < 6; i += 1) sameStep(options.eventHook, i);
      // The replace abort lands here.
      return {
        session: createEmptySessionState({ id: "s-x", workingDir: "/repo" }),
        reason: options.signal?.aborted ? "cancelled" : "reply",
        stepCount: 6,
      } as RunTurnResult;
    });
    const [row] = await runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, replace: true }, pricing: PRICING },
    });
    expect(providers).toEqual(["local", "cloud"]);
    expect(row!.status).toBe("ok");
    expect(row!.notes?.join("\n")).toMatch(/re-run on big after the local worker stayed stuck/);
  });

  it("sends the re-run to the escalation provider with the escalation model, not the worker's (ATO-1653)", async () => {
    const asked: Array<{ providerId?: string; model?: string; hasModel: boolean }> = [];
    const stuckThenDone = async (_s: SessionState, options: TurnOptions): Promise<RunTurnResult> => {
      asked.push({
        providerId: options.providerId,
        model: options.model,
        hasModel: Object.prototype.hasOwnProperty.call(options, "model"),
      });
      if (options.providerId === "cloud") return done();
      for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
      await flush();
      for (let i = 3; i < 6; i += 1) sameStep(options.eventHook, i);
      return {
        session: createEmptySessionState({ id: "s-x", workingDir: "/repo" }),
        reason: options.signal?.aborted ? "cancelled" : "reply",
        stepCount: 6,
      } as RunTurnResult;
    };
    const h = harness(stuckThenDone);
    const [row] = await runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      turnModel: "small-wire",
      signal: new AbortController().signal,
      escalation: {
        target: { ...TARGET, replace: true, turnModel: "big-wire" },
        pricing: PRICING,
      },
    });
    // The local turn asks for the worker's model; the re-run asks the
    // escalation provider for the escalation model, the field that
    // becomes the request's model (`runTurn` options.model, ATO-1560).
    expect(asked).toEqual([
      { providerId: "local", model: "small-wire", hasModel: true },
      { providerId: "cloud", model: "big-wire", hasModel: true },
    ]);
    expect(row!.notes?.join("\n")).toMatch(/re-run on big after the local worker stayed stuck/);

    // A target whose model is the entry's own chat model has no
    // `turnModel`: the re-run names no model, so the provider's own one
    // answers, and the worker's model never leaks onto the cloud leg.
    asked.length = 0;
    const plain = harness(stuckThenDone);
    await runWorkerTasks(plain.deps, {
      ...BASE,
      tasks: TASK,
      turnModel: "small-wire",
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, replace: true }, pricing: PRICING },
    });
    expect(asked).toEqual([
      { providerId: "local", model: "small-wire", hasModel: true },
      { providerId: "cloud", model: undefined, hasModel: false },
    ]);
  });
});

describe("the re-run's money is counted once (ATO-1319)", () => {
  it("keeps the local attempt's usage on the row and counts the re-run as escalation spend", async () => {
    const completed = (
      hook: TurnOptions["eventHook"],
      promptTokens: number,
      completionTokens: number,
    ): void =>
      hook?.({
        type: "llm_event",
        event: {
          type: "llm_completed",
          completion: {
            content: "",
            usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
          },
        },
      } as never);
    const h = harness(async (_s, options) => {
      if (options.providerId === "cloud") {
        completed(options.eventHook, 10_000, 1_000);
        return done();
      }
      completed(options.eventHook, 100, 10);
      for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
      await flush();
      for (let i = 3; i < 6; i += 1) sameStep(options.eventHook, i);
      return {
        session: createEmptySessionState({ id: "s-x", workingDir: "/repo" }),
        reason: options.signal?.aborted ? "cancelled" : "reply",
        stepCount: 6,
      } as RunTurnResult;
    });
    const escalationSpend: number[] = [];
    const [row] = await runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, replace: true, maxUsd: 10 }, pricing: PRICING },
      onEscalationSpend: (_t, usd) => escalationSpend.push(usd),
    });
    expect(row!.usage?.promptTokens).toBe(100);
    expect(row!.usage?.completionTokens).toBe(10);
    // advisor call(s) plus the re-run's one completion, each counted once
    expect(escalationSpend.some((usd) => Math.abs(usd - (10_000 * 1 + 1_000 * 4) / 1e6) < 1e-9)).toBe(true);
  });
});

describe("the re-run's side effects reach the checkpoint at once (ATO-1316)", () => {
  it("reports the re-run's tool calls as they start", async () => {
    const h = harness(async (_s, options) => {
      if (options.providerId === "cloud") {
        options.eventHook?.({
          type: "llm_event",
          event: { type: "tool_call_parsed", call: { tool: "os.shell.run", args: {} } },
        } as never);
        return done();
      }
      for (let i = 0; i < 3; i += 1) sameStep(options.eventHook, i);
      await flush();
      for (let i = 3; i < 6; i += 1) sameStep(options.eventHook, i);
      return {
        session: createEmptySessionState({ id: "s-x", workingDir: "/repo" }),
        reason: options.signal?.aborted ? "cancelled" : "reply",
        stepCount: 6,
      } as RunTurnResult;
    });
    const tools: Array<[string, string]> = [];
    await runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, replace: true }, pricing: PRICING },
      onWorkerTool: (taskId, tool) => tools.push([taskId, tool]),
    });
    expect(tools).toContainEqual(["t0", "os.shell.run"]);
  });
});

describe("the person's stop and escalate on one worker (ATO-66)", () => {
  it("escalates a running worker on request and stops it alone", async () => {
    const live = new FusionLiveWorkers();
    let release!: () => void;
    const h = harness(
      (_s, options) =>
        new Promise<RunTurnResult>((resolve) => {
          release = () => resolve(done());
          options.signal?.addEventListener("abort", () =>
            resolve({ ...done(), reason: "cancelled" } as RunTurnResult),
          );
        }),
      { liveWorkers: live },
    );
    const run = runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
      escalation: { target: { ...TARGET, auto: false }, pricing: PRICING },
    });
    await flush();
    expect(live.running("s-parent")).toEqual(["t0"]);
    const line = await live.escalate("s-parent", "t0");
    expect(line).toMatch(/escalated to big as advisor \(the person asked for it\)/);
    expect(h.calls).toEqual(["cloud"]);
    expect(live.stop("s-parent", "t0")).toBe(true);
    const [row] = await run;
    void release;
    expect(row!.status).toBe("cancelled");
    expect(row!.notes).toContain("stopped by the person");
    expect(live.running("s-parent")).toEqual([]);
    expect(live.stop("s-parent", "t0")).toBe(false);
  });

  it("cannot escalate without a configured target", async () => {
    const live = new FusionLiveWorkers();
    const h = harness(
      (_s, options) =>
        new Promise<RunTurnResult>((resolve) => {
          options.signal?.addEventListener("abort", () =>
            resolve({ ...done(), reason: "cancelled" } as RunTurnResult),
          );
        }),
      { liveWorkers: live },
    );
    const run = runWorkerTasks(h.deps, {
      ...BASE,
      tasks: TASK,
      signal: new AbortController().signal,
    });
    await flush();
    expect(await live.escalate("s-parent", "t0")).toMatch(/no configured model/);
    live.stop("s-parent", "t0");
    await run;
    expect(h.calls).toEqual([]);
  });
});

describe("Advisor V2 pinned escalation chain", () => {
  const target: FusionEscalationTarget = {
    ...TARGET, unpricedSubscriptions:["sub","cli"],
    chain: {enabled:true, workerProvider:"local", workerModel:"small", stages:[
      {action:"advisor", providerId:"sub",model:"sol"},
      {action:"advisor", providerId:"cli",model:"opus"},
      {action:"replace",providerId:"sub",model:"astra",maxSteps:12,timeoutMs:30000},
      {action:"handBack"},
    ]},
  };
  const opts = () => ({ ...BASE, tasks:TASK, signal:new AbortController().signal, escalation:{target} });
  const custom = (first: "advice" | "operate", second: "advice" | "operate") => {
    const t = structuredClone(target);
    t.chain!.stages[0] = {...t.chain!.stages[0], mode:first, maxSteps:2};
    t.chain!.stages[1] = {...t.chain!.stages[1], mode:second, maxSteps:4};
    return {...opts(), escalation:{target:t}};
  };
  it.each(["both","first","second"])("temporary operational control then Qwen: %s", async mode => {
    const visits:string[] = [], grants:string[]=[], cleared:string[]=[], budgets:number[]=[];
    const prompts:string[] = [];
    let writers=0, peak=0;
    const liveWorkers=new FusionLiveWorkers();
    const h=harness(async(_s,o)=>{
      peak=Math.max(peak,++writers);
      visits.push(o.model ?? o.providerId ?? "?");
      budgets.push(o.maxSteps!);
      try {
        if(o.providerId!=="local"){
          const limit=o.model==="sol"?2:4;
          for(let i=1;i<=limit;i++) sameStep(o.eventHook,i);
          if (!o.signal?.aborted) throw Error("missing stop");
          throw o.signal.reason;
        }
        if(visits.length===1){
          await liveWorkers.escalate(BASE.parentSessionId,"t0","first");
          if(mode==="second") await liveWorkers.escalate(BASE.parentSessionId,"t0","second");
        }else if(visits.length===3&&mode!=="second"){
          await liveWorkers.escalate(BASE.parentSessionId,"t0","second");
        }
        return {...done(),reason:o.signal?.aborted?"cancelled":"reply"};
      }finally{writers--;}
    },{liveWorkers,approvals:{setSessionPolicy:id=>{grants.push(id);},clearSessionPolicy:id=>{cleared.push(id);}}});
    const old=h.deps.runTurn;
    h.deps.runTurn=(s,m,o)=>{prompts.push(String(m));return old(s,m,o);};
    const [row]=await runWorkerTasks(h.deps,custom(mode==="second"?"advice":"operate",mode==="first"?"advice":"operate"));
    expect(peak).toBe(1);
    expect(visits).toEqual(mode==="both"?["local","sol","local","opus","local"]:["local",mode==="first"?"sol":"opus","local"]);
    expect(h.calls).toEqual(mode==="both"?[]:[mode==="first"?"cli":"sub"]);
    expect(budgets).toEqual(mode==="both"?[20,2,17,4,14]:[20,mode==="first"?2:4,17]);
    expect(prompts.at(-1)).toContain("step limit");
    expect(prompts.at(-1)).toContain("not found: a.txt");
    expect(row?.status).toBe("ok");
    expect(row?.stepCount).toBe(mode==="both"?9:6);
    expect(grants.sort()).toEqual(cleared.sort());
    expect(new Set(grants).size).toBe(visits.length);
  });
  it.each([true,false])("enforces initial and resume thresholds before takeover (explicit legacy limits %s)",async legacy=>{
    const args=custom("operate","operate");
    args.escalation.target.triggers=legacy?{sameResultSteps:0,readOnlySteps:16,resumeReadOnlySteps:16}:{sameResultSteps:0};
    args.workerMaxSteps=105;
    const seen:string[]=[], limits:number[]=[];
    const h=harness(async(_s,o)=>{
      seen.push(o.model??o.providerId!);
      if(o.providerId!=="local")return {...done(),stepCount:1};
      for(let i=1;i<=33;i++){
        sameStep(o.eventHook,i);
        if(o.signal?.aborted){limits.push(i);break;}
      }
      return {...done(),stepCount:limits.at(-1)??33,reason:"cancelled"};
    });
    const [row]=await runWorkerTasks(h.deps,args);
    expect(limits).toEqual(legacy?[16,16,16]:[24,32,32]);
    expect(seen).toEqual(["local","sol","local","opus","local","astra"]);
    expect(row?.status).toBe("ok");
  });
  it.each(["stop","limit","fail","approval","cap"])("operational %s respects stops and scope",async mode=>{
    const args=custom("operate","advice");
    const liveWorkers=new FusionLiveWorkers();
    const seen:string[]=[];
    let blocked=false;
    const h=harness(async(_s,o)=>{
      seen.push(o.model??o.providerId!);
      if(seen.length===1){
        await liveWorkers.escalate(BASE.parentSessionId,"t0","first");
        if(mode==="cap")blocked=true;
        return {...done(),stepCount:mode==="limit"?20:2,reason:"cancelled"};
      }
      if(o.model==="sol"){
        if(mode==="stop")liveWorkers.stop(BASE.parentSessionId,"t0");
        if(mode==="approval")o.eventHook?.({type:"llm_event",event:{type:"tool_call_executed",
          result:{tool:"os.fs.write",status:"error",summary:"needs operator approval, which a worker cannot request",details:{approvalDenied:true}}}} as never);
        if(mode==="fail")throw Error("provider unreachable");
      }
      return done();
    },{liveWorkers});
    const [row]=await runWorkerTasks(h.deps,{...args,shouldStart:()=>blocked?"blocked":undefined});
    expect(seen).toEqual(["limit","cap"].includes(mode)?["local"]:mode==="fail"?["local","sol","local"]:["local","sol"]);
    if(mode!=="fail")expect(row?.status).not.toBe("ok");
  });


  it("carries an operational edit and on-disk verification back to Qwen", async () => {
    const dir=mkdtempSync(join(tmpdir(),"advisor23-"));
    try {
      const file=join(dir,"out.json");
      writeFileSync(file,"{}");
      const liveWorkers=new FusionLiveWorkers();
      let round=0, after="";
      const h=harness(async(_s,o)=>{
        if(++round===1) {
          await liveWorkers.escalate(BASE.parentSessionId,"t0","second");
          throw o.signal?.reason;
        }
        if(o.model==="opus"){
          writeFileSync(file,'{"edited":true}');
          o.eventHook?.({type:"llm_event",event:{type:"tool_call_parsed",batchIndex:1,
            call:{tool:"os.fs.edit",args:{path:"out.json"}}}} as never);
          o.eventHook?.({type:"llm_event",event:{type:"tool_call_executed",batchIndex:1,
            result:{tool:"os.fs.edit",status:"ok",summary:"wrote out.json",details:{}}}} as never);
          o.eventHook?.({type:"llm_event",event:{type:"assistant_reply",text:"check edit after resuming"}} as never);
        }
        return done();
      },{liveWorkers,workingDir:dir});
      const old=h.deps.runTurn;
      h.deps.runTurn=(s,m,o)=>{after=String(m);return old(s,m,o);};
      const [row]=await runWorkerTasks(h.deps,{...custom("advice","operate"),tasks:[{...TASK[0]!,files:["out.json"]}]});
      expect(after).toContain("check edit after resuming");
      expect(after).toContain('"out.json" modified checked');
      expect(row?.advisorPaths).toContain("out.json");
      expect(row?.status).toBe("ok");
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
  it("shares the original wall deadline and transfers only after the advisor has stopped",async()=>{
    vi.useFakeTimers();
    try {
      const seen:string[]=[];
      const liveWorkers=new FusionLiveWorkers();
      const h=harness(async(_s,o)=>{
        seen.push(o.model??o.providerId!);
        if(o.providerId==="local"){
          sameStep(o.eventHook,1);
          await liveWorkers.escalate(BASE.parentSessionId,"t0","first");
          return {...done(),reason:"cancelled"};
        }
        if(o.model==="sol"){
          await new Promise<void>(resolve=>o.signal!.addEventListener("abort",()=>resolve(),{once:true}));
          seen.push("unwound");
          throw o.signal?.reason;
        }
        return done();
      },{liveWorkers});
      const job=runWorkerTasks(h.deps,custom("operate","advice"));
      await vi.advanceTimersByTimeAsync(610000);
      const [row]=await job;
      expect(seen).toEqual(["local","sol","unwound","astra"]);
      expect(row?.status).toBe("ok");
    }finally{vi.useRealTimers();}
  });

  it.each(["reply","failed","max_steps"] as const)("transfers once after fresh stalls, Astra %s", async reason => {
    const calls: string[] = [];
    const h = harness(async (_s,o) => {
      if (o.providerId === "sub") {
        calls.push(String(o.model));
        expect(o).toMatchObject({maxSteps:12,taskMaxDurationMs:30000});
        return {...done(),reason};
      }
      for(let i=1;i<=9;i++) {
        sameStep(o.eventHook,i);
        await flush();
        expect(o.signal?.aborted).toBe(i===9);
        expect(calls.length).toBe(Math.min(2,Math.floor(i/3)));
      }
      return {...done(),reason:"cancelled"};
    },{escalationComplete:async ({providerId,model})=>{
      calls.push(providerId+"/"+model);
      return {content:"hint-"+model};
    }});
    const old = h.deps.runTurn;
    let transfer = "";
    h.deps.runTurn = (s,m,o) => {
      if (o.model === "astra") transfer=String(m);
      return old(s,m,o);
    };
    const [row] = await runWorkerTasks(h.deps, {...opts(),workerModel:"small (build)"});
    expect(calls).toEqual(["sub/sol","cli/opus","astra"]);
    expect(row?.status).toBe(reason === "reply" ? "ok" : "needs_orchestrator");
    expect(transfer).toContain("hint-sol");
    expect(transfer).toContain("hint-opus");
    expect(transfer).toContain("a.txt");
    expect(transfer).toContain("not found");
  });
  it("manual Opus consumes one slot, next automatic advice uses Sol, manual handback ends it", async ()=>{
    const liveWorkers = new FusionLiveWorkers();
    const act=(a:string)=>liveWorkers.escalate(BASE.parentSessionId,"t0",a);
    const h=harness(async (_s,o)=>{
      await act("second");
      expect(await act("second")).toContain("already used");
      for(let i=1;i<=3;i++) sameStep(o.eventHook,i);
      await flush();
      await act("handBack");
      expect(o.signal?.aborted).toBe(true);
      return {...done(),reason:"cancelled"};
    },{liveWorkers});
    const [row]=await runWorkerTasks(h.deps,opts());
    expect(h.calls).toEqual(["cli","sub"]);
    expect(row?.status).toBe("needs_orchestrator");
  });
  it.each(["transfer","cancel","unpriced","wrong-worker"])("manual replacement: %s",async mode=>{
    const liveWorkers = new FusionLiveWorkers();
    const seen:string[]=[];
    const h=harness(async (_s,o)=>{
      seen.push(String(o.providerId));
      if(o.providerId==="sub") {
        if(mode==="cancel") liveWorkers.stop(BASE.parentSessionId,"t0");
        return {...done(),reason:o.signal?.aborted?"cancelled":"reply"};
      }
      await liveWorkers.escalate(BASE.parentSessionId,"t0","replace");
      return {...done(),reason:o.signal?.aborted?"cancelled":"reply"};
    },{liveWorkers});
    const [row]=await runWorkerTasks(h.deps,{...opts(),
      workerModel:mode==="wrong-worker"?"other":"small",
      escalation:{target:mode==="unpriced"?{...target,unpricedSubscriptions:[]}:target}});
    expect(seen).toEqual(mode==="unpriced"||mode==="wrong-worker"?["local"]:["local","sub"]);
    expect(row?.status).toBe(mode==="cancel"?"cancelled":mode==="unpriced"?"needs_orchestrator":"ok");
    expect(h.calls).toEqual([]);
  });

  it.each(["manual","deadline"])("V2.2 recovers Qwen changes and hands syntax evidence to Astra after %s", async mode=>{
    const dir=mkdtempSync(join(tmpdir(),"recovery-"));
    const liveWorkers=new FusionLiveWorkers();
    let brief="",seen="";
    try {
      const file=join(dir,"q.json");
      writeFileSync(file,"{}");
      const h=harness(async(_s,o)=>{
        if(o.providerId==="sub"){
          seen=readFileSync(file,"utf8");
          writeFileSync(file,"[]");
          return done();
        }
        writeFileSync(file,"{partial");
        writeFileSync(join(dir,"keep.json"),'{"already":true}');
        if(mode==="deadline"){
          o.eventHook?.({type:"llm_event",event:{type:"assistant_delta",text:"work"}} as never);
          return {...done(),reason:"max_steps",stopCause:"time_ceiling"};
        }
        await liveWorkers.escalate(BASE.parentSessionId,"t0","replace");
        return {...done(),reason:"cancelled"};
      },{liveWorkers,workingDir:dir});
      const old=h.deps.runTurn;
      h.deps.runTurn=(s,m,o)=>{if(o.model==="astra") brief=String(m);return old(s,m,o);};
      const [row]=await runWorkerTasks(h.deps,{...opts(),tasks:[{...TASK[0]!,files:["q.json"]}]});
      expect(row?.status).toBe("ok");
      expect(seen).toBe("{partial");
      expect(brief).toContain("V2.2 PARTIAL");
      if(mode==="deadline")expect(brief).toContain("worker timeout");
      expect(brief).toContain('"q.json" modified syntax');
      expect(brief).toContain('"keep.json" observed checked');
      expect(brief).not.toContain('{"already":true}');
      expect(readFileSync(join(dir,"keep.json"),"utf8")).toBe('{"already":true}');
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
  describe("V2.1 deadline transfers", () => {
    const served = (o:TurnOptions) => o.eventHook?.({
      type:"llm_event",event:{type:"assistant_delta",text:"work"},
    } as never);
    const step = (o:TurnOptions, i:number, tool:string, status="ok", summary="step "+i) => {
      o.eventHook?.({type:"llm_event",event:{type:"tool_call_executed",
        result:{tool,status,summary,details:{}}}} as never);
      o.eventHook?.({type:"step_finished", stepIndex:i, summary:"", durationMs:1});
    };
    const waitForAbort = (o:TurnOptions) => new Promise<RunTurnResult>(resolve=>{
      const end=()=>resolve({...done(),reason:"cancelled",stepCount:2});
      if(o.signal?.aborted)end();
      else o.signal?.addEventListener("abort",end,{once:true});
    });
    const quiet = {...target,triggers:{readOnlySteps:0,sameResultSteps:0}};
    it.each(["cancel","throw","internal","pending","after-write","replacement-timeout","blocked","approval","cap","queued","parent","stop","off","other","handBack","late-reply"])(
      "handles %s with at most one bounded transfer",async mode=>{
        vi.useFakeTimers();
        try {
          const parent = new AbortController();
          const live = new FusionLiveWorkers();
          const seen:string[]=[];
          let inLocal=false, message="",blocked=false;
          const h=harness(async (_s,o)=>{
            seen.push(String(o.providerId));
            if(o.providerId==="sub") {
              expect(inLocal).toBe(false);
              expect(o.signal?.aborted).toBe(false);
              expect(o).toMatchObject({model:"astra",maxSteps:12,taskMaxDurationMs:30000});
              if(mode==="replacement-timeout")return waitForAbort(o);
              return done();
            }
            inLocal=true;
            try {
              if(mode==="queued")return await waitForAbort(o);
              served(o);
              step(o,1,"os.shell.run","error","check xyz failed");
              if(mode==="internal")return {...done(),reason:"max_steps",stopCause:"time_ceiling"};
              if(mode==="approval")step(o,2,"os.fs.edit","error","needs operator approval, which a worker cannot request");
              if(mode==="after-write")step(o,2,"os.fs.write");
              if(mode==="pending")void live.escalate(BASE.parentSessionId,"t0","first");
              if(mode==="stop")live.stop(BASE.parentSessionId,"t0");
              if(mode==="handBack")await live.escalate(BASE.parentSessionId,"t0","handBack");
              if(mode==="parent")parent.abort();
              const stopped=await waitForAbort(o);
              if(mode==="throw")throw new Error("transport cancelled");
              if(mode==="cap")blocked=true;
              if(mode==="late-reply")return done();
              return stopped;
            } finally {inLocal=false;}
          },{liveWorkers:live,escalationComplete:async ({signal})=>{
            await new Promise<void>(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));
            return {content:"late"};
          }});
          const turn=h.deps.runTurn;
          h.deps.runTurn=(s,m,o)=>{if(o.model==="astra")message=String(m);return turn(s,m,o);};
          const job=runWorkerTasks(h.deps,{
            ...opts(),signal:parent.signal,workerModel:mode==="other"?"different":BASE.workerModel,
            shouldStart:()=>blocked?"turn cap":undefined,
            escalation:{target:{...quiet,auto:mode!=="off",unpricedSubscriptions:mode==="blocked"?[]:["sub","cli"]}},
          });
          await vi.advanceTimersByTimeAsync(BASE.workerTimeoutMs+31000);
          const [row]=await job;
          const replace=["cancel","throw","internal","pending","after-write","replacement-timeout"].includes(mode);
          expect(seen).toEqual(replace?["local","sub"]:["local"]);
          if(replace) {
            expect(message).toContain("worker timeout");
            expect(message).toContain("check xyz failed");
            expect(message).toContain("checkpoint");
            expect(row?.status).toBe(mode==="replacement-timeout"?"needs_orchestrator":"ok");
          }
          if(mode==="queued")expect(row?.status).toBe("queued");
          if(["approval","blocked","cap","handBack"].includes(mode))expect(row?.status).toBe("needs_orchestrator");
          if(["stop","parent"].includes(mode))expect(row?.status).toBe("cancelled");
          if(["other","off"].includes(mode))expect(row?.status).toBe("timeout");
          if(mode==="late-reply")expect(row?.status).toBe("ok");
          expect(h.steers).toHaveLength(0);
        } finally {vi.useRealTimers();}
      });
    it.each(["reads","write","failure","command","early","step-limit","tool-timeout"])(
      "80 percent guard at completed tool boundaries: %s", async mode=>{
        vi.useFakeTimers();
        try {
          const seen:string[]=[];
          const h=harness(async (_s,o)=>{
            seen.push(String(o.providerId));
            if(o.providerId==="sub")return done();
            served(o);
            step(o,1,mode==="write"?"os.fs.write":mode==="command"?"os.shell.run":"os.fs.read");
            await new Promise(resolve=>setTimeout(resolve,mode==="early"?479999:mode==="tool-timeout"?1000:480000));
            if(mode==="step-limit")return {...done(),reason:"max_steps"};
            if(mode==="failure" || mode==="tool-timeout")step(o,2,"verify.run","error","command timeout");
            else step(o,2,"os.fs.read");
            return o.signal?.aborted?{...done(),reason:"cancelled"}:done();
          });
          const job=runWorkerTasks(h.deps,{...opts(),escalation:{target:quiet}});
          await vi.advanceTimersByTimeAsync(500000);
          const [row]=await job;
          const early=mode==="reads"||mode==="failure";
          expect(seen).toEqual(early?["local","sub"]:["local"]);
          expect(row?.status).toBe(mode==="step-limit"?"max_steps":"ok");
          if(early)expect(row?.notes?.join(" ")).toContain("80%");
        } finally {vi.useRealTimers();}
      });
  });

});
