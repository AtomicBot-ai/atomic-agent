import { beforeEach as beforeAnalyticsTest, afterEach as afterAnalyticsTest } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { AnalyticsClient } from "./analytics-client.js";
import { captureUpdateInstalled, UPDATE_INSTALLED_EVENT } from "./capture-update-installed.js";
import { reportUpdateInstalled } from "./report-update-installed.js";

function fakeClient() {
  const capture = vi.fn();
  return { client: { capture } as unknown as AnalyticsClient, capture };
}

// These cases inject a fake transport. Exercise both settings independently
// of the operator's opt-out. The Vitest guard still blocks live clients.
beforeAnalyticsTest(() => {
  vi.stubEnv("ATOMIC_AGENT_ANALYTICS", undefined);
  vi.stubEnv("DO_NOT_TRACK", undefined);
});
afterAnalyticsTest(() => { vi.unstubAllEnvs(); });

describe("update_installed (terminal)", () => {
  it("sends the installed version without its v, and how the update ran", () => {
    const { client, capture } = fakeClient();
    captureUpdateInstalled(client, { version: "v0.11.2", via: "tui" });
    expect(capture).toHaveBeenCalledWith(UPDATE_INSTALLED_EVENT, { via: "tui", version: "0.11.2" });
    expect(UPDATE_INSTALLED_EVENT).toBe("update_installed");
  });

  it("drops a version that is not a plain version, and keeps the event", () => {
    const { client, capture } = fakeClient();
    captureUpdateInstalled(client, { version: "/home/me/x", via: "cli" });
    captureUpdateInstalled(client, { version: null, via: "cli" });
    expect(capture.mock.calls).toEqual([
      [UPDATE_INSTALLED_EVENT, { via: "cli" }],
      [UPDATE_INSTALLED_EVENT, { via: "cli" }],
    ]);
  });

  it("sends nothing with analytics off or an unknown via", () => {
    const { client, capture } = fakeClient();
    captureUpdateInstalled(null, { version: "1.0.0", via: "tui" });
    captureUpdateInstalled(client, { version: "1.0.0", via: "web" as never });
    expect(capture).not.toHaveBeenCalled();
  });

  it("reports from the one-shot CLI command, and not at all when analytics is off", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aa-upd-"));
    try {
      const posthog = { capture: vi.fn(), shutdown: vi.fn().mockResolvedValue(undefined) };
      const context = { version: "0.11.2", via: "cli" as const };
      await reportUpdateInstalled({ stateDir: dir, version: "0.11.1", enabled: false, context, posthog });
      expect(posthog.capture).not.toHaveBeenCalled();
      await reportUpdateInstalled({ stateDir: dir, version: "0.11.1", enabled: true, context, posthog });
      expect(posthog.capture).toHaveBeenCalledTimes(1);
      const arg = posthog.capture.mock.calls[0]?.[0];
      expect(arg.event).toBe("update_installed");
      expect(arg.properties).toMatchObject({ via: "cli", version: "0.11.2", app_version: "0.11.1" });
      expect(posthog.shutdown).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
