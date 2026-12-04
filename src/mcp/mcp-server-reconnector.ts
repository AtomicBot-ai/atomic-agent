/**
 * The manager's side of an automatic reconnect (ATO-4082): what one
 * attempt does to a server and how its status reads meanwhile. The
 * timing lives in `mcp-reconnect.ts`; the tool registry stays with the
 * manager, reached through `McpReconnectHost`.
 *
 * Status: `up` -> `reconnecting` (each attempt re-emitted with its
 * countdown in `lastError`) -> `up` again, or `down` once every attempt
 * failed, or `needs_auth` when the server now wants a sign-in. The
 * server's tools stay registered while it reconnects; a call made
 * meanwhile is refused with `describeUnavailable`.
 */

import type { StructuredLogger } from "../tracing/structured-logger.js";

import { McpAuthRequiredError, McpConnectError, scrubErrorMessage } from "./mcp-errors.js";
import {
  formatMcpReconnectFailed,
  formatMcpReconnecting,
  formatMcpUnavailableWhileReconnecting,
  McpReconnectController,
  type McpReconnectOutcome,
} from "./mcp-reconnect.js";
import type { McpServerConfig, McpServerState } from "./mcp-types.js";

/** The parts of a managed server a reconnect reads and writes. */
export interface McpReconnectTarget {
  readonly config: McpServerConfig;
  readonly client: { connect(): Promise<void>; close(): Promise<void> };
  state: McpServerState;
  lastError?: string;
  /** Why the connection was lost, while reconnecting. */
  lostReason?: string;
}

export interface McpReconnectHost {
  find(name: string): McpReconnectTarget | undefined;
  /** Set the state; emits a status only when it changed. */
  transition(target: McpReconnectTarget, next: McpServerState): void;
  /** Emit the current status (a new attempt keeps the same state). */
  emitStatus(target: McpReconnectTarget): void;
  /** Re-register the server's tools from its fresh catalog. */
  resyncTools(target: McpReconnectTarget): void;
  /** Unregister the server's tools and clear its catalog. */
  dropTools(target: McpReconnectTarget): void;
  serverPolicy?: (config: McpServerConfig) => { allowed: boolean; message?: string };
  logger?: StructuredLogger;
}

export class McpServerReconnector {
  private readonly controller: McpReconnectController;

  constructor(
    private readonly host: McpReconnectHost,
    delayMs?: (attempt: number) => number,
  ) {
    this.controller = new McpReconnectController(
      {
        attempt: (name) => this.attempt(name),
        scheduled: (name, attempt, ms) => this.scheduled(name, attempt, ms),
        gaveUp: (name, attempts) => this.gaveUp(name, attempts),
      },
      delayMs ? { delayMs } : {},
    );
  }

  /** The transport of a serving server closed on its own: start reconnecting. */
  lost(name: string, reason: string): void {
    const s = this.host.find(name);
    if (!s || s.state !== "up") return;
    s.lostReason = reason;
    this.host.logger?.warn("mcp.server_connection_lost", { server: name, reason });
    this.controller.begin(name);
  }

  /** What a call made while `name` reconnects is told; `undefined` when it is not. */
  describeUnavailable(name: string): string | undefined {
    const status = this.controller.status(name);
    if (!status) return undefined;
    return formatMcpUnavailableWhileReconnecting(status.attempt, status.msUntilNext);
  }

  /** Stopped, restarted or removed: no more attempts. */
  cancel(name: string): void {
    this.controller.cancel(name);
    const s = this.host.find(name);
    if (s) s.lostReason = undefined;
  }

  cancelAll(): void {
    this.controller.cancelAll();
  }

  private scheduled(name: string, attempt: number, delayMs: number): void {
    const s = this.host.find(name);
    if (!s) return;
    s.lastError = formatMcpReconnecting(s.lostReason ?? "connection closed", attempt, delayMs);
    s.state = "reconnecting";
    this.host.emitStatus(s);
  }

  private async attempt(name: string): Promise<McpReconnectOutcome> {
    const s = this.host.find(name);
    if (!s || !s.config.enabled || s.state !== "reconnecting") return "stop";
    // Same admin allowlist every other connect asks (ATO-587).
    const policy = this.host.serverPolicy?.(s.config);
    if (policy?.allowed === false) {
      s.lastError = policy.message ?? "blocked by your organization's policy";
      this.host.dropTools(s);
      this.host.transition(s, "down");
      return "stop";
    }
    try {
      await s.client.connect();
    } catch (err) {
      if (err instanceof McpAuthRequiredError) {
        s.lastError = err.message;
        this.host.dropTools(s);
        this.host.transition(s, "needs_auth");
        return "stop";
      }
      s.lostReason = err instanceof McpConnectError ? err.message : scrubErrorMessage(err);
      return "retry";
    }
    // Stopped or restarted while this attempt was connecting: that path
    // owns the server now. A stop already closed the client, so the
    // connection this attempt just opened is closed too.
    if (s.state !== "reconnecting") {
      if (s.state === "down" || s.state === "disabled") void s.client.close().catch(() => {});
      return "stop";
    }
    s.lostReason = undefined;
    s.lastError = undefined;
    this.host.resyncTools(s);
    this.host.transition(s, "up");
    this.host.logger?.info("mcp.server_reconnected", { server: name });
    return "up";
  }

  private gaveUp(name: string, attempts: number): void {
    const s = this.host.find(name);
    if (!s) return;
    s.lastError = formatMcpReconnectFailed(s.lostReason ?? "connection closed", attempts);
    s.lostReason = undefined;
    this.host.dropTools(s);
    this.host.transition(s, "down");
    this.host.logger?.warn("mcp.server_reconnect_gave_up", { server: name, attempts });
  }
}
