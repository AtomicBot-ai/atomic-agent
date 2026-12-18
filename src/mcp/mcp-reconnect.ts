/**
 * Automatic reconnect for an MCP server whose transport dropped
 * (ATO-4082 / ATO-4056).
 *
 * A stdio server that crashed or a remote one whose connection went
 * away used to stay dead with its tools still pointing at a closed
 * client until someone pressed restart. The manager now hands the
 * server to this controller, which retries the connect on a bounded,
 * full-jitter backoff and gives up after `MCP_RECONNECT_MAX_ATTEMPTS`.
 * Precedent: OpenCode keeps a dropped server's tools and reconnects it
 * (`packages/core/src/mcp/resilience.ts`); the backoff shape is the one
 * the messaging channels use (`src/channels/reconnect-backoff.ts`,
 * copied here because a domain folder may not import from `channels/`).
 *
 * A server that comes back is not forgiven at once: its attempt count
 * is kept until it has stayed up for `MCP_RECONNECT_STABLE_UP_MS`, the
 * rule the Telegram poller follows (`RECONNECT_STABLE_UP_MS`). A server
 * that finishes its handshake and crashes a few seconds later therefore
 * reaches `down` after the cap instead of looping forever.
 *
 * `cancel` aborts an attempt that is connecting right now and resolves
 * once it has settled, so a restart or an enable that follows never
 * races the attempt for the same client.
 *
 * Timers are one-shot and `unref`'d, one per reconnecting server, and
 * every one is cancelled by `cancel` / `cancelAll` (stop, restart,
 * remove, shutdown). Nothing ticks while every server is healthy past
 * its stable window.
 */

/** Attempts before the server is left `down` for a manual restart. */
export const MCP_RECONNECT_MAX_ATTEMPTS = 6;
/** Backoff ceiling for one wait. */
export const MCP_RECONNECT_MAX_DELAY_MS = 30_000;
/** How long a reconnected server must stay up before its attempt count starts over. */
export const MCP_RECONNECT_STABLE_UP_MS = 60_000;

/** Full-jitter exponential backoff: attempt 1 waits up to ~2.5 s, then doubles to the cap. */
export function mcpReconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(MCP_RECONNECT_MAX_DELAY_MS, 1000 * 2 ** Math.min(Math.max(attempt, 1), 6));
  return Math.floor(random() * ceiling) + 500;
}

/** `lastError` while the server waits for its next attempt. */
export function formatMcpReconnecting(reason: string, attempt: number, delayMs: number): string {
  return `connection lost (${reason}); reconnecting in ${Math.max(1, Math.ceil(delayMs / 1000))}s (attempt ${attempt} of ${MCP_RECONNECT_MAX_ATTEMPTS})`;
}

/** `lastError` once the controller gave up. */
export function formatMcpReconnectFailed(reason: string, attempts: number): string {
  return `connection lost (${reason}); gave up after ${attempts} reconnect attempts. Restart the server from the MCP tab.`;
}

/** What a tool call made while the server is reconnecting is told. */
export function formatMcpUnavailableWhileReconnecting(attempt: number, msUntilNext: number): string {
  const wait = Math.max(1, Math.ceil(msUntilNext / 1000));
  return `the server lost its connection and is reconnecting (attempt ${attempt} of ${MCP_RECONNECT_MAX_ATTEMPTS}, next try in ${wait}s); try the call again in a moment`;
}

/** Outcome of one reconnect attempt, reported by the manager. */
export type McpReconnectOutcome = "up" | "retry" | "stop";

export interface McpReconnectHooks {
  /**
   * Try to connect once. Throwing counts as `"retry"`. `signal` aborts
   * when the server is stopped, restarted or removed mid-attempt.
   */
  attempt(server: string, signal: AbortSignal): Promise<McpReconnectOutcome>;
  /** An attempt was scheduled `delayMs` from now. */
  scheduled(server: string, attempt: number, delayMs: number): void;
  /** Every attempt failed; the server stays down. */
  gaveUp(server: string, attempts: number): void;
}

export interface McpReconnectOptions {
  maxAttempts?: number;
  delayMs?: (attempt: number) => number;
  /** How long a reconnected server must stay up before its count resets. */
  stableUpMs?: number;
  now?: () => number;
}

interface Pending {
  attempt: number;
  nextAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Up again, inside the stable window: the count is kept, nothing is pending. */
  stable: boolean;
  /** The attempt connecting right now, if any. */
  inFlight: Promise<void> | null;
  abort: AbortController | null;
}

export class McpReconnectController {
  private readonly pending = new Map<string, Pending>();
  private readonly maxAttempts: number;
  private readonly delayMs: (attempt: number) => number;
  private readonly stableUpMs: number;
  private readonly now: () => number;

  constructor(
    private readonly hooks: McpReconnectHooks,
    options: McpReconnectOptions = {},
  ) {
    this.maxAttempts = options.maxAttempts ?? MCP_RECONNECT_MAX_ATTEMPTS;
    this.delayMs = options.delayMs ?? ((attempt) => mcpReconnectDelayMs(attempt));
    this.stableUpMs = options.stableUpMs ?? MCP_RECONNECT_STABLE_UP_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Start reconnecting `server`. A server already reconnecting is left
   * as is; one that came back less than the stable window ago carries
   * on from its previous count, and gives up when that count is spent.
   */
  begin(server: string): void {
    const existing = this.pending.get(server);
    if (existing && !existing.stable) return;
    if (existing) {
      if (existing.timer) clearTimeout(existing.timer);
      existing.timer = null;
      existing.stable = false;
      if (existing.attempt >= this.maxAttempts) {
        this.pending.delete(server);
        this.hooks.gaveUp(server, existing.attempt);
        return;
      }
      this.schedule(server, existing);
      return;
    }
    const entry: Pending = {
      attempt: 0,
      nextAt: 0,
      timer: null,
      stable: false,
      inFlight: null,
      abort: null,
    };
    this.pending.set(server, entry);
    this.schedule(server, entry);
  }

  /**
   * Stop reconnecting `server` (stopped, restarted, removed). An attempt
   * that is connecting right now is aborted; the returned promise
   * resolves once it has settled, so the caller owns the client after.
   */
  cancel(server: string): Promise<void> {
    const entry = this.pending.get(server);
    if (!entry) return Promise.resolve();
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    this.pending.delete(server);
    entry.abort?.abort();
    return entry.inFlight ?? Promise.resolve();
  }

  cancelAll(): void {
    for (const name of [...this.pending.keys()]) void this.cancel(name);
  }

  /** Current attempt and when it runs, or `undefined` when not reconnecting. */
  status(server: string): { attempt: number; msUntilNext: number } | undefined {
    const entry = this.pending.get(server);
    if (!entry || entry.stable) return undefined;
    return { attempt: entry.attempt, msUntilNext: Math.max(0, entry.nextAt - this.now()) };
  }

  private schedule(server: string, entry: Pending): void {
    entry.attempt += 1;
    const delay = this.delayMs(entry.attempt);
    entry.nextAt = this.now() + delay;
    const timer = setTimeout(() => void this.fire(server, entry), delay);
    timer.unref?.();
    entry.timer = timer;
    this.hooks.scheduled(server, entry.attempt, delay);
  }

  private async fire(server: string, entry: Pending): Promise<void> {
    if (this.pending.get(server) !== entry) return;
    entry.timer = null;
    const abort = new AbortController();
    entry.abort = abort;
    let settle: () => void = () => {};
    entry.inFlight = new Promise<void>((resolve) => {
      settle = resolve;
    });
    let outcome: McpReconnectOutcome;
    try {
      outcome = await this.hooks.attempt(server, abort.signal);
    } catch {
      outcome = "retry";
    } finally {
      entry.abort = null;
      entry.inFlight = null;
      settle();
    }
    // Cancelled (stop / restart / remove) while the attempt was running.
    if (this.pending.get(server) !== entry || abort.signal.aborted) return;
    if (outcome === "stop") {
      this.pending.delete(server);
      return;
    }
    if (outcome === "up") {
      this.holdStable(server, entry);
      return;
    }
    if (entry.attempt >= this.maxAttempts) {
      this.pending.delete(server);
      this.hooks.gaveUp(server, entry.attempt);
      return;
    }
    this.schedule(server, entry);
  }

  /** Keep the count until the server has stayed up for the stable window. */
  private holdStable(server: string, entry: Pending): void {
    entry.stable = true;
    const timer = setTimeout(() => {
      if (this.pending.get(server) === entry && entry.stable) this.pending.delete(server);
    }, this.stableUpMs);
    timer.unref?.();
    entry.timer = timer;
  }
}
