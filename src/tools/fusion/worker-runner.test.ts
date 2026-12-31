import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { AgentLoopEvent, RunTurnResult } from "../../agent/agent-loop.js";
import {
  WORKER_HINT_CONTEXT,
  WORKER_HINT_QUEUED,
  WORKER_HINT_SATURATED,
  WORKER_HINT_UNSERVED,
} from "./worker-result.js";
import { createEmptySessionState } from "../../session/session-state.js";
import type { SessionState } from "../../session/session-state.js";
import {
  FUSION_WORKER_ID_PREFIX,
  type FusionWorkerMeta,
} from "../../session/fusion-worker-session.js";
import type { DelegateTask } from "./delegate-args.js";
import {
  clipBriefForEvent,
  detectStall,
  estimateWorkerTimeoutMs,
  FUSION_WORKER_BRIEF_EVENT_CHARS,
  runWorkerTasks,
  WORKER_TIMEOUT_FLOOR_MS,
  WORKER_TOOL_LINES_PER_TASK,
  type WorkerRunnerDeps,
} from "./worker-runner.js";
import { FusionLiveWorkers } from "./escalation.js";
import { FusionWorkerStopError } from "./fusion-stop-errors.js";

type RunTurnCall = {
  session: SessionState;
  userMessage: string;
  options: Parameters<WorkerRunnerDeps["runTurn"]>[2];
};

function tasks(n: number): DelegateTask[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i}`,
    title: `Task ${i}`,
    instructions: `Do part ${i}`,
  }));
}

function harness(runTurn: (call: RunTurnCall) => Promise<RunTurnResult>): {
  deps: WorkerRunnerDeps;
  calls: RunTurnCall[];
  policies: Array<{ op: "set" | "clear"; sessionId: string }>;
  events: Array<{ sessionId: string; event: AgentLoopEvent }>;
} {
  const calls: RunTurnCall[] = [];
  const policies: Array<{ op: "set" | "clear"; sessionId: string }> = [];
  const events: Array<{ sessionId: string; event: AgentLoopEvent }> = [];
  let minted = 0;
  const deps: WorkerRunnerDeps = {
    runTurn: (session, userMessage, options) => {
      const call = { session, userMessage, options };
      calls.push(call);
      return runTurn(call);
    },
    createEphemeralSession: (meta: FusionWorkerMeta) => {
      minted += 1;
      return createEmptySessionState({
        id: `${FUSION_WORKER_ID_PREFIX}${minted}`,
        workingDir: "/repo",
        metadata: { fusionWorker: { ...meta } },
      });
    },
    approvals: {
      setSessionPolicy: (sessionId) => policies.push({ op: "set", sessionId }),
      clearSessionPolicy: (sessionId) =>
        policies.push({ op: "clear", sessionId }),
    },
    emitEvent: (sessionId, event) => events.push({ sessionId, event }),
    workingDir: "/repo",
  };
  return { deps, calls, policies, events };
}

function turnResult(over: Partial<RunTurnResult> = {}): RunTurnResult {
  return {
    session: createEmptySessionState({ id: "s-x", workingDir: "/repo" }),
    reason: "reply",
    stepCount: 1,
    ...over,
  };
}

const BASE = {
  parentSessionId: "s-parent",
  providerId: "local-llama",
  workerModel: "qwen-3.5-4b",
  workerMaxSteps: 7,
  workerTimeoutMs: 60_000,
};

describe("runWorkerTasks", () => {
  it("puts the brief the worker got and its model note on the started line (ATO-1754)", async () => {
    const { deps, calls, events } = harness(async ({ options }) => {
      options.eventHook?.({ type: "turn_started", turnIndex: 0 });
      return turnResult();
    });
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(2),
      maxWorkers: 1,
      signal: new AbortController().signal,
      briefSuffix: (id) => (id === "t1" ? "ACCEPTANCE: tests pass" : undefined),
      taskModelNote: (id) => (id === "t0" ? "role build has no model configured" : undefined),
    });
    const started = events.flatMap(({ event }) =>
      event.type === "fusion_worker" && event.phase === "started" ? [event] : [],
    );
    expect(started).toHaveLength(2);
    // Exactly what the worker's turn was started with, suffix included.
    expect(started[0]!.brief).toBe(calls[0]!.userMessage);
    expect(started[1]!.brief).toBe(calls[1]!.userMessage);
    expect(started[0]!.brief).toContain("TASK t0: Task 0");
    expect(started[1]!.brief).toContain("ACCEPTANCE: tests pass");
    expect(started[0]!.modelNote).toBe("role build has no model configured");
    expect(started[1]).not.toHaveProperty("modelNote");
  });

  it("clips an oversized brief on the started line, while the worker still gets all of it (ATO-1754)", async () => {
    const { deps, calls, events } = harness(async ({ options }) => {
      options.eventHook?.({ type: "turn_started", turnIndex: 0 });
      return turnResult();
    });
    const big: DelegateTask = { id: "t0", title: "Big", instructions: "z".repeat(FUSION_WORKER_BRIEF_EVENT_CHARS + 100) };
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: [big],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    const started = events.flatMap(({ event }) =>
      event.type === "fusion_worker" && event.phase === "started" ? [event] : [],
    );
    expect(calls[0]!.userMessage.length).toBeGreaterThan(FUSION_WORKER_BRIEF_EVENT_CHARS);
    expect(started[0]!.brief).toBe(clipBriefForEvent(calls[0]!.userMessage));
    expect(started[0]!.brief).toContain("the worker received all of it");
  });

  it("clips only a brief longer than the event carries (ATO-1754)", () => {
    const short = "x".repeat(FUSION_WORKER_BRIEF_EVENT_CHARS);
    expect(clipBriefForEvent(short)).toBe(short);
    const long = "y".repeat(FUSION_WORKER_BRIEF_EVENT_CHARS + 1);
    const clipped = clipBriefForEvent(long);
    expect(clipped.startsWith("y".repeat(FUSION_WORKER_BRIEF_EVENT_CHARS) + "\n\n(cut here")).toBe(true);
    expect(clipped).toContain("the worker received all of it");
  });

  it("starts no further task after the turn is stopped, with no budget cap set (ATO-1334)", async () => {
    const stop = new AbortController();
    const { deps, calls } = harness(async () => {
      stop.abort(new Error("stopped"));
      return turnResult({ reason: "cancelled" });
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(3),
      maxWorkers: 1,
      signal: stop.signal,
    });
    expect(calls).toHaveLength(1);
    expect(results.map((r) => r.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(results[1]!.error).toBe("not started: the turn was stopped");
    expect(results[2]!.error).toBe("not started: the turn was stopped");
  });

  it("names the spend cap, not a stop, when the cap also aborts the turn's signal (ATO-1420)", async () => {
    // The real wiring (fusion-delegate): reaching the cap aborts the same
    // signal the pool reads. Both say "stop" by the next claim, and the
    // row must name the cap. With the signal read first, these rows read
    // "not started: the turn was stopped" and this test fails.
    const stop = new AbortController();
    const capMessage = "the spend cap for this turn is reached";
    let capReached = false;
    const { deps, calls } = harness(async () => {
      capReached = true;
      stop.abort(new Error(capMessage));
      return turnResult({ reason: "cancelled" });
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(3),
      maxWorkers: 1,
      signal: stop.signal,
      shouldStart: () => (capReached ? capMessage : undefined),
    });
    expect(stop.signal.aborted).toBe(true);
    expect(calls).toHaveLength(1);
    expect(results.map((r) => r.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(results[1]!.error).toBe(`not started: ${capMessage}`);
    expect(results[2]!.error).toBe(`not started: ${capMessage}`);
    expect(results[1]!.error).not.toMatch(/the turn was stopped/);
  });

  it("pins each worker turn to the local leg with the fusion origin and the worker filter", async () => {
    const { deps, calls } = harness(async ({ options }) => {
      options.eventHook?.({
        type: "llm_event",
        event: { type: "assistant_reply", text: "done" },
      });
      return turnResult({ stepCount: 3 });
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options).toMatchObject({
      origin: "fusion",
      providerId: "local-llama",
      maxSteps: 7,
      // The loop's ceiling starts at turn start, which includes the wait
      // for a server slot; the worker's own 60 s budget starts at its
      // first token. So the loop is given the work budget PLUS the queue
      // allowance (a third of it), or it would cut the work short by
      // however long the worker queued.
      taskMaxDurationMs: 60_000 + 20_000,
      // The role is the policy module's too: a worker builds.
      toolRole: "builder",
    });
    // The catalog narrowing is the policy module's, not a local copy.
    expect(calls[0]!.options.toolFilter?.("fusion.delegate")).toBe(false);
    expect(calls[0]!.options.toolFilter?.("os.fs.read")).toBe(true);
    expect(calls[0]!.userMessage).toContain("Do part 0");
    expect(results[0]).toMatchObject({
      id: "t0",
      status: "ok",
      reply: "done",
      stepCount: 3,
    });
  });

  it("passes the worker reasoning and output cap into the turn, only when set (F20)", async () => {
    const { deps, calls } = harness(async () => turnResult());
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      workerReasoning: "low",
      workerMaxOutputTokens: 12_000,
      signal: new AbortController().signal,
    });
    expect(calls[0]!.options).toMatchObject({
      reasoningEffort: "low",
      maxOutputTokens: 12_000,
    });
    const plain = harness(async () => turnResult());
    await runWorkerTasks(plain.deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(plain.calls[0]!.options).not.toHaveProperty("reasoningEffort");
    expect(plain.calls[0]!.options).not.toHaveProperty("maxOutputTokens");
  });

  it("asks the worker leg for its own model, only when one is set (ATO-1560)", async () => {
    const { deps, calls } = harness(async () => turnResult());
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      workerModel: "model-b",
      turnModel: "model-b",
      signal: new AbortController().signal,
    });
    expect(calls[0]!.options).toMatchObject({ providerId: BASE.providerId, model: "model-b" });
    const plain = harness(async () => turnResult());
    await runWorkerTasks(plain.deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(plain.calls[0]!.options).not.toHaveProperty("model");
  });

  it("runs on a fresh session id, never the parent's — that would deadlock", async () => {
    const { deps, calls } = harness(async () => turnResult());
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(2),
      maxWorkers: 2,
      signal: new AbortController().signal,
    });
    const ids = calls.map((c) => c.session.id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(id).not.toBe("s-parent");
      expect(id.startsWith(FUSION_WORKER_ID_PREFIX)).toBe(true);
    }
  });

  it("refuses approvals for the worker session and always clears the policy", async () => {
    const { deps, policies } = harness(async () => {
      throw new Error("provider exploded");
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(results[0]).toMatchObject({
      status: "failed",
      error: "provider exploded",
    });
    // A policy left behind outlives the session it was keyed to: it is a
    // leak the gate never garbage-collects, so `finally` owns the clear.
    expect(policies.map((p) => p.op)).toEqual(["set", "clear"]);
    expect(policies[0]!.sessionId).toBe(policies[1]!.sessionId);
  });

  it("never exceeds maxWorkers concurrently, and keeps the pool saturated", async () => {
    let inFlight = 0;
    let peak = 0;
    const release: Array<() => void> = [];
    const { deps } = harness(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((resolve) => release.push(resolve));
      inFlight -= 1;
      return turnResult();
    });
    const done = runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(6),
      maxWorkers: 2,
      signal: new AbortController().signal,
    });
    // Drain by releasing one at a time; a runner that finished must pick
    // the next unstarted task up immediately.
    for (let i = 0; i < 6; i += 1) {
      await vi.waitFor(() => expect(release.length).toBeGreaterThan(i));
      release[i]!();
    }
    const results = await done;
    expect(results).toHaveLength(6);
    expect(peak).toBeLessThanOrEqual(2);
    expect(peak).toBe(2);
  });

  it("returns results in task order regardless of completion order", async () => {
    const { deps } = harness(async ({ session }) => {
      // Later workers finish first.
      const delay = session.id.endsWith("1") ? 20 : 0;
      await new Promise((r) => setTimeout(r, delay));
      return turnResult();
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(3),
      maxWorkers: 3,
      signal: new AbortController().signal,
    });
    expect(results.map((r) => r.id)).toEqual(["t0", "t1", "t2"]);
  });

  it("reports cancelled — not failed — when the orchestrator's turn is aborted", async () => {
    const controller = new AbortController();
    const { deps } = harness(async () => {
      controller.abort();
      const err = new Error("This operation was aborted");
      err.name = "AbortError";
      throw err;
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: controller.signal,
    });
    expect(results[0]!.status).toBe("cancelled");
  });

  it("emits started and finished into the PARENT session's frame", async () => {
    // `started` is raised from inside the worker's own event hook, which
    // the runtime calls under the worker's async context. Tagging the
    // event with the parent id is what makes it reach a recorder, a hook
    // and a UI at all — the worker session has none of the three.
    const { deps, events } = harness(async ({ options }) => {
      options.eventHook?.({ type: "turn_started", turnIndex: 0 });
      expect(events.map((e) => e.event.type)).toEqual(["fusion_worker"]);
      options.eventHook?.({
        type: "llm_event",
        event: { type: "assistant_reply", text: "the answer  is\nhere" },
      });
      return turnResult({ stepCount: 4 });
    });
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(events.map((e) => e.sessionId)).toEqual(["s-parent", "s-parent"]);
    expect(events[0]!.event).toMatchObject({
      type: "fusion_worker",
      taskId: "t0",
      title: "Task 0",
      phase: "started",
    });
    expect(events[1]!.event).toMatchObject({
      type: "fusion_worker",
      phase: "finished",
      stepCount: 4,
      summary: "the answer is here",
    });
  });

  it("announces each tool a worker starts, named with the worker's model", async () => {
    // A worker's own tool calls never reach the parent's UI (the TUI
    // reducer drops events whose session id is not the visible one), so
    // without this the operator can see that three workers are running
    // and nothing at all about what they are doing.
    const { deps, events } = harness(async ({ options }) => {
      options.eventHook?.({ type: "turn_started", turnIndex: 0 });
      for (const tool of ["os.fs.read", "os.fs.grep", "reply"]) {
        options.eventHook?.({
          type: "llm_event",
          event: {
            type: "tool_call_parsed",
            call: { tool, args: {} },
            batchIndex: 0,
            batchSize: 1,
          },
        });
      }
      return turnResult({ stepCount: 3 });
    });
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(events.map((e) => e.sessionId)).toEqual(Array(4).fill("s-parent"));
    expect(
      events.map((e) =>
        e.event.type === "fusion_worker"
          ? [e.event.phase, e.event.role, e.event.model, e.event.tool ?? null]
          : null,
      ),
    ).toEqual([
      ["started", "worker", "qwen-3.5-4b", null],
      ["tool", "worker", "qwen-3.5-4b", "os.fs.read"],
      ["tool", "worker", "qwen-3.5-4b", "os.fs.grep"],
      // `reply` ends the turn, it is not work the operator waits on —
      // the `done` line below is what reports it.
      ["finished", "worker", "qwen-3.5-4b", null],
    ]);
  });

  it("reports each completion's context size to the parent, as the context chip counts it", async () => {
    // The live row beside each worker reads `timing.promptTokens` — the
    // figure the composer's context chip takes from `llm_completed` —
    // so the two readouts can never disagree about a token.
    const completed = (promptTokens: number) => ({
      type: "llm_event" as const,
      event: {
        type: "llm_completed" as const,
        completion: {
          content: "",
          reasoningContent: "",
          stop: true,
          truncated: false,
          timing: { promptMs: 1, predictedMs: 1, promptTokens, predictedTokens: 1 },
          cacheHitTokens: 0,
          slotId: 0,
          modelId: "m",
        },
      },
    });
    const { deps, events } = harness(async ({ options }) => {
      options.eventHook?.({ type: "turn_started", turnIndex: 0 });
      options.eventHook?.(completed(4_200));
      // An unchanged size is not news, and a provider that counted
      // nothing is not a measurement of zero.
      options.eventHook?.(completed(4_200));
      options.eventHook?.(completed(0));
      options.eventHook?.(completed(12_345));
      return turnResult({ stepCount: 3 });
    });
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    // Every completion moves the worker's spent tokens (the row's
    // `tok` figure), so each one is reported; the context size rides
    // along unchanged until a completion measures a new one, and a
    // completion that counted nothing never sets it to zero.
    expect(events.map((e) => e.sessionId)).toEqual(Array(6).fill("s-parent"));
    expect(
      events.map((e) =>
        e.event.type === "fusion_worker"
          ? [e.event.phase, e.event.contextTokens ?? null, e.event.tokens ?? null]
          : null,
      ),
    ).toEqual([
      ["started", null, null],
      ["usage", 4_200, 4_201],
      ["usage", 4_200, 8_402],
      ["usage", 4_200, 8_403],
      ["usage", 12_345, 20_749],
      ["finished", null, null],
    ]);
  });

  it("reports steps against the budget, distinct files written and reply tokens on the row's usage line (ATO-1364, ATO-78)", async () => {
    const parsed = (tool: string, args: Record<string, unknown>, batchIndex = 0): AgentLoopEvent => ({
      type: "llm_event",
      event: { type: "tool_call_parsed", call: { tool, args }, batchIndex, batchSize: 2 },
    });
    const executed = (tool: string, status: "ok" | "error", batchIndex = 0): AgentLoopEvent => ({
      type: "llm_event",
      event: {
        type: "tool_call_executed",
        result: { tool, status, summary: "", details: {}, truncated: false },
        batchIndex,
        batchSize: 2,
      },
    });
    const completed: AgentLoopEvent = {
      type: "llm_event",
      event: {
        type: "llm_completed",
        completion: {
          content: "",
          reasoningContent: "",
          stop: true,
          truncated: false,
          timing: { promptMs: 1, predictedMs: 1, promptTokens: 1_000, predictedTokens: 50 },
          cacheHitTokens: 0,
          slotId: 0,
          modelId: "m",
        },
      },
    };
    const finishedStep = (stepIndex: number): AgentLoopEvent => ({
      type: "step_finished",
      stepIndex,
      summary: "",
      durationMs: 1,
    });
    const { deps, events } = harness(async ({ options }) => {
      options.eventHook?.({ type: "turn_started", turnIndex: 0 });
      // Step 1: two writes to two files in one batch.
      options.eventHook?.(completed);
      options.eventHook?.(parsed("os.fs.write", { path: "src/a.ts" }, 0));
      options.eventHook?.(parsed("os.fs.edit", { path: "./src/b.ts" }, 1));
      options.eventHook?.(executed("os.fs.write", "ok", 0));
      options.eventHook?.(executed("os.fs.edit", "ok", 1));
      options.eventHook?.(finishedStep(0));
      // Step 2: the same file again, and a failed write — neither is a new file.
      options.eventHook?.(completed);
      options.eventHook?.(parsed("os.fs.edit", { path: "src/a.ts" }, 0));
      options.eventHook?.(parsed("os.fs.write", { path: "src/c.ts" }, 1));
      options.eventHook?.(executed("os.fs.edit", "ok", 0));
      options.eventHook?.(executed("os.fs.write", "error", 1));
      options.eventHook?.(finishedStep(1));
      return turnResult({ stepCount: 2 });
    });
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    const lines = events.flatMap(({ event }) => (event.type === "fusion_worker" ? [event] : []));
    expect(lines[0]).toMatchObject({ phase: "started", stepBudget: 7 });
    const lastUsage = lines.filter((e) => e.phase === "usage").at(-1);
    expect(lastUsage).toMatchObject({
      stepCount: 2,
      stepBudget: 7,
      filesWritten: 2,
      tokens: 2_100,
      tokensOut: 100,
    });
    expect(lines.at(-1)).toMatchObject({
      phase: "finished",
      status: "ok",
      stepCount: 2,
      stepBudget: 7,
      filesWritten: 2,
    });
  });

  it("names the task's status on the end line, so a timeout or a hand-back is not just `finished`", async () => {
    const { deps, events } = harness(async () => turnResult({ reason: "max_steps", stepCount: 7 }));
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(events.at(-1)!.event).toMatchObject({
      type: "fusion_worker",
      phase: "finished",
      status: "max_steps",
      stepCount: 7,
      stepBudget: 7,
    });
    expect(events.at(-1)!.event).not.toHaveProperty("filesWritten");
  });

  it("bounds the tool lines: consecutive repeats collapse and the count is capped", async () => {
    // Eight workers times a dozen tools each is a feed that shows
    // nothing else. The complete tally still comes back on the result
    // row, so the feed only owes the operator "who is doing what now".
    const { deps, events } = harness(async ({ options }) => {
      options.eventHook?.({ type: "turn_started", turnIndex: 0 });
      const emit = (tool: string): void =>
        options.eventHook?.({
          type: "llm_event",
          event: {
            type: "tool_call_parsed",
            call: { tool, args: {} },
            batchIndex: 0,
            batchSize: 1,
          },
        });
      // Ten identical greps are one fact, not ten lines…
      for (let i = 0; i < 10; i += 1) emit("os.fs.grep");
      // …and past the cap the feed goes quiet rather than scrolling.
      for (const tool of ["a", "b", "c", "d", "e", "f", "g"]) emit(tool);
      return turnResult({ stepCount: 17 });
    });
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    const toolLines = events.flatMap(({ event }) =>
      event.type === "fusion_worker" && event.phase === "tool"
        ? [event.tool]
        : [],
    );
    expect(toolLines).toHaveLength(WORKER_TOOL_LINES_PER_TASK);
    expect(toolLines).toEqual(["os.fs.grep", "a", "b", "c", "d"]);
  });

  it("emits the failed and cancelled phases for the outcomes that earn them", async () => {
    const { deps, events } = harness(async () =>
      turnResult({ reason: "failed" }),
    );
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(events[1]!.event).toMatchObject({ phase: "failed" });

    const cancelled = harness(async () => turnResult({ reason: "cancelled" }));
    await runWorkerTasks(cancelled.deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(cancelled.events[1]!.event).toMatchObject({ phase: "cancelled" });
  });

  it("pairs started with the terminal line even when the turn never stepped", async () => {
    // A turn that died before the hook ever fired would otherwise leave
    // a bare `failed` line about a worker the operator never saw start.
    const { deps, events } = harness(async () => {
      throw new Error("rejected before running");
    });
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(
      events.map((e) =>
        e.event.type === "fusion_worker" ? e.event.phase : e.event.type,
      ),
    ).toEqual(["started", "failed"]);
  });

  it("keeps a sibling's result when one worker throws", async () => {
    const { deps } = harness(async ({ session }) => {
      if (session.id.endsWith("1")) throw new Error("first one died");
      return turnResult();
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(2),
      maxWorkers: 2,
      signal: new AbortController().signal,
    });
    expect(results.map((r) => r.status)).toEqual(["failed", "ok"]);
  });

  it("quotes the parent turn's original request in every worker's brief", async () => {
    const { deps, calls } = harness(async () => turnResult());
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(2),
      maxWorkers: 2,
      originalRequest: "Build a snake game with a dark theme",
      signal: new AbortController().signal,
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.userMessage).toContain(
        "ORIGINAL REQUEST — context only; your task is below.",
      );
      expect(call.userMessage).toContain("Build a snake game with a dark theme");
    }
    expect(calls[0]!.userMessage).toContain("Do part 0");
    expect(calls[1]!.userMessage).toContain("Do part 1");
  });

  it("renders the fan-out's contract into every worker's brief", async () => {
    const { deps, calls } = harness(async () => turnResult());
    await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(2),
      maxWorkers: 2,
      contract: {
        owners: { "a.js": "t0", "b.js": "t1" },
        provides: [{ task: "t0", kind: "symbol", name: "A", in: "a.js" }],
        requires: [{ task: "t1", name: "A" }],
      },
      signal: new AbortController().signal,
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.userMessage).toContain("CONTRACT — the interface between the parts");
      expect(call.userMessage).toContain("- [t0] symbol A in a.js");
    }
    expect(calls[0]!.userMessage).toContain("You own: a.js");
    expect(calls[0]!.userMessage).toContain("You provide: symbol A in a.js");
    expect(calls[1]!.userMessage).toContain("You own: b.js");
    expect(calls[1]!.userMessage).toContain("You may rely on: A (symbol from t0 in a.js)");
  });

  it("reports max_steps, not ok, when the worker replied on its forced final step", async () => {
    const { deps } = harness(async ({ options }) => {
      options.eventHook?.({
        type: "llm_event",
        event: {
          type: "assistant_reply",
          text: "the step limit was reached before the file write could be executed",
        },
      });
      return turnResult({
        reason: "reply",
        stepCount: 7,
        stopCause: "step_ceiling",
      });
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(results[0]).toMatchObject({ status: "max_steps", stepCount: 7 });
    expect(results[0]!.notes?.[0]).toMatch(/step limit \(7 steps\)/);
  });

  it("reports the worker's own time limit as a timeout, not as a cancellation", async () => {
    const { deps } = harness(
      ({ options }) =>
        new Promise<RunTurnResult>((resolve) => {
          // Served, then out of time — which is the case this test is
          // about. A worker that never produced a token is `queued`
          // instead; see worker-queue-clock.test.ts.
          options.eventHook?.({
            type: "llm_event",
            event: { type: "assistant_delta", text: "…" },
          });
          options.signal!.addEventListener(
            "abort",
            () => resolve(turnResult({ reason: "cancelled", stepCount: 2 })),
            { once: true },
          );
        }),
    );
    const results = await runWorkerTasks(deps, {
      ...BASE,
      workerTimeoutMs: 30,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    // `timeout`, not `max_steps`: the two have different remedies, and
    // telling the orchestrator "out of steps" about a worker that ran out
    // of time sent it to raise the wrong budget.
    expect(results[0]).toMatchObject({ status: "timeout", stepCount: 2 });
    expect(results[0]!.notes?.[0]).toMatch(/time limit/);
  });

  it("fails an ok task whose declared file does not exist, and notes untouched inputs", async () => {
    // Three times a worker replied "Implemented `js/scene.js`" — once
    // with invented tool results — and the file was not on disk.
    const dir = mkdtempSync(join(tmpdir(), "fusion-runner-files-"));
    try {
      writeFileSync(join(dir, "spec.md"), "the spec");
      const past = new Date(Date.now() - 60_000);
      utimesSync(join(dir, "spec.md"), past, past);
      const { deps, events } = harness(async ({ options }) => {
        writeFileSync(join(dir, "index.html"), "<html></html>");
        options.eventHook?.({
          type: "llm_event",
          event: {
            type: "assistant_reply",
            text: "Implemented `js/scene.js` and index.html",
          },
        });
        return turnResult({ stepCount: 5 });
      });
      deps.workingDir = dir;
      const results = await runWorkerTasks(deps, {
        ...BASE,
        tasks: [
          {
            id: "t0",
            title: "Scene",
            instructions: "Write the scene",
            files: ["index.html", "js/scene.js", "spec.md", "js/**/*.js"],
          },
        ],
        maxWorkers: 1,
        signal: new AbortController().signal,
      });
      expect(results[0]).toMatchObject({
        status: "failed",
        error: "declared file js/scene.js does not exist after the task",
        notes: ["spec.md unchanged by this task"],
      });
      expect(events.at(-1)!.event).toMatchObject({
        type: "fusion_worker",
        phase: "failed",
        summary: "declared file js/scene.js does not exist after the task",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports no_changes for an ok task that declared files, wrote nothing and changed nothing", async () => {
    // "js/main.js unchanged by this task / I'm done!" came back `ok`.
    const dir = mkdtempSync(join(tmpdir(), "fusion-runner-files-"));
    try {
      mkdirSync(join(dir, "js"));
      writeFileSync(join(dir, "js", "main.js"), "old");
      const past = new Date(Date.now() - 60_000);
      utimesSync(join(dir, "js", "main.js"), past, past);
      const { deps, events } = harness(async ({ options }) => {
        options.eventHook?.({
          type: "llm_event",
          event: {
            type: "tool_call_executed",
            result: { tool: "os.fs.read", status: "ok", summary: "old", details: {}, truncated: false },
            batchIndex: 0,
            batchSize: 1,
          },
        });
        options.eventHook?.({
          type: "llm_event",
          event: { type: "assistant_reply", text: "I'm done!" },
        });
        return turnResult({ stepCount: 2 });
      });
      deps.workingDir = dir;
      const results = await runWorkerTasks(deps, {
        ...BASE,
        tasks: [
          { id: "t0", title: "Main", instructions: "Fix main", files: ["js/main.js"] },
        ],
        maxWorkers: 1,
        signal: new AbortController().signal,
      });
      expect(results[0]).toMatchObject({
        status: "no_changes",
        reply: "I'm done!",
        tools: { writes: 0 },
        notes: [
          "js/main.js unchanged by this task",
          "no write, edit or patch call succeeded and no declared file changed",
        ],
      });
      expect(results[0]).not.toHaveProperty("error");
      expect(events.at(-1)!.event).toMatchObject({
        type: "fusion_worker",
        phase: "finished",
        summary: "no changes — I'm done!",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("carries a replaced input onto the row through the declared-file check, whatever the status becomes (F43)", async () => {
    // The Gemma worker that wrote a 9-row sample over the user's
    // 2,401-row `sales.csv`: the guard's hit rides the write result's
    // details, and the row must keep it when the status is folded.
    const dir = mkdtempSync(join(tmpdir(), "fusion-runner-files-"));
    try {
      const replaced = {
        path: join(dir, "sales.csv"),
        display: "sales.csv",
        bytesBefore: 60_000,
        linesBefore: 2401,
        linesAfter: 9,
        shrunk: true,
        headerChanged: false,
        saved: "saved",
        copy: "1-sales.csv",
      };
      const { deps } = harness(async ({ options }) => {
        writeFileSync(join(dir, "sales.csv"), "sku,qty\n1,2\n");
        options.eventHook?.({
          type: "llm_event",
          event: {
            type: "tool_call_executed",
            result: {
              tool: "os.fs.write",
              status: "ok",
              summary: "⚠ replaced the user's file `sales.csv` (2,401 lines → 9); …",
              details: { replaced },
              truncated: false,
            },
            batchIndex: 0,
            batchSize: 1,
          },
        });
        options.eventHook?.({
          type: "llm_event",
          event: { type: "assistant_reply", text: "Wrote the sample" },
        });
        return turnResult({ stepCount: 2 });
      });
      deps.workingDir = dir;
      const signal = new AbortController().signal;
      const [ok] = await runWorkerTasks(deps, {
        ...BASE,
        tasks: [{ id: "t0", title: "Sales", instructions: "x", files: ["sales.csv"] }],
        maxWorkers: 1,
        signal,
      });
      // The status stands — the write landed and the reply may be right.
      expect(ok).toMatchObject({
        status: "ok",
        tools: { writes: 1 },
        replacedInputs: [
          { path: "sales.csv", tool: "os.fs.write", linesBefore: 2401, linesAfter: 9, saved: "saved" },
        ],
      });
      // A declared file missing turns the row `failed`; the replaced
      // input is still on it.
      const [failed] = await runWorkerTasks(deps, {
        ...BASE,
        tasks: [{ id: "t1", title: "Sales", instructions: "x", files: ["sales.csv", "chart.png"] }],
        maxWorkers: 1,
        signal,
      });
      expect(failed).toMatchObject({
        status: "failed",
        error: "declared file chart.png does not exist after the task",
        replacedInputs: [{ path: "sales.csv" }],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never reports no_changes for a task without declared files, or one whose write succeeded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-runner-files-"));
    try {
      writeFileSync(join(dir, "notes.md"), "old");
      const past = new Date(Date.now() - 60_000);
      utimesSync(join(dir, "notes.md"), past, past);
      const research = harness(async ({ options }) => {
        options.eventHook?.({
          type: "llm_event",
          event: { type: "assistant_reply", text: "the answer" },
        });
        return turnResult();
      });
      research.deps.workingDir = dir;
      const [plain] = await runWorkerTasks(research.deps, {
        ...BASE,
        tasks: [{ id: "t0", title: "Research", instructions: "Read and report" }],
        maxWorkers: 1,
        signal: new AbortController().signal,
      });
      expect(plain!.status).toBe("ok");

      // A successful write call is the evidence, even when the declared
      // path is a glob the disk check cannot stat.
      const wrote = harness(async ({ options }) => {
        options.eventHook?.({
          type: "llm_event",
          event: {
            type: "tool_call_executed",
            result: { tool: "os.fs.write", status: "ok", summary: "wrote", details: {}, truncated: false },
            batchIndex: 0,
            batchSize: 1,
          },
        });
        return turnResult();
      });
      wrote.deps.workingDir = dir;
      const [written] = await runWorkerTasks(wrote.deps, {
        ...BASE,
        tasks: [{ id: "t0", title: "Write", instructions: "x", files: ["js/**/*.js"] }],
        maxWorkers: 1,
        signal: new AbortController().signal,
      });
      expect(written).toMatchObject({ status: "ok", tools: { writes: 1 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails an ok task whose declared file was overwritten with a placeholder (ATO-883)", async () => {
    // Measured: a 367-line file replaced with "..." 3 s later, reply "...", status ok.
    const dir = mkdtempSync(join(tmpdir(), "fusion-runner-files-"));
    try {
      const { deps } = harness(async ({ options }) => {
        writeFileSync(join(dir, "scene.js"), "...");
        options.eventHook?.({
          type: "llm_event",
          event: { type: "assistant_reply", text: "..." },
        });
        return turnResult({ stepCount: 3 });
      });
      deps.workingDir = dir;
      const results = await runWorkerTasks(deps, {
        ...BASE,
        tasks: [{ id: "t0", title: "Scene", instructions: "Write it", files: ["scene.js"] }],
        maxWorkers: 1,
        signal: new AbortController().signal,
      });
      expect(results[0]).toMatchObject({
        status: "failed",
        error: 'declared file scene.js is only the placeholder "..."',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves an ok task ok when every declared file was written", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-runner-files-"));
    try {
      const { deps } = harness(async ({ options }) => {
        writeFileSync(join(dir, "index.html"), "<html></html>");
        // A reply that reports something: an empty one is noted (ATO-883).
        options.eventHook?.({
          type: "llm_event",
          event: { type: "assistant_reply", text: "Wrote index.html" },
        });
        return turnResult({ stepCount: 2 });
      });
      deps.workingDir = dir;
      const results = await runWorkerTasks(deps, {
        ...BASE,
        tasks: [
          {
            id: "t0",
            title: "Page",
            instructions: "Write it",
            files: ["index.html"],
          },
        ],
        maxWorkers: 1,
        signal: new AbortController().signal,
      });
      expect(results[0]!.status).toBe("ok");
      expect(results[0]).not.toHaveProperty("error");
      expect(results[0]).not.toHaveProperty("notes");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("carries the worker's provider failure and a remediation hint to the orchestrator", async () => {
    const { deps, events } = harness(async ({ options }) => {
      options.eventHook?.({ type: "turn_started", turnIndex: 0 });
      options.eventHook?.({
        type: "loop_failed",
        error: new Error(
          'llama-server HTTP 500: {"error":{"message":"Context size has been exceeded."}}',
        ),
        category: "transport",
      });
      return turnResult({ reason: "failed", stepCount: 0 });
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(results[0]).toMatchObject({
      status: "failed",
      hint: WORKER_HINT_CONTEXT,
    });
    expect(results[0]!.error).toContain("Context size has been exceeded");
    const last = events.at(-1)!.event;
    expect(last).toMatchObject({ type: "fusion_worker", phase: "failed" });
    expect(last.type === "fusion_worker" ? last.summary : "").toContain(
      "Context size has been exceeded",
    );
  });

  it("falls back to the session's stored error when the hook saw no loop failure", async () => {
    const lastError =
      "llama-server accepted the request but sent no first token within 120000ms — it may still be evaluating the prompt";
    const { deps } = harness(async () =>
      turnResult({
        reason: "failed",
        stepCount: 0,
        session: {
          ...createEmptySessionState({ id: "s-x", workingDir: "/repo" }),
          lastError,
        },
      }),
    );
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(results[0]).toMatchObject({
      status: "failed",
      error: lastError,
      hint: WORKER_HINT_SATURATED,
    });
  });
});

/**
 * The field row, twice in a row: `failed — (0 steps, 306s, 0 tool calls,
 * 0 errors) — error: fetch failed`, and nothing else. The queue watchdog
 * owns this diagnosis but never sees this worker: the transport killed
 * the request before the watchdog's budget was up.
 */
describe("a first request that died on the transport", () => {
  it("sends a worker that was alone on the leg to the daemon, keeping the transport's own word", async () => {
    const { deps } = harness(async () => {
      throw new Error("fetch failed");
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(results[0]).toMatchObject({
      status: "failed",
      stepCount: 0,
      queueWaitMs: null,
      // The evidence stays: the hint is added beside the cause, not
      // instead of it.
      error: "fetch failed",
      hint: WORKER_HINT_UNSERVED,
    });
  });

  it("blames the fan-out's width only when there was something to queue behind", async () => {
    const { deps } = harness(async () => {
      throw new Error("fetch failed");
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(2),
      maxWorkers: 2,
      signal: new AbortController().signal,
    });
    expect(results[0]).toMatchObject({
      status: "failed",
      error: "fetch failed",
      hint: WORKER_HINT_QUEUED,
    });
  });

  it("leaves a worker that was served and only then lost its socket alone", async () => {
    const { deps } = harness(async ({ options }) => {
      options.eventHook?.({
        type: "llm_event",
        event: { type: "assistant_delta", text: "…" },
      });
      throw new Error("fetch failed");
    });
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(results[0]).toMatchObject({
      status: "failed",
      error: "fetch failed",
    });
    expect(results[0]!.queueWaitMs).not.toBeNull();
    expect(results[0]).not.toHaveProperty("hint");
  });

  it("leaves a worker that had already stepped alone", async () => {
    const { deps } = harness(async () =>
      turnResult({
        reason: "failed",
        stepCount: 3,
        session: {
          ...createEmptySessionState({ id: "s-x", workingDir: "/repo" }),
          lastError: "fetch failed",
        },
      }),
    );
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(results[0]).toMatchObject({
      status: "failed",
      stepCount: 3,
      error: "fetch failed",
    });
    expect(results[0]).not.toHaveProperty("hint");
  });
});

describe("worker limits from throughput (F19)", () => {
  it("estimateWorkerTimeoutMs sizes from the brief, the declared files and the measured speed", () => {
    const ceilingMs = 2_700_000;
    // No measurement (or a cloud leg): the ceiling, as before.
    expect(estimateWorkerTimeoutMs({ briefChars: 4000, declaredFiles: 2, tokensPerSecond: null, ceilingMs })).toBe(ceilingMs);
    expect(estimateWorkerTimeoutMs({ briefChars: 4000, declaredFiles: 2, tokensPerSecond: 0, ceilingMs })).toBe(ceilingMs);
    // (4000/4 + 2×2000) tokens / 10 tok/s × 3 = 1,500 s = 25 min.
    expect(estimateWorkerTimeoutMs({ briefChars: 4000, declaredFiles: 2, tokensPerSecond: 10, ceilingMs })).toBe(1_500_000);
    // Fast machine, small task: the 10-minute floor.
    expect(estimateWorkerTimeoutMs({ briefChars: 400, declaredFiles: 1, tokensPerSecond: 200, ceilingMs })).toBe(WORKER_TIMEOUT_FLOOR_MS);
    // Slow machine, big task: the ceiling.
    expect(estimateWorkerTimeoutMs({ briefChars: 16_000, declaredFiles: 8, tokensPerSecond: 3, ceilingMs })).toBe(ceilingMs);
    // A ceiling below the floor is the operator's pin: honoured as is.
    expect(estimateWorkerTimeoutMs({ briefChars: 400, declaredFiles: 1, tokensPerSecond: 200, ceilingMs: 60_000 })).toBe(60_000);
  });

  it("estimateWorkerTimeoutMs uses the planner's output estimate when it is bigger (ATO-1363)", () => {
    const ceilingMs = 2_700_000;
    // (4000/4 + 9,000 stated) / 10 tok/s × 3 = 3,000 s = 50 min → ceiling.
    expect(estimateWorkerTimeoutMs({ briefChars: 4000, declaredFiles: 1, tokensPerSecond: 10, ceilingMs, outputTokens: 9_000 })).toBe(ceilingMs);
    // (4000/4 + 4,000 stated) / 10 × 3 = 1,500 s.
    expect(estimateWorkerTimeoutMs({ briefChars: 4000, declaredFiles: 1, tokensPerSecond: 10, ceilingMs, outputTokens: 4_000 })).toBe(1_500_000);
    // Smaller than the per-file guess: never shortens the limit.
    expect(estimateWorkerTimeoutMs({ briefChars: 4000, declaredFiles: 2, tokensPerSecond: 10, ceilingMs, outputTokens: 100 })).toBe(1_500_000);
    // Absent or null: exactly as before.
    expect(estimateWorkerTimeoutMs({ briefChars: 4000, declaredFiles: 2, tokensPerSecond: 10, ceilingMs, outputTokens: null })).toBe(1_500_000);
  });

  it("gives each worker turn its own estimated time limit on a measured local leg", async () => {
    const { deps, calls } = harness(async () => turnResult());
    const withFiles = { ...tasks(1)[0]!, files: ["a.js", "b.js"] };
    await runWorkerTasks(deps, {
      ...BASE,
      workerTimeoutMs: 2_700_000,
      localTokensPerSecond: 10,
      tasks: [withFiles],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    const briefChars = calls[0]!.userMessage.length;
    const expected = estimateWorkerTimeoutMs({
      briefChars,
      declaredFiles: 2,
      tokensPerSecond: 10,
      ceilingMs: 2_700_000,
    });
    // The estimate itself is unchanged — the loop is handed it plus the
    // queue allowance, for the reason above.
    expect(calls[0]!.options.taskMaxDurationMs).toBe(
      expected + Math.floor(expected / 3),
    );
    expect(expected).toBeGreaterThanOrEqual(WORKER_TIMEOUT_FLOOR_MS);
    expect(expected).toBeLessThan(2_700_000);

    const unmeasured = harness(async () => turnResult());
    await runWorkerTasks(unmeasured.deps, {
      ...BASE,
      workerTimeoutMs: 2_700_000,
      localTokensPerSecond: null,
      tasks: [withFiles],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(unmeasured.calls[0]!.options.taskMaxDurationMs).toBe(
      2_700_000 + 900_000,
    );
  });
});


describe("early hand-back when nothing is written (D4 / F19, F42)", () => {
  const stepStarted = (stepIndex: number): AgentLoopEvent => ({ type: "step_started", stepIndex });
  const stepFinished = (stepIndex: number): AgentLoopEvent => ({
    type: "step_finished",
    stepIndex,
    summary: "step done",
    durationMs: 1,
  });
  const wrote = (tool = "os.fs.write"): AgentLoopEvent => ({
    type: "llm_event",
    event: {
      type: "tool_call_executed",
      result: { tool, status: "ok", summary: "wrote a.js", details: {}, truncated: false },
      batchIndex: 0,
      batchSize: 1,
    },
  });
  const read = (): AgentLoopEvent => ({
    type: "llm_event",
    event: {
      type: "tool_call_executed",
      result: { tool: "os.fs.read", status: "ok", summary: "read main.js: 40 lines", details: {}, truncated: false },
      batchIndex: 0,
      batchSize: 1,
    },
  });
  const replied = (): AgentLoopEvent => ({
    type: "llm_event",
    event: { type: "assistant_reply", text: "done" },
  });
  type TurnOptions = Parameters<WorkerRunnerDeps["runTurn"]>[2];

  /**
   * A worker that reads at every step and writes at `writeAtStep`, if
   * ever. Mirrors the loop's order: the signal is checked at the top of
   * a step, a step's tool result lands before its `step_finished`.
   */
  function stepping(writeAtStep: number | null) {
    return async ({ options }: { options: TurnOptions }) => {
      for (let step = 1; step <= 8; step += 1) {
        if (options.signal?.aborted) {
          return turnResult({ reason: "cancelled", stepCount: step - 1 });
        }
        options.eventHook?.(stepStarted(step - 1));
        options.eventHook?.(step === writeAtStep ? wrote() : read());
        options.eventHook?.(stepFinished(step - 1));
      }
      options.eventHook?.(replied());
      return turnResult({ stepCount: 8 });
    };
  }

  /**
   * A worker whose current step is one long generation: `completedBefore`
   * read-only steps finish at once, then the next step starts and its
   * completion stays in flight until the test releases it (it then
   * writes the file and replies) or the signal aborts — the two ways a
   * streaming request ends in the real loop.
   */
  function generating(completedBefore: number) {
    let release: (() => void) | undefined;
    const runTurn = ({ options }: { options: TurnOptions }) =>
      new Promise<RunTurnResult>((resolve) => {
        for (let i = 0; i < completedBefore; i += 1) {
          options.eventHook?.(stepStarted(i));
          options.eventHook?.(read());
          options.eventHook?.(stepFinished(i));
        }
        options.eventHook?.(stepStarted(completedBefore));
        // A generating worker is one the server is answering: it streams.
        // Without a token the runner cannot tell it from a worker still
        // queued behind a busy slot, which is the whole point of the
        // queue budget.
        options.eventHook?.({
          type: "llm_event",
          event: { type: "assistant_delta", text: "…" },
        });
        options.signal?.addEventListener(
          "abort",
          () => resolve(turnResult({ reason: "cancelled", stepCount: completedBefore })),
          { once: true },
        );
        release = () => {
          options.eventHook?.(wrote());
          options.eventHook?.(stepFinished(completedBefore));
          options.eventHook?.(replied());
          resolve(turnResult({ stepCount: completedBefore + 1 }));
        };
      });
    return { runTurn, release: () => release!() };
  }

  it("hands a task with declared files back once half the steps pass with no write", async () => {
    const { deps, events } = harness(stepping(null));
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(result!.status).toBe("needs_orchestrator");
    // Half of 8 is 4: the fifth step is the one that is not taken.
    expect(result!.reply).toMatch(/^handed back early: no file written by half the budget \(4 of 8 steps/);
    expect(result!.reply).toContain("what I found: 4 tool calls (os.fs.read×4)");
    expect(result!.reply).toContain("read main.js: 40 lines");
    expect(result!.stepCount).toBe(4);
    expect(result!.error).toBeUndefined();
    expect(result!.notes).toContainEqual(
      expect.stringContaining(
        "handed back early: declared files but wrote none by half the budget (4 steps completed, none a successful write)",
      ),
    );
    // `usage` lines now ride along every finished step (ATO-1364).
    const finished = events.map((e) => e.event).find((e) => e.type === "fusion_worker" && e.phase !== "started" && e.phase !== "tool" && e.phase !== "usage");
    expect(finished).toMatchObject({
      phase: "finished",
      summary: "needs the orchestrator",
      status: "needs_orchestrator",
      stepCount: 4,
      stepBudget: 8,
    });
  });

  it("lets a worker that wrote something before the half-way mark run on", async () => {
    // The declared file exists afterwards, so the ground-truth check
    // has nothing to downgrade and the status is the loop's own.
    const workingDir = mkdtempSync(join(tmpdir(), "atomic-handback-"));
    writeFileSync(join(workingDir, "a.js"), "ok\n");
    const { deps } = harness(stepping(3));
    deps.workingDir = workingDir;
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(result!.status).toBe("ok");
    expect(result!.stepCount).toBe(8);
  });

  it("never hands back a task that declared no files", async () => {
    const { deps } = harness(stepping(null));
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(result!.status).toBe("ok");
    expect(result!.stepCount).toBe(8);
  });

  it("hands back once three same-result steps completed, even when half the budget is one (F42, F46)", async () => {
    // Half of 3 is 1, but one completed step is a worker that read the
    // spec, and two are not yet a stall: the step half waits for the
    // same result three times (F46), and names it on the note.
    const { deps } = harness(stepping(null));
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 3,
      tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(result!.status).toBe("needs_orchestrator");
    expect(result!.reply).toMatch(/^handed back early: no file written by half the budget \(3 of 3 steps/);
    expect(result!.stepCount).toBe(3);
    expect(result!.notes).toContainEqual(
      expect.stringContaining(
        "(3 steps completed, none a successful write) (stalled: same result 3×)",
      ),
    );
  });

  const shell = (summary: string): AgentLoopEvent => ({
    type: "llm_event",
    event: {
      type: "tool_call_executed",
      result: { tool: "os.shell.run", status: "ok", summary, details: {}, truncated: false },
      batchIndex: 0,
      batchSize: 1,
    },
  });
  const failedShell = (summary: string): AgentLoopEvent => ({
    type: "llm_event",
    event: {
      type: "tool_call_executed",
      result: { tool: "os.shell.run", status: "error", summary, details: {}, truncated: false },
      batchIndex: 0,
      batchSize: 1,
    },
  });
  const readOf = (file: string): AgentLoopEvent => ({
    type: "llm_event",
    event: {
      type: "tool_call_executed",
      result: { tool: "os.fs.read", status: "ok", summary: `read ${file}: 12 lines`, details: {}, truncated: false },
      batchIndex: 0,
      batchSize: 1,
    },
  });

  /** A worker whose step `i` (1-based) emits `resultAt(i)`; replies after `total` steps. */
  function steppingWith(resultAt: (step: number) => AgentLoopEvent, total = 8) {
    return async ({ options }: { options: TurnOptions }) => {
      for (let step = 1; step <= total; step += 1) {
        if (options.signal?.aborted) {
          return turnResult({ reason: "cancelled", stepCount: step - 1 });
        }
        options.eventHook?.(stepStarted(step - 1));
        options.eventHook?.(resultAt(step));
        options.eventHook?.(stepFinished(step - 1));
      }
      options.eventHook?.(replied());
      return turnResult({ stepCount: total });
    };
  }

  it("runs a busy worker to its budget: distinct successful shell calls are not a stall (F46)", async () => {
    // Live: a worker hashing one file per shell call was handed back at
    // half its 30 steps and never reached its write. Each step is a
    // different, successful result — that is work, not a loop.
    const { deps } = harness(steppingWith((step) => shell(`sha256sum file${step}.txt: exit 0`)));
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: [{ ...tasks(1)[0]!, files: ["js/**/*.js"] }],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(result!.status).not.toBe("needs_orchestrator");
    expect(result!.stepCount).toBe(8);
    expect(result!.reply).toBe("done");
    expect(result!.notes ?? []).not.toContainEqual(expect.stringContaining("handed back"));
  });

  it("hands back when the LAST three steps returned the same result, after busy ones (F46)", async () => {
    // Two distinct hashes, then the same missing-file error three times
    // — a worker waiting for a sibling's output that does not exist yet.
    const { deps } = harness(
      steppingWith((step) =>
        step <= 2
          ? shell(`sha256sum file${step}.txt: exit 0`)
          : failedShell("cat manifest.json: No such file or directory (exit 1)"),
      ),
    );
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(result!.status).toBe("needs_orchestrator");
    // Half of 8 is 4, but step 4 is only the second repeat; the fifth completes the three.
    expect(result!.reply).toMatch(/^handed back early: no file written by half the budget \(5 of 8 steps/);
    expect(result!.stepCount).toBe(5);
    expect(result!.notes).toContainEqual(
      expect.stringContaining("(5 steps completed, none a successful write) (stalled: same result 3×)"),
    );
  });

  it("hands back a worker that only read for six steps, however different the reads (F46)", async () => {
    const { deps } = harness(steppingWith((step) => readOf(`src/file${step}.js`)));
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(result!.status).toBe("needs_orchestrator");
    // Past half the steps at 4, but distinct reads are not the same
    // result; the read-only rule needs six of them.
    expect(result!.reply).toMatch(/^handed back early: no file written by half the budget \(6 of 8 steps/);
    expect(result!.stepCount).toBe(6);
    expect(result!.notes).toContainEqual(
      expect.stringContaining("(6 steps completed, none a successful write) (stalled: read-only for 6 steps)"),
    );
  });

  it("detectStall names the rule that fired, both when both do (F46)", () => {
    const same = { fingerprint: "os.shell.run|error|cat x: no such file", busy: false };
    const busy = (n: number) => ({ fingerprint: `os.shell.run|ok|sha ${n}`, busy: true });
    const read = (n: number) => ({ fingerprint: `os.fs.read|ok|read ${n}`, busy: false });
    expect(detectStall([])).toBeUndefined();
    expect(detectStall([same, same])).toBeUndefined();
    expect(detectStall([busy(1), same, same, same])).toBe("same result 3×");
    expect(detectStall([busy(1), busy(2), busy(3), busy(4), busy(5), busy(6), busy(7)])).toBeUndefined();
    expect(detectStall([busy(1), read(1), read(2), read(3), read(4), read(5), read(6)])).toBe(
      "read-only for 6 steps",
    );
    // A failed shell call is not a success from a non-read tool either.
    expect(detectStall([read(1), read(2), read(3), same, same, same])).toBe(
      "same result 3× / read-only for 6 steps",
    );
    // Five read-only steps after a busy one: neither rule.
    expect(detectStall([busy(1), read(1), read(2), read(3), read(4), read(5)])).toBeUndefined();
  });

  it("never hands back on one completed step: a worker that reads once and then writes runs on (F42)", async () => {
    // Half of 2 is 1; F19 would have stopped this worker as it started
    // its second step — the write. A glob keeps the disk check out of
    // it, so the write call is the evidence.
    const { deps } = harness(stepping(2));
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 2,
      tasks: [{ ...tasks(1)[0]!, files: ["js/**/*.js"] }],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(result!).toMatchObject({ status: "ok", stepCount: 8, tools: { writes: 1 } });
  });

  it("keeps generating past half the time limit while the first completion is still streaming (F42)", async () => {
    // Live: a 6 tok/s worker was 1,350 s — half its limit — into its
    // FIRST completion, 7,293 tokens of the file it was about to write,
    // when F19's timer stopped it. Nothing has completed, nothing is
    // checked: the worker runs on and the write lands.
    vi.useFakeTimers();
    try {
      const worker = generating(0);
      const { deps, calls } = harness(worker.runTurn);
      let done = false;
      const run = runWorkerTasks(deps, {
        ...BASE,
        workerTimeoutMs: 60_000,
        tasks: [{ ...tasks(1)[0]!, files: ["js/**/*.js"] }],
        maxWorkers: 1,
        signal: new AbortController().signal,
      }).then((results) => {
        done = true;
        return results;
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(calls[0]!.options.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(calls[0]!.options.signal?.aborted).toBe(false);
      expect(done).toBe(false);
      worker.release();
      const [result] = await run;
      expect(result!).toMatchObject({ status: "ok", reply: "done", stepCount: 1, tools: { writes: 1 } });
      expect(result!.notes).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not hand back a worker with one completed step and a long in-flight generation (F42)", async () => {
    // One read step done, the second step's completion streaming past
    // half the time limit: the floor is two completed steps, and a
    // check only runs at a step boundary anyway.
    vi.useFakeTimers();
    try {
      const worker = generating(1);
      const { deps, calls } = harness(worker.runTurn);
      let done = false;
      const run = runWorkerTasks(deps, {
        ...BASE,
        workerMaxSteps: 8,
        workerTimeoutMs: 60_000,
        tasks: [{ ...tasks(1)[0]!, files: ["js/**/*.js"] }],
        maxWorkers: 1,
        signal: new AbortController().signal,
      }).then((results) => {
        done = true;
        return results;
      });
      await vi.advanceTimersByTimeAsync(45_000);
      expect(calls[0]!.options.signal?.aborted).toBe(false);
      expect(done).toBe(false);
      worker.release();
      const [result] = await run;
      expect(result!).toMatchObject({ status: "ok", stepCount: 2, tools: { calls: 2, writes: 1 } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands back at a step boundary once two steps completed past half the time, not at one (F42)", async () => {
    vi.useFakeTimers();
    try {
      let abortedAfterFirst: boolean | undefined;
      const { deps } = harness(async ({ options }) => {
        // The first step's completion takes 31 s of a 60 s limit.
        options.eventHook?.(stepStarted(0));
        options.eventHook?.(read());
        await new Promise((r) => setTimeout(r, 31_000));
        options.eventHook?.(stepFinished(0));
        abortedAfterFirst = options.signal?.aborted;
        options.eventHook?.(stepStarted(1));
        options.eventHook?.(read());
        await new Promise((r) => setTimeout(r, 1_000));
        options.eventHook?.(stepFinished(1));
        if (options.signal?.aborted) {
          return turnResult({ reason: "cancelled", stepCount: 2 });
        }
        options.eventHook?.(replied());
        return turnResult({ stepCount: 2 });
      });
      const run = runWorkerTasks(deps, {
        ...BASE,
        workerMaxSteps: 8,
        workerTimeoutMs: 60_000,
        tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
        maxWorkers: 1,
        signal: new AbortController().signal,
      });
      await vi.advanceTimersByTimeAsync(32_000);
      const [result] = await run;
      // One completed step past the half-way mark is not enough…
      expect(abortedAfterFirst).toBe(false);
      // …two are, and the check ran when the second finished.
      expect(result!.status).toBe("needs_orchestrator");
      expect(result!.reply).toMatch(/^handed back early: no file written by half the budget \(2 of 8 steps, 1 min of 1 min\)/);
      expect(result!.stepCount).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still ends a worker stuck in one endless step at its time limit (fake timers)", async () => {
    // The hand-back never fires mid-generation; the wall timeout is the
    // hard bound and does, exactly as before.
    vi.useFakeTimers();
    try {
      const worker = generating(0);
      const { deps, calls } = harness(worker.runTurn);
      let done = false;
      const run = runWorkerTasks(deps, {
        ...BASE,
        workerTimeoutMs: 60_000,
        tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
        maxWorkers: 1,
        signal: new AbortController().signal,
      }).then((results) => {
        done = true;
        return results;
      });
      await vi.advanceTimersByTimeAsync(59_999);
      expect(calls[0]!.options.signal?.aborted).toBe(false);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls[0]!.options.signal?.aborted).toBe(true);
      const [result] = await run;
      expect(result!).toMatchObject({ status: "timeout", stepCount: 0 });
      expect(result!.notes?.[0]).toMatch(/time limit/);
      expect(result!.reply).not.toContain("handed back");
      expect(result!.durationMs).toBe(60_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("runWorkerTasks — declared inputs (F51)", () => {
  function registry(log: string[]) {
    return {
      declare: (sessionId: string, paths: readonly string[]) =>
        log.push(`declare ${sessionId} ${paths.join(",")}`),
      clear: (sessionId: string) => log.push(`clear ${sessionId}`),
    };
  }

  it("declares the contract's inputs, resolved and without globs, for the worker's session before its turn and clears them after", async () => {
    const log: string[] = [];
    const { deps } = harness(async ({ session }) => {
      log.push(`turn ${session.id}`);
      return turnResult();
    });
    await runWorkerTasks(
      { ...deps, declaredInputs: registry(log) },
      {
        ...BASE,
        tasks: tasks(1),
        maxWorkers: 1,
        contract: { inputs: ["sales.csv", "data/*.csv", resolve("/abs/x.json")] },
        signal: new AbortController().signal,
      },
    );
    expect(log).toEqual([
      `declare s-w-1 ${resolve("/repo", "sales.csv")},${resolve("/abs/x.json")}`,
      "turn s-w-1",
      "clear s-w-1",
    ]);
  });

  it("declares nothing when the contract names no input, and still clears in the same finally", async () => {
    const log: string[] = [];
    const { deps } = harness(async ({ session }) => {
      log.push(`turn ${session.id}`);
      return turnResult();
    });
    await runWorkerTasks(
      { ...deps, declaredInputs: registry(log) },
      {
        ...BASE,
        tasks: tasks(1),
        maxWorkers: 1,
        contract: { inputs: ["js/*.js"], owners: { "a.js": "t0" } },
        signal: new AbortController().signal,
      },
    );
    expect(log).toEqual(["turn s-w-1", "clear s-w-1"]);
  });
});

describe("runWorkerTasks — task tree (ATO-940)", () => {
  type TurnOptions = Parameters<WorkerRunnerDeps["runTurn"]>[2];
  const read = (): AgentLoopEvent => ({
    type: "llm_event",
    event: {
      type: "tool_call_executed",
      result: { tool: "os.fs.read", status: "ok", summary: "read main.js: 40 lines", details: {}, truncated: false },
      batchIndex: 0,
      batchSize: 1,
    },
  });
  const PROPOSAL =
    "Too big.\n```split_proposal\n" +
    JSON.stringify({ tasks: [{ id: "a", instructions: "A" }, { id: "b", instructions: "B" }] }) +
    "\n```";

  /**
   * A worker that reads every step; once steered it either keeps reading
   * (`proposes: false`) or replies with a proposal on its next step.
   */
  function worker(proposes: boolean, steered: { at: number | null }) {
    return async ({ options }: { options: TurnOptions }) => {
      for (let step = 1; step <= 8; step += 1) {
        if (options.signal?.aborted) {
          return turnResult({ reason: "cancelled", stepCount: step - 1 });
        }
        if (proposes && steered.at !== null) {
          options.eventHook?.({
            type: "llm_event",
            event: { type: "assistant_reply", text: PROPOSAL },
          });
          return turnResult({ stepCount: step });
        }
        options.eventHook?.({ type: "step_started", stepIndex: step - 1 });
        options.eventHook?.(read());
        options.eventHook?.({
          type: "step_finished",
          stepIndex: step - 1,
          summary: "step done",
          durationMs: 1,
        });
      }
      return turnResult({ stepCount: 8 });
    };
  }

  it("steers a worker that may split at the half-budget mark, then hands it back after the grace steps", async () => {
    const steered = { at: null as number | null };
    const steers: string[] = [];
    const { deps } = harness(worker(false, steered));
    deps.steerWorker = (_id, text) => {
      steers.push(text);
      steered.at = 1;
      return true;
    };
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
      maxWorkers: 1,
      canProposeSplit: () => true,
      signal: new AbortController().signal,
    });
    expect(steers).toHaveLength(1);
    expect(steers[0]).toContain("split_proposal");
    expect(result!.status).toBe("needs_orchestrator");
    // Steered at 4 of 8, handed back two steps later.
    expect(result!.reply).toMatch(/^handed back early: no file written by half the budget \(6 of 8 steps/);
  });

  it("keeps a proposal reply clear of the declared-file check: its files are the children's", async () => {
    const steered = { at: null as number | null };
    const { deps } = harness(worker(true, steered));
    deps.steerWorker = () => {
      steered.at = 1;
      return true;
    };
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
      maxWorkers: 1,
      canProposeSplit: () => true,
      signal: new AbortController().signal,
    });
    expect(result!.status).toBe("ok");
    expect(result!.reply).toContain("```split_proposal");
    expect(result!.error).toBeUndefined();
  });

  it("is the old hand-back when the task may not split", async () => {
    const steers: string[] = [];
    const { deps } = harness(worker(false, { at: null }));
    deps.steerWorker = (_id, text) => {
      steers.push(text);
      return true;
    };
    const [result] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(steers).toEqual([]);
    expect(result!.reply).toMatch(/\(4 of 8 steps/);
  });
});

describe("runWorkerTasks — shouldStartTask (ATO-1406)", () => {
  it("does not start a task once shouldStartTask gives a reason, after the cap is asked", async () => {
    const { deps, calls } = harness(async () => turnResult());
    let stop: string | undefined;
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(3),
      maxWorkers: 1,
      signal: new AbortController().signal,
      shouldStartTask: () => stop,
      onTaskFinished: () => {
        stop = "the fan-out was stopped because the leg is broken";
      },
    });
    expect(calls).toHaveLength(1);
    expect(results.map((r) => r.status)).toEqual(["ok", "cancelled", "cancelled"]);
    expect(results[1]!.error).toBe(
      "not started: the fan-out was stopped because the leg is broken",
    );
  });

  it("lets the cap's reason win over the breaker's", async () => {
    const { deps } = harness(async () => turnResult());
    const results = await runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
      shouldStart: () => "the spend cap",
      shouldStartTask: () => "the breaker",
    });
    expect(results[0]!.error).toBe("not started: the spend cap");
  });
});

/**
 * A worker stopped on purpose aborts with a named reason (ATO-1677): the
 * provider rethrows `signal.reason` as is, and a plain `Error` there was
 * reported to Sentry as a crash (`Object.stop`). The fake turns below
 * read `signal.reason` on abort, the value a cloud request rejects with.
 */
describe("a stopped worker's abort reason (ATO-1677)", () => {
  type TurnOptions = Parameters<WorkerRunnerDeps["runTurn"]>[2];

  it("the person's stop aborts with a FusionWorkerStopError", async () => {
    const live = new FusionLiveWorkers();
    let started!: () => void;
    const running = new Promise<void>((r) => {
      started = r;
    });
    const reasons: unknown[] = [];
    const { deps } = harness(
      ({ options }: { options: TurnOptions }) =>
        new Promise<RunTurnResult>((resolve) => {
          // The request rejects with `signal.reason`; the loop catches it
          // and ends the turn, which is what the runner sees.
          options.signal?.addEventListener(
            "abort",
            () => {
              reasons.push(options.signal!.reason);
              resolve(turnResult({ reason: "cancelled", stepCount: 0 }));
            },
            { once: true },
          );
          started();
        }),
    );
    deps.liveWorkers = live;
    const run = runWorkerTasks(deps, {
      ...BASE,
      tasks: tasks(1),
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    await running;
    expect(live.stop("s-parent", "t0")).toBe(true);
    const [row] = await run;
    expect(row!.status).toBe("cancelled");
    expect(reasons).toHaveLength(1);
    const reason = reasons[0];
    expect(reason).toBeInstanceOf(FusionWorkerStopError);
    expect((reason as FusionWorkerStopError).name).toBe("FusionWorkerStopError");
    expect((reason as FusionWorkerStopError).reason).toBe("person");
    expect((reason as Error).message).toBe("stopped by the person");
  });

  it("an early hand-back aborts with a FusionWorkerStopError", async () => {
    const reasons: unknown[] = [];
    const { deps } = harness(async ({ options }: { options: TurnOptions }) => {
      for (let step = 1; step <= 8; step += 1) {
        if (options.signal?.aborted) {
          reasons.push(options.signal.reason);
          return turnResult({ reason: "cancelled", stepCount: step - 1 });
        }
        options.eventHook?.({ type: "step_started", stepIndex: step - 1 });
        options.eventHook?.({
          type: "llm_event",
          event: {
            type: "tool_call_executed",
            result: { tool: "os.fs.read", status: "ok", summary: "read main.js", details: {}, truncated: false },
            batchIndex: 0,
            batchSize: 1,
          },
        });
        options.eventHook?.({
          type: "step_finished",
          stepIndex: step - 1,
          summary: "step done",
          durationMs: 1,
        });
      }
      return turnResult({ stepCount: 8 });
    });
    const [row] = await runWorkerTasks(deps, {
      ...BASE,
      workerMaxSteps: 8,
      tasks: [{ ...tasks(1)[0]!, files: ["a.js"] }],
      maxWorkers: 1,
      signal: new AbortController().signal,
    });
    expect(row!.status).toBe("needs_orchestrator");
    expect(reasons).toHaveLength(1);
    const reason = reasons[0];
    expect(reason).toBeInstanceOf(FusionWorkerStopError);
    expect((reason as FusionWorkerStopError).reason).toBe("hand-back");
    expect((reason as Error).message).toBe(
      "handed back early: no file written by half the budget",
    );
  });
});

describe("retire ephemeral workers at task boundaries", () => {
  it("retires every concurrent worker once after successful and failed turns", async () => {
    const retired = new Set<string>();
    const {deps,calls} = harness(async ({session})=>{
      expect(retired.has(session.id)).toBe(false);
      if (session.id.endsWith("2")) throw Error("offline");
      return turnResult();
    });
    const release = vi.fn((id:string)=>{retired.add(id);});
    await runWorkerTasks({...deps,releaseEphemeralSession:release},{...BASE,tasks:tasks(32),maxWorkers:4,signal:new AbortController().signal});
    expect(release).toHaveBeenCalledTimes(32);
    expect(retired).toEqual(new Set(calls.map(c=>c.session.id)));
    expect(retired.has(BASE.parentSessionId)).toBe(false);
  });
  it("does not release the operator if a faulty factory returns the parent",async()=>{
    const {deps}=harness(async()=>turnResult());
    const release=vi.fn();
    await runWorkerTasks({...deps,createEphemeralSession:()=>createEmptySessionState({id:BASE.parentSessionId,workingDir:"/repo"}),releaseEphemeralSession:release},
      {...BASE,tasks:tasks(1),maxWorkers:1,signal:new AbortController().signal});
    expect(release).not.toHaveBeenCalled();
  });
  it("retires a freshly created session when setup throws before runTurn",async()=>{
    const {deps}=harness(async()=>turnResult());
    const release=vi.fn();
    deps.approvals.setSessionPolicy=()=>{throw Error("setup")};
    await expect(runWorkerTasks({...deps,releaseEphemeralSession:release},{...BASE,tasks:tasks(1),maxWorkers:1,signal:new AbortController().signal})).rejects.toThrow("setup");
    expect(release).toHaveBeenCalledTimes(1);
  });
});
