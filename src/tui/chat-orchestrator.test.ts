import { describe, expect, it, vi } from "vitest";

import { createEmptySessionState } from "../session/session-state.js";
import type { AgentRuntime } from "../runtime/bootstrap.js";
import { ChatOrchestrator, MAX_QUEUED_MESSAGES } from "./chat-orchestrator.js";
import { turnCancelBy } from "../agent/turn-cancel-reason.js";
import { makeTuiEventBus } from "./make-event-bus.js";
import type { LocalTurnGateFacts } from "./local-turn-gate.js";
import type { TuiAction } from "./tui-action.js";

/** Hermetic gate facts: never read the developer's real config/disk. */
const cloudGateFacts = (): LocalTurnGateFacts => ({
  activeProviderIsLocal: false,
  managedMode: false,
  modelId: null,
  modelDownloaded: true,
  fallbackChainLength: 1,
});

interface Deferred {
  promise: Promise<{
    session: ReturnType<typeof session>;
    reason: string;
    stepCount: number;
  }>;
  resolve: () => void;
}

function session(id = "s1") {
  return createEmptySessionState({ id, workingDir: "/tmp" });
}

function deferred(id: string): Deferred {
  let resolve!: () => void;
  const promise = new Promise<{
    session: ReturnType<typeof session>;
    reason: string;
    stepCount: number;
  }>((res) => {
    resolve = () =>
      res({ session: session(id), reason: "reply", stepCount: 1 });
  });
  return { promise, resolve };
}

/**
 * Minimal `AgentRuntime` stand-in. Every sub-orchestrator the
 * `ChatOrchestrator` constructor builds only stores references and
 * subscribes to the bus, so nothing here needs to do I/O.
 */
function stubRuntime(
  runTurn: (text: string, opts: { signal: AbortSignal }) => Promise<unknown>,
): AgentRuntime {
  return {
    createSession: () => session(),
    capabilities: { workingDir: "/tmp" },
    getSessionWorkspace: () => null,
    skillRegistry: { listAll: () => [] },
    skillCatalogDropped: 0,
    // The queue tests exercise the fallback path: a steer that is always
    // refused parks every mid-run submission in the orchestrator queue.
    steer: () => false,
    runTurn: (_s: unknown, text: string, opts: { signal: AbortSignal }) =>
      runTurn(text, opts),
    turnController: {isBusy:()=>false},
    sessionStore: {
      listSummaryPage: () => [],
      countUnreadable: () => 0,
      listRecent: () => [],
      load: () => null,
    },
    approvals: { clearSessionGrants: () => undefined },
    config: {
      update: { checkOnStartup: false, repo: "x/y" },
      tracing: { trace: { dir: "/tmp", enabled: false } },
    },
    profileStore: { list: () => [] },
    skillCatalog: [],
  } as unknown as AgentRuntime;
}

describe("ChatOrchestrator message queue", () => {
  it("runs the first message and parks the second until the first settles", async () => {
    const first = deferred("s1");
    const second = deferred("s1");
    const seen: string[] = [];
    const runTurn = vi.fn((text: string) => {
      seen.push(text);
      return (seen.length === 1 ? first : second).promise;
    });
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });

    orchestrator.sendMessage("first");
    orchestrator.sendMessage("second");
    expect(seen).toEqual(["first"]);
    expect(queueSnapshots(actions).at(-1)).toEqual(["second"]);

    first.resolve();
    await first.promise;
    await Promise.resolve();
    await Promise.resolve();

    expect(seen).toEqual(["first", "second"]);
    expect(queueSnapshots(actions).at(-1)).toEqual([]);
    second.resolve();
    await second.promise;
  });

  it("clearQueue drops parked messages without touching the running turn", async () => {
    const first = deferred("s1");
    const runTurn = vi.fn(() => first.promise);
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });

    orchestrator.sendMessage("running");
    orchestrator.sendMessage("parked-a");
    orchestrator.sendMessage("parked-b");
    expect(queueSnapshots(actions).at(-1)).toEqual(["parked-a", "parked-b"]);

    orchestrator.clearQueue();
    expect(queueSnapshots(actions).at(-1)).toEqual([]);
    expect(runTurn).toHaveBeenCalledTimes(1);

    first.resolve();
    await first.promise;
    await Promise.resolve();
    await Promise.resolve();
    // Nothing left to drain — the cleared queue really is empty.
    expect(runTurn).toHaveBeenCalledTimes(1);
  });

  it("clearQueue on an empty queue does not spam the bus", () => {
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(
      stubRuntime(() => new Promise(() => undefined)),
      bus,
      {
        maxSteps: 5,
        llamaUrl: "http://127.0.0.1:8080",
        readGateFacts: cloudGateFacts,
      },
    );
    orchestrator.clearQueue();
    // The idle boundary re-syncs an (empty) queue unconditionally; what
    // must not happen is a non-empty snapshot or an "aborted:" notice.
    expect(queueSnapshots(actions).every((q) => q.length === 0)).toBe(true);
  });

  it("moveQueued reorders the parked messages and the next turn runs the moved one (ATO-2476)", async () => {
    const first = deferred("s1");
    const seen: string[] = [];
    const runTurn = vi.fn((text: string) => {
      seen.push(text);
      return seen.length === 1 ? first.promise : new Promise<never>(() => undefined);
    });
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });

    orchestrator.sendMessage("running");
    orchestrator.sendMessage("parked-a");
    orchestrator.sendMessage("parked-b");
    orchestrator.sendMessage("parked-c");
    expect(orchestrator.moveQueued(2, 0)).toBe(true);
    expect(queueSnapshots(actions).at(-1)).toEqual(["parked-c", "parked-a", "parked-b"]);
    const published = queueSnapshots(actions).length;
    expect(orchestrator.moveQueued(0, 0)).toBe(false);
    expect(orchestrator.moveQueued(5, 0)).toBe(false);
    expect(queueSnapshots(actions).length).toBe(published);

    first.resolve();
    await first.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual(["running", "parked-c"]);
  });
});

describe("ChatOrchestrator abort", () => {
  it("discards parked messages instead of draining them into the next turn", async () => {
    const seen: string[] = [];
    const runTurn = vi.fn((text: string, opts: { signal: AbortSignal }) => {
      seen.push(text);
      return abortableTurn(opts.signal);
    });
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });

    orchestrator.sendMessage("running");
    orchestrator.sendMessage("parked-a");
    orchestrator.sendMessage("parked-b");
    expect(queueSnapshots(actions).at(-1)).toEqual(["parked-a", "parked-b"]);

    orchestrator.abortCurrentTurn();
    await settle();

    // One Esc stops everything: the parked messages must not become turns.
    expect(seen).toEqual(["running"]);
    expect(runTurn).toHaveBeenCalledTimes(1);
    expect(queueSnapshots(actions).at(-1)).toEqual([]);
    const aborted = noticeLines(actions).find((l) =>
      l.startsWith("aborted: dropped 2 parked messages"),
    );
    expect(aborted).toBeDefined();
    // The dropped texts ride along so the operator can copy them back.
    expect(aborted).toContain("1. parked-a");
    expect(aborted).toContain("2. parked-b");
  });

  it("stays quiet when the abort had nothing parked to drop", async () => {
    const runTurn = vi.fn((_text: string, opts: { signal: AbortSignal }) =>
      abortableTurn(opts.signal),
    );
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });

    orchestrator.sendMessage("running");
    orchestrator.abortCurrentTurn();
    await settle();

    // The idle boundary re-syncs an (empty) queue unconditionally; what
    // must not happen is a non-empty snapshot or an "aborted:" notice.
    expect(queueSnapshots(actions).every((q) => q.length === 0)).toBe(true);
    expect(
      noticeLines(actions).filter((l) => l.startsWith("aborted:")),
    ).toEqual([]);
  });
});

describe("ChatOrchestrator cancel reason (ATO-4565)", () => {
  for (const [label, stop, by] of [
    ["the person's stop", (o: ChatOrchestrator) => o.abortCurrentTurn(), "user"],
    ["a quit", (o: ChatOrchestrator) => o.quit(), "app"],
    ["a closed window", (o: ChatOrchestrator) => o.quit("window_closed"), "window_closed"],
  ] as const) {
    it(`aborts the running turn with who stopped it: ${label}`, async () => {
      let signal: AbortSignal | undefined;
      const runTurn = vi.fn((_text: string, opts: { signal: AbortSignal }) => {
        signal = opts.signal;
        return abortableTurn(opts.signal);
      });
      const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), makeTuiEventBus(), {
        maxSteps: 5,
        llamaUrl: "http://127.0.0.1:8080",
        readGateFacts: cloudGateFacts,
      });
      orchestrator.sendMessage("running");
      await vi.waitFor(() => expect(runTurn).toHaveBeenCalledTimes(1));
      stop(orchestrator);
      await settle();
      expect(turnCancelBy(signal)).toBe(by);
    });
  }
});

describe("ChatOrchestrator queue bound", () => {
  it("caps the queue and names how many messages it dropped", async () => {
    const first = deferred("s1");
    const seen: string[] = [];
    const runTurn = vi.fn((text: string) => {
      seen.push(text);
      return first.promise;
    });
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });

    orchestrator.sendMessage("running");
    for (let i = 0; i < MAX_QUEUED_MESSAGES + 3; i += 1) {
      orchestrator.sendMessage(`parked-${i}`);
    }

    const queued = queueSnapshots(actions).at(-1) ?? [];
    expect(queued).toHaveLength(MAX_QUEUED_MESSAGES);
    // FIFO: the cap drops the newest arrivals, never the ones already parked.
    expect(queued[0]).toBe("parked-0");
    expect(queued.at(-1)).toBe(`parked-${MAX_QUEUED_MESSAGES - 1}`);
    expect(runTurn).toHaveBeenCalledTimes(1);

    const full = noticeLines(actions).filter((l) =>
      l.startsWith("queue: full"),
    );
    expect(full).toHaveLength(3);
    expect(full.at(-1)).toBe(
      `queue: full at ${MAX_QUEUED_MESSAGES} — dropped 3 messages (returned to the editor); Esc stops the run, /queue clear empties it`,
    );

    first.resolve();
    await settle();
    // Exactly the parked messages run — the refused ones are gone for good.
    expect(seen).toEqual(["running", ...queued]);
    expect(seen).not.toContain(`parked-${MAX_QUEUED_MESSAGES}`);
  });

  it("re-publishes the queue on a rejected push so an optimistic insert cannot stick", () => {
    const runTurn = vi.fn(() => new Promise<never>(() => undefined));
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });

    orchestrator.sendMessage("running");
    for (let i = 0; i < MAX_QUEUED_MESSAGES; i += 1) {
      orchestrator.sendMessage(`parked-${i}`);
    }
    const beforeDrop = queueSnapshots(actions).length;

    orchestrator.sendMessage("rejected");

    const snapshots = queueSnapshots(actions);
    expect(snapshots).toHaveLength(beforeDrop + 1);
    expect(snapshots.at(-1)).toHaveLength(MAX_QUEUED_MESSAGES);
    expect(snapshots.at(-1)).not.toContain("rejected");
  });

  it("forgets the drop counter once the queue has room again", async () => {
    const first = deferred("s1");
    const runTurn = vi.fn(() => first.promise);
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });

    orchestrator.sendMessage("running");
    for (let i = 0; i < MAX_QUEUED_MESSAGES + 2; i += 1) {
      orchestrator.sendMessage(`parked-${i}`);
    }
    orchestrator.clearQueue();
    orchestrator.sendMessage("after-clear");
    // Refills to exactly the cap, then one more that must be refused.
    for (let i = 0; i < MAX_QUEUED_MESSAGES; i += 1) {
      orchestrator.sendMessage(`again-${i}`);
    }

    const full = noticeLines(actions).filter((l) =>
      l.startsWith("queue: full"),
    );
    // Two drops before the clear, then the counter restarts at 1 after it.
    expect(full.at(-1)).toBe(
      `queue: full at ${MAX_QUEUED_MESSAGES} — dropped 1 message (returned to the editor); Esc stops the run, /queue clear empties it`,
    );
  });
});

describe("ChatOrchestrator pre-turn local gate", () => {
  const blockedFacts = (): LocalTurnGateFacts => ({
    activeProviderIsLocal: true,
    managedMode: true,
    modelId: "qwen-3.5-4b",
    modelDownloaded: false,
    fallbackChainLength: 1,
  });

  function gateBlocks(actions: readonly TuiAction[]): readonly string[] {
    return actions
      .filter(
        (a): a is Extract<TuiAction, { type: "turn_gate_blocked" }> =>
          a.type === "turn_gate_blocked",
      )
      .map((a) => a.text);
  }

  it("blocks a fresh submit and returns the message to the editor", () => {
    const runTurn = vi.fn(() => Promise.resolve());
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: blockedFacts,
    });

    orchestrator.sendMessage("hello");

    expect(runTurn).not.toHaveBeenCalled();
    const blocks = gateBlocks(actions);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain("qwen-3.5-4b");
    expect(blocks[0]).toContain("(message returned to the editor)");
    const restored = actions.find((a) => a.type === "input_changed");
    expect(restored).toEqual({ type: "input_changed", value: "hello" });
  });

  it("gates at drain time, not enqueue: a message queued mid-run is judged when it starts", async () => {
    // Model fine while the first turn runs; gone by the time the queue drains
    // (e.g. the operator switched the managed model mid-turn).
    let downloaded = true;
    const first = deferred("s1");
    const runTurn = vi.fn(() => first.promise);
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: () => ({
        ...blockedFacts(),
        modelDownloaded: downloaded,
      }),
    });

    orchestrator.sendMessage("first");
    orchestrator.sendMessage("second");
    // Enqueue itself is never gated — the message parks normally.
    expect(gateBlocks(actions)).toHaveLength(0);
    expect(queueSnapshots(actions).at(-1)).toEqual(["second"]);

    downloaded = false;
    first.resolve();
    await first.promise;
    await Promise.resolve();
    await Promise.resolve();

    // Only the first message ever reached the runtime; the drained one
    // was blocked at ITS turn start and dropped with a preview.
    expect(runTurn).toHaveBeenCalledTimes(1);
    const blocks = gateBlocks(actions);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain("dropped: second");
  });

  it("with a fallback chain (>1 link) it notices and still runs the turn", async () => {
    const first = deferred("s1");
    const runTurn = vi.fn(() => first.promise);
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: () => ({ ...blockedFacts(), fallbackChainLength: 2 }),
    });

    orchestrator.sendMessage("hello");

    expect(runTurn).toHaveBeenCalledTimes(1);
    expect(gateBlocks(actions)).toHaveLength(0);
    const notice = noticeLines(actions).find((l) =>
      l.includes("fallback chain"),
    );
    expect(notice).toContain("qwen-3.5-4b");
    first.resolve();
    await first.promise;
  });

  it("cloud turns never see the gate", () => {
    const runTurn = vi.fn(() => Promise.resolve());
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: () => ({
        ...blockedFacts(),
        activeProviderIsLocal: false,
      }),
    });

    orchestrator.sendMessage("hello");

    expect(runTurn).toHaveBeenCalledTimes(1);
    expect(gateBlocks(actions)).toHaveLength(0);
  });
});

describe("ChatOrchestrator step budget", () => {
  function turnOptionsFor(maxSteps: number | undefined) {
    const runTurn = vi.fn((_text: string, _opts: { signal: AbortSignal }) =>
      Promise.resolve({ session: session(), reason: "reply", stepCount: 1 }),
    );
    const orchestrator = new ChatOrchestrator(
      stubRuntime(runTurn),
      makeTuiEventBus(),
      {
        ...(maxSteps === undefined ? {} : { maxSteps }),
        llamaUrl: "http://127.0.0.1:8080",
        readGateFacts: cloudGateFacts,
      },
    );
    orchestrator.sendMessage("hello");
    expect(runTurn).toHaveBeenCalledTimes(1);
    return runTurn.mock.calls[0]![1] as Record<string, unknown>;
  }

  it("passes no maxSteps without --max-steps, so the task ceiling applies", () => {
    // An explicit `maxSteps` is a hard ceiling in the runtime; passing
    // `agent.maxSteps` (the leg length) here capped every TUI turn at 25.
    const opts = turnOptionsFor(undefined);
    expect("maxSteps" in opts).toBe(false);
  });

  it("passes an explicit --max-steps through", () => {
    expect(turnOptionsFor(40).maxSteps).toBe(40);
  });
});

/**
 * A turn that never settles on its own and rejects the moment the
 * orchestrator aborts it — what `runtime.runTurn` really does, and the
 * only shape that exercises `runOneTurn`'s catch-then-drain tail.
 */
function abortableTurn(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")), {
      once: true,
    });
  });
}

/** Let the orchestrator's post-turn continuation (catch → finally → drain) run. */
function settle(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function noticeLines(actions: readonly TuiAction[]): readonly string[] {
  return actions
    .filter(
      (a): a is Extract<TuiAction, { type: "runtime_info" }> =>
        a.type === "runtime_info",
    )
    .map((a) => a.line);
}

/**
 * `/skills dump` answers "what is installed?" out of
 * `runtime.skillCatalog`, which is the catalog the prompt got — clipped at
 * `skills.catalogTokenBudget`. PR #471 taught the prompt to admit the
 * cut; the operator asking the same question still got the short list
 * with no sign of the rest (issue #466).
 */
describe("ChatOrchestrator /skills dump truncation", () => {
  function skillRuntime(
    catalog: Array<{ name: string; description: string; source: string }>,
    dropped: number,
  ): AgentRuntime {
    return {
      ...(stubRuntime(() => new Promise<never>(() => {})) as object),
      skillCatalog: catalog,
      skillCatalogDropped: dropped,
    } as unknown as AgentRuntime;
  }

  const CATALOG = [
    { name: "alpha", description: "a", source: "global" },
    { name: "beta", description: "b", source: "project" },
  ];

  function dump(dropped: number): { text: string; feed: string[] } {
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const orchestrator = new ChatOrchestrator(
      skillRuntime(CATALOG, dropped),
      bus,
      {
        maxSteps: 5,
        llamaUrl: "http://127.0.0.1:8080",
        readGateFacts: cloudGateFacts,
      },
    );
    orchestrator.dumpSkillCatalog();
    const message = actions.find((a) => a.type === "system_message");
    return {
      text: message && message.type === "system_message" ? message.text : "",
      feed: actions
        .filter(
          (a): a is Extract<TuiAction, { type: "runtime_info" }> =>
            a.type === "runtime_info",
        )
        .map((a) => a.line),
    };
  }

  it("ends the listing on the omitted count and the knob that raises it", () => {
    const { text, feed } = dump(4);
    expect(text.split("\n").at(-1)).toBe(
      "  … 4 more not shown (skills.catalogTokenBudget)",
    );
    expect(feed.at(-1)).toBe(
      "  … 4 more not shown (skills.catalogTokenBudget)",
    );
    // The header still counts the rows it actually printed.
    expect(text.split("\n")[0]).toBe("skill catalog (2 entries)");
  });

  it("is byte-identical to the pre-fix dump when nothing was dropped", () => {
    const { text, feed } = dump(0);
    expect(text).toBe(
      [
        "skill catalog (2 entries)",
        "  - alpha (global): a",
        "  - beta (project): b",
      ].join("\n"),
    );
    expect(feed).toEqual([
      "skill catalog (2):",
      "  - alpha (global): a",
      "  - beta (project): b",
    ]);
    expect(text).not.toContain("skills.catalogTokenBudget");
  });
});

function queueSnapshots(actions: readonly TuiAction[]): readonly string[][] {
  return actions
    .filter(
      (a): a is Extract<TuiAction, { type: "queue_changed" }> =>
        a.type === "queue_changed",
    )
    .map((a) => [...a.queued]);
}

describe("messages accepted during model switching", () => {
  function waitingChat() {
    let release!: () => void;
    const ready = new Promise<void>(r => { release = r; });
    const run = vi.fn(async () => ({session:session(),reason:"reply",stepCount:1}));
    const runtime = stubRuntime(run);
    const bus = makeTuiEventBus(), actions: TuiAction[] = [];
    bus.subscribe(a => actions.push(a));
    const chat = new ChatOrchestrator(runtime, bus, {maxSteps:5,llamaUrl:"http://localhost:8080",readGateFacts:cloudGateFacts});
    vi.spyOn(chat.localModels, "isSwitching", "get").mockReturnValue(true);
    vi.spyOn(chat.localModels, "waitForSwitch").mockImplementation(signal => new Promise((resolve,reject) => {
      ready.then(resolve); signal.addEventListener("abort",()=>reject(signal.reason),{once:true});
    }));
    return {chat, run, runtime, actions, release};
  }
  it("accepts once, shows the warning, then runs after the switch", async () => {
    const {chat,run,actions,release} = waitingChat();
    chat.sendMessage("hello");
    expect(run).not.toHaveBeenCalled();
    expect(actions).toContainEqual({type:"message_waiting_for_model",sessionId:"s1",text:"hello"});
    expect(actions.some(a=>a.type==="system_message" && a.text.includes("reply may take longer"))).toBe(true);
    release(); await vi.waitFor(()=>expect(run).toHaveBeenCalledTimes(1));
  });
  it("Escape cancels a waiting message without sending it later", async () => {
    const {chat,run,actions,release} = waitingChat();
    chat.sendMessage("cancel this"); chat.abortCurrentTurn(); release();
    await vi.waitFor(()=>expect(actions).toContainEqual({type:"turn_gate_blocked",text:"Message cancelled."}));
    expect(run).not.toHaveBeenCalled();
  });
  it("retains the backlog after startup failure and resumes only after readiness", async () => {
    const {chat,run,actions,release} = waitingChat();
    vi.spyOn(chat.localModels,"waitForSwitch").mockRejectedValue(new Error("model failed"));
    chat.sendMessage("first"); chat.sendMessage("second"); release();
    await vi.waitFor(()=>expect(actions.some(a=>a.type==="system_message" && a.text.includes("still queued"))).toBe(true));
    expect(run).not.toHaveBeenCalled();
    expect(queueSnapshots(actions).at(-1)).toEqual(["second"]);
    vi.spyOn(chat.localModels,"isSwitching","get").mockReturnValue(false);
    vi.spyOn(chat.localModels,"waitForSwitch").mockResolvedValue();
    await (chat as unknown as {resumeModelQueue:()=>Promise<void>}).resumeModelQueue();
    await vi.waitFor(()=>expect(run).toHaveBeenCalledTimes(1));
    expect(run).toHaveBeenCalledWith("second", expect.objectContaining({origin:"tui"}));
  });
  it("does not carry retained backlog into another session", async () => {
    const {chat,run,runtime,actions} = waitingChat();
    runtime.approvals.denyPendingForSession = vi.fn(()=>0);
    runtime.approvals.pendingRequestForSession = vi.fn(()=>null);
    vi.spyOn(runtime.sessionStore,"load").mockReturnValue(session("s2"));
    vi.spyOn(chat.localModels,"waitForSwitch").mockRejectedValue(new Error("model failed"));
    chat.sendMessage("first");chat.sendMessage("original backlog");
    await vi.waitFor(()=>expect(actions.some(a=>a.type==="system_message" && a.text.includes("still queued"))).toBe(true));
    chat.switchSession("s2");
    vi.spyOn(chat.localModels,"waitForSwitch").mockResolvedValue();
    await (chat as unknown as {resumeModelQueue:()=>Promise<void>}).resumeModelQueue();
    expect(run).not.toHaveBeenCalled();
    expect(queueSnapshots(actions).at(-1)).toEqual([]);
  });
  it("does not apply a stopped local model's readiness error to a cloud follow-up", async () => {
    const first = deferred("s1"), second = deferred("s1");
    const run = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const chat = new ChatOrchestrator(stubRuntime(run),makeTuiEventBus(),{maxSteps:5,llamaUrl:"http://localhost",readGateFacts:cloudGateFacts});
    const wait = vi.spyOn(chat.localModels,"waitForSwitch").mockRejectedValue(new Error("local model stopped"));
    chat.sendMessage("cloud first");chat.sendMessage("cloud second");first.resolve();
    await vi.waitFor(()=>expect(run).toHaveBeenCalledTimes(2));
    expect(wait).not.toHaveBeenCalled();second.resolve();
  });
  it("keeps the original session when another chat opens before readiness", async () => {
    const {chat,runtime,release} = waitingChat();
    runtime.approvals.denyPendingForSession = vi.fn(()=>0);
    const run = vi.spyOn(runtime,"runTurn");
    chat.sendMessage("for original");
    vi.spyOn(runtime,"createSession").mockReturnValue(session("s2"));
    chat.newSession(); release();
    await vi.waitFor(()=>expect(run).toHaveBeenCalledTimes(1));
    expect(run.mock.calls[0]?.[0].id).toBe("s1");
  });
});

describe("growing the local window before a turn (ATO-848)", () => {
  const localGateFacts = (): LocalTurnGateFacts => ({
    activeProviderIsLocal: true,
    managedMode: true,
    modelId: "qwen-3.8-27b",
    modelDownloaded: true,
    fallbackChainLength: 1,
  });

  function localChat(busy: readonly string[] = []) {
    const run = vi.fn(async () => ({ session: session(), reason: "reply", stepCount: 1 }));
    const runtime = stubRuntime(run);
    const filled = { ...session(), contextUsage: { tokens: 20_000 } } as unknown as ReturnType<typeof session>;
    (runtime as unknown as { createSession: () => unknown }).createSession = () => filled;
    (runtime as unknown as { turnController: unknown }).turnController = {
      isBusy: () => false,
      busySessionIds: () => busy,
    };
    const chat = new ChatOrchestrator(runtime, makeTuiEventBus(), {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:19091",
      readGateFacts: localGateFacts,
    });
    const order: string[] = [];
    const grow = vi.spyOn(chat.localModels, "growContextForPrompt").mockImplementation(async () => {
      order.push("grow");
      return false;
    });
    run.mockImplementation(async () => {
      order.push("run");
      return { session: session(), reason: "reply", stepCount: 1 };
    });
    return { chat, run, grow, order };
  }

  it("offers the session's last prompt to the growth check before the turn is sent", async () => {
    const { chat, run, grow, order } = localChat();
    chat.sendMessage("next");
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(grow).toHaveBeenCalledWith(20_000);
    expect(order).toEqual(["grow", "run"]);
  });

  it("does not restart the server while another session's turn is running", async () => {
    const { chat, run, grow } = localChat(["other-session"]);
    chat.sendMessage("next");
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(grow).not.toHaveBeenCalled();
  });

  it("leaves a cloud route alone", async () => {
    const run = vi.fn(async () => ({ session: session(), reason: "reply", stepCount: 1 }));
    const chat = new ChatOrchestrator(stubRuntime(run), makeTuiEventBus(), {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:19091",
      readGateFacts: cloudGateFacts,
    });
    const grow = vi.spyOn(chat.localModels, "growContextForPrompt");
    chat.sendMessage("next");
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(grow).not.toHaveBeenCalled();
  });
});
