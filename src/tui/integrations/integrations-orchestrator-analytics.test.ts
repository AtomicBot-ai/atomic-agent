import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "../../config/index.js";
import type { AgentRuntime } from "../../runtime/bootstrap.js";
import { IntegrationsOrchestrator } from "./integrations-orchestrator.js";

const TOKEN = "1234567:abcdefghijklmnopqrstuvwxyz0123456789";

/** ATO-4571: `telegram_setup` from the hub, with the desktop's step and result words. */
describe("IntegrationsOrchestrator analytics", () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "integrations-analytics-"));
    vi.stubEnv("ATOMIC_AGENT_STATE_DIR", stateDir);
    delete process.env.TELEGRAM_BOT_TOKEN;
    resetConfigCache();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.TELEGRAM_BOT_TOKEN;
    resetConfigCache();
    rmSync(stateDir, { recursive: true, force: true });
  });

  function makeHub(adoptToken: () => Promise<void>) {
    const reportProductEvent = vi.fn();
    const runtime = {
      telegramChannel: null,
      discordChannel: null,
      mcpManager: { listStatuses: () => [] },
      reportProductEvent,
    } as unknown as AgentRuntime;
    const telegram = { adoptToken, setEnabled: vi.fn(async () => {}), restart: vi.fn(async () => {}) };
    const hub = new IntegrationsOrchestrator(runtime, { emit: () => {}, subscribe: () => () => {} } as never, telegram as never);
    return { hub, reportProductEvent };
  }

  it("a saved token is token_saved ok, and the token never leaves", async () => {
    const { hub, reportProductEvent } = makeHub(async () => {});
    await hub.saveField("telegram", "botToken", TOKEN);
    expect(reportProductEvent.mock.calls).toEqual([[{ name: "telegram_setup", step: "token_saved", result: "ok" }]]);
    expect(JSON.stringify(reportProductEvent.mock.calls)).not.toContain("abcdef");
  });

  it("a token the channel could not take is token_saved error", async () => {
    const { hub, reportProductEvent } = makeHub(async () => { throw new Error("401"); });
    await hub.saveField("telegram", "botToken", TOKEN);
    expect(reportProductEvent).toHaveBeenCalledWith({ name: "telegram_setup", step: "token_saved", result: "error" });
  });

  it("switching the channel off is not a setup step", async () => {
    const { hub, reportProductEvent } = makeHub(async () => {});
    await hub.saveField("telegram", "enabled", "off");
    expect(reportProductEvent).not.toHaveBeenCalled();
  });
});
