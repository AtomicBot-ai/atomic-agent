/** Claude Code's `notification_type` for "the agent finished and the prompt is waiting". */
export const IDLE_PROMPT_TYPE = "idle_prompt";

/** How long the prompt waits for input before the idle notification: Claude Code's 60 s. */
export const IDLE_PROMPT_DELAY_MS = 60_000;

/** Timer seam: `setTimeout` / `clearTimeout` in production. */
export interface IdleClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realClock: IdleClock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The Notification stdin fields of an idle prompt, after `sessionHookBase`. */
export function idlePromptInput(base: Record<string, unknown>): Record<string, unknown> {
  return {
    ...base,
    message: "Atomic Agent is waiting for your input",
    title: "Waiting for input",
    notification_type: IDLE_PROMPT_TYPE,
  };
}

/**
 * The `idle_prompt` Notification (ATO-2462), after Claude Code: a turn
 * ended with a reply and no new message came for 60 s. One timer per
 * session, unref'd so it never keeps the process alive. It fires once per
 * idle period: after it fires, `arm` does nothing until `cancel` (the
 * next user message, the session's end) starts a new period.
 */
export class IdlePromptNotifier {
  /** A pending timer, or `"fired"` for a period that already notified. */
  private readonly timers = new Map<string, { handle: unknown } | "fired">();

  constructor(
    private readonly fire: (sessionId: string, cwd: string) => void,
    private readonly clock: IdleClock = realClock,
    private readonly delayMs: number = IDLE_PROMPT_DELAY_MS,
  ) {}

  /** Start waiting for `sessionId`; a session already waiting or already notified is left alone. */
  arm(sessionId: string, cwd: string): void {
    if (this.timers.has(sessionId)) return;
    const handle = this.clock.setTimeout(() => {
      if (this.timers.get(sessionId) === undefined) return;
      this.timers.set(sessionId, "fired");
      this.fire(sessionId, cwd);
    }, this.delayMs);
    (handle as { unref?: () => void } | null)?.unref?.();
    this.timers.set(sessionId, { handle });
  }

  /** A new user message or the session's end: stop waiting and allow the next period. */
  cancel(sessionId: string): void {
    const entry = this.timers.get(sessionId);
    if (entry !== undefined && entry !== "fired") this.clock.clearTimeout(entry.handle);
    this.timers.delete(sessionId);
  }

  /** Shutdown: every timer stops. */
  cancelAll(): void {
    for (const id of [...this.timers.keys()]) this.cancel(id);
  }

  /** Sessions with a timer still pending. */
  pending(): number {
    let n = 0;
    for (const entry of this.timers.values()) if (entry !== "fired") n++;
    return n;
  }
}
