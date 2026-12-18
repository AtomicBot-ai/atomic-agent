import { resolve } from "node:path";

import type { PostHog } from "posthog-node";

import { createAnalyticsClient, type AnalyticsClient } from "./analytics-client.js";
import { AnalyticsStateStore } from "./analytics-state-store.js";
import { isAnalyticsKilledByEnv } from "./read-analytics-kill-switch.js";
import { resolveAnalyticsDimensions } from "./resolve-analytics-dimensions.js";

const FLUSH_TIMEOUT_MS = 2000;

/** What every one-shot reporter needs to build its client. */
export interface OneShotEventOptions {
  stateDir: string;
  version: string;
  /** The operator's `analytics.enabled`. */
  enabled: boolean;
  posthog?: Pick<PostHog, "capture" | "shutdown">;
  env?: NodeJS.ProcessEnv;
}

/**
 * Send one event from a process that has no live runtime (a one-shot CLI
 * command): build a client, let `capture` add the event, wait a bounded
 * time for the flush. Never throws. A no-op when `enabled` is false,
 * under `ATOMIC_AGENT_ANALYTICS=off` / `DO_NOT_TRACK`, and under the test
 * runner unless a fake `posthog` is injected.
 */
export async function sendOneShotEvent(
  options: OneShotEventOptions,
  capture: (client: AnalyticsClient) => void,
): Promise<void> {
  try {
    if (!options.enabled || isAnalyticsKilledByEnv(options.env)) return;
    const underTest =
      process.env.VITEST !== undefined || process.env.NODE_ENV === "test";
    if (underTest && !options.posthog) return;
    const dimensions = resolveAnalyticsDimensions({
      stateDir: options.stateDir,
      ...(options.env ? { env: options.env } : {}),
    });
    const store = new AnalyticsStateStore(
      resolve(options.stateDir, "analytics.json"),
    );
    const client = createAnalyticsClient({
      enabled: true,
      installId: store.getSharedInstallId(true, dimensions.surface),
      platform: process.platform,
      version: options.version,
      dimensions,
      ...(options.posthog ? { posthog: options.posthog } : {}),
    });
    if (!client) return;
    capture(client);
    // Bounded: an offline machine must not stall the command it reports on.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      client.shutdown(),
      new Promise<void>((done) => {
        timer = setTimeout(done, FLUSH_TIMEOUT_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
  } catch {
    // Analytics is best-effort; the command's own outcome stands.
  }
}
