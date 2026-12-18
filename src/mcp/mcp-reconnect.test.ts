import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  formatMcpReconnectFailed,
  formatMcpReconnecting,
  formatMcpUnavailableWhileReconnecting,
  MCP_RECONNECT_MAX_ATTEMPTS,
  MCP_RECONNECT_MAX_DELAY_MS,
  MCP_RECONNECT_STABLE_UP_MS,
  McpReconnectController,
  mcpReconnectDelayMs,
  type McpReconnectOutcome,
} from "./mcp-reconnect.js";

function harness(outcomes: McpReconnectOutcome[], maxAttempts = 3) {
  const attempts: string[] = [];
  const scheduled: Array<{ attempt: number; delayMs: number }> = [];
  const gaveUp: number[] = [];
  const controller = new McpReconnectController(
    {
      attempt: async (name) => {
        attempts.push(name);
        return outcomes.shift() ?? "retry";
      },
      scheduled: (_name, attempt, delayMs) => scheduled.push({ attempt, delayMs }),
      gaveUp: (_name, n) => gaveUp.push(n),
    },
    { maxAttempts, delayMs: (attempt) => attempt * 1000 },
  );
  return { controller, attempts, scheduled, gaveUp };
}

describe("McpReconnectController (ATO-4082)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits the backoff, retries, and stops once the server is up", async () => {
    const h = harness(["retry", "up"]);
    h.controller.begin("docs");
    expect(h.scheduled).toEqual([{ attempt: 1, delayMs: 1000 }]);
    expect(h.attempts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.attempts).toEqual(["docs"]);
    expect(h.scheduled[1]).toEqual({ attempt: 2, delayMs: 2000 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.attempts).toHaveLength(2);
    expect(h.controller.status("docs")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.attempts).toHaveLength(2);
  });

  it("gives up after the last attempt fails", async () => {
    const h = harness([], 3);
    h.controller.begin("docs");
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 3000);
    expect(h.attempts).toHaveLength(3);
    expect(h.gaveUp).toEqual([3]);
    expect(h.controller.status("docs")).toBeUndefined();
  });

  it("treats a throwing attempt as a retry", async () => {
    const controller = new McpReconnectController(
      { attempt: async () => { throw new Error("boom"); }, scheduled: () => {}, gaveUp: () => {} },
      { maxAttempts: 2, delayMs: () => 10 },
    );
    controller.begin("docs");
    await vi.advanceTimersByTimeAsync(10);
    expect(controller.status("docs")?.attempt).toBe(2);
  });

  it("a cancel during the wait means no attempt runs", async () => {
    const h = harness([]);
    h.controller.begin("docs");
    h.controller.cancel("docs");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.attempts).toEqual([]);
  });

  it("a cancel during an attempt schedules nothing after it", async () => {
    let release: (o: McpReconnectOutcome) => void = () => {};
    const scheduled: number[] = [];
    const controller = new McpReconnectController(
      {
        attempt: () => new Promise((r) => { release = r; }),
        scheduled: (_n, attempt) => scheduled.push(attempt),
        gaveUp: () => {},
      },
      { delayMs: () => 10 },
    );
    controller.begin("docs");
    await vi.advanceTimersByTimeAsync(10);
    controller.cancel("docs");
    release("retry");
    await vi.advanceTimersByTimeAsync(1000);
    expect(scheduled).toEqual([1]);
  });

  it("begin on a server already reconnecting does not restart its count", async () => {
    const h = harness([]);
    h.controller.begin("docs");
    h.controller.begin("docs");
    expect(h.scheduled).toHaveLength(1);
  });

  it("keeps the count when the server crashes again inside the stable window, then gives up", async () => {
    const h = harness(["up", "up", "up"], 3);
    h.controller.begin("docs");
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.controller.status("docs")).toBeUndefined();
    h.controller.begin("docs");
    expect(h.scheduled.at(-1)).toEqual({ attempt: 2, delayMs: 2000 });
    await vi.advanceTimersByTimeAsync(2000);
    h.controller.begin("docs");
    expect(h.scheduled.at(-1)).toEqual({ attempt: 3, delayMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);
    h.controller.begin("docs");
    expect(h.attempts).toHaveLength(3);
    expect(h.gaveUp).toEqual([3]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.attempts).toHaveLength(3);
  });

  it("starts the count over once the server stayed up for the stable window", async () => {
    const h = harness(["up", "up"], 3);
    h.controller.begin("docs");
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(MCP_RECONNECT_STABLE_UP_MS);
    h.controller.begin("docs");
    expect(h.scheduled.at(-1)).toEqual({ attempt: 1, delayMs: 1000 });
  });

  it("cancel aborts a running attempt and resolves once it settled", async () => {
    let seen: AbortSignal | undefined;
    let settled = false;
    const controller = new McpReconnectController(
      {
        attempt: (_name, signal) =>
          new Promise<McpReconnectOutcome>((resolve) => {
            seen = signal;
            signal.addEventListener("abort", () => {
              setTimeout(() => {
                settled = true;
                resolve("stop");
              }, 50);
            });
          }),
        scheduled: () => {},
        gaveUp: () => {},
      },
      { delayMs: () => 10 },
    );
    controller.begin("docs");
    await vi.advanceTimersByTimeAsync(10);
    const done = controller.cancel("docs");
    expect(seen?.aborted).toBe(true);
    let resolved = false;
    void done.then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(10);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(settled).toBe(true);
    expect(resolved).toBe(true);
  });

  it("reports the attempt and the time to the next one", () => {
    const h = harness([]);
    h.controller.begin("docs");
    vi.advanceTimersByTime(400);
    expect(h.controller.status("docs")).toEqual({ attempt: 1, msUntilNext: 600 });
  });
});

describe("mcpReconnectDelayMs", () => {
  it("is full jitter with a 500 ms floor and a cap", () => {
    expect(mcpReconnectDelayMs(1, () => 0)).toBe(500);
    expect(mcpReconnectDelayMs(1, () => 0.999)).toBeLessThanOrEqual(2500);
    expect(mcpReconnectDelayMs(40, () => 0.999)).toBeLessThanOrEqual(MCP_RECONNECT_MAX_DELAY_MS + 500);
  });
});

describe("reconnect messages", () => {
  it("say what was lost, which attempt runs and when", () => {
    expect(formatMcpReconnecting("server exited", 2, 3200)).toBe(
      `connection lost (server exited); reconnecting in 4s (attempt 2 of ${MCP_RECONNECT_MAX_ATTEMPTS})`,
    );
    expect(formatMcpReconnectFailed("server exited", 6)).toContain("gave up after 6 reconnect attempts");
    expect(formatMcpUnavailableWhileReconnecting(1, 0)).toContain("next try in 1s");
  });
});
