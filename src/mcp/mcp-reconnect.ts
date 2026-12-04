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
 * Timers are one-shot and `unref`'d, one per reconnecting server, and
 * every one is cancelled by `cancel` / `cancelAll` (stop, restart,
 * remove, shutdown). Nothing ticks while every server is healthy.
 */

/** Attempts before the server is left `down` for a manual restart. */
export const MCP_RECONNECT_MAX_ATTEMPTS = 6;
/** Backoff ceiling for one wait. */
export const MCP_RECONNECT_MAX_DELAY_MS = 30_000;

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
  /** Try to connect once. Throwing counts as `"retry"`. */
  attempt(server: string): Promise<McpReconnectOutcome>;
  /** An attempt was scheduled `delayMs` from now. */
  scheduled(server: string, attempt: number, delayMs: number): void;
  /** Every attempt failed; the server stays down. */
  gaveUp(server: string, attempts: number): void;
}

export interface McpReconnectOptions {
  maxAttempts?: number;
  delayMs?: (attempt: number) => number;
  now?: () => number;
}

interface Pending {
  attempt: number;
  nextAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export class McpReconnectController {
  private readonly pending = new Map<string, Pending>();
  private readonly maxAttempts: number;
  private readonly delayMs: (attempt: number) => number;
  private readonly now: () => number;

  constructor(
    private readonly hooks: McpReconnectHooks,
    options: McpReconnectOptions = {},
  ) {
    this.maxAttempts = options.maxAttempts ?? MCP_RECONNECT_MAX_ATTEMPTS;
    this.delayMs = options.delayMs ?? ((attempt) => mcpReconnectDelayMs(attempt));
    this.now = options.now ?? (() => Date.now());
  }

  /** Start reconnecting `server`. A server already reconnecting is left as is. */
  begin(server: string): void {
    if (this.pending.has(server)) return;
    const entry: Pending = { attempt: 0, nextAt: 0, timer: null };
    this.pending.set(server, entry);
    this.schedule(server, entry);
  }

  /** Stop reconnecting `server` (stopped, restarted, removed). */
  cancel(server: string): void {
    const entry = this.pending.get(server);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.pending.delete(server);
  }

  cancelAll(): void {
    for (const name of [...this.pending.keys()]) this.cancel(name);
  }

  /** Current attempt and when it runs, or `undefined` when not reconnecting. */
  status(server: string): { attempt: number; msUntilNext: number } | undefined {
    const entry = this.pending.get(server);
    if (!entry) return undefined;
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
    let outcome: McpReconnectOutcome;
    try {
      outcome = await this.hooks.attempt(server);
    } catch {
      outcome = "retry";
    }
    // Cancelled (stop / restart / remove) while the attempt was running.
    if (this.pending.get(server) !== entry) return;
    if (outcome !== "retry") {
      this.pending.delete(server);
      return;
    }
    if (entry.attempt >= this.maxAttempts) {
      this.pending.delete(server);
      this.hooks.gaveUp(server, entry.attempt);
      return;
    }
    this.schedule(server, entry);
  }
}
