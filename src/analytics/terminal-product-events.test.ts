import { describe, expect, it, vi } from "vitest";

import type { AnalyticsClient } from "./analytics-client.js";
import {
  captureTerminalProductEvent,
  terminalProductEventProperties,
  type TerminalProductEvent,
} from "./terminal-product-events.js";

function fakeClient() {
  return { capture: vi.fn() } as unknown as AnalyticsClient & {
    capture: ReturnType<typeof vi.fn>;
  };
}

describe("captureTerminalProductEvent (ATO-4571)", () => {
  it("sends the desktop's event and property names", () => {
    const client = fakeClient();
    const events: TerminalProductEvent[] = [
      { name: "approval_answered", choice: "allow_in_chat", category: "shell", level: 2 },
      { name: "workspace_chosen", via: "flag" },
      { name: "task_created", kind: "cron" },
      { name: "task_action", action: "cancel" },
      { name: "telegram_setup", step: "token_saved", result: "ok" },
      { name: "discord_setup", step: "enable", result: "error" },
      { name: "mcp_server_added", result: "ok" },
      { name: "mcp_server_action", action: "restart" },
      { name: "skill_installed", result: "ok", riskAcknowledged: true },
      { name: "skill_action", action: "disable" },
    ];
    for (const event of events) captureTerminalProductEvent(client, event);
    expect(client.capture.mock.calls).toEqual([
      ["approval_answered", { choice: "allow_in_chat", category: "shell", level: 2 }],
      ["workspace_chosen", { via: "flag" }],
      ["task_created", { kind: "cron" }],
      ["task_action", { action: "cancel" }],
      ["telegram_setup", { step: "token_saved", result: "ok" }],
      ["discord_setup", { step: "enable", result: "error" }],
      ["mcp_server_added", { result: "ok" }],
      ["mcp_server_action", { action: "restart" }],
      ["skill_installed", { result: "ok", risk_acknowledged: true }],
      ["skill_action", { action: "disable" }],
    ]);
  });

  it("accepts abort, the desktop's choice for stopping instead of answering", () => {
    expect(
      terminalProductEventProperties({ name: "approval_answered", choice: "abort", category: "shell" }),
    ).toEqual({ choice: "abort", category: "shell" });
  });

  it("is a no-op with analytics off", () => {
    expect(() =>
      captureTerminalProductEvent(null, { name: "task_action", action: "run" }),
    ).not.toThrow();
  });

  it("sends an unknown approval category as other and drops a bad level", () => {
    expect(
      terminalProductEventProperties({
        name: "approval_answered",
        choice: "deny",
        category: "/Users/me/secret.txt",
        level: 42,
      }),
    ).toEqual({ choice: "deny", category: "other" });
  });

  it("drops an event whose value is outside its list instead of sending text", () => {
    const client = fakeClient();
    captureTerminalProductEvent(client, {
      name: "task_created",
      kind: "every monday at 9" as never,
    });
    captureTerminalProductEvent(client, {
      name: "telegram_setup",
      step: "123456:AAbbcc" as never,
      result: "ok",
    });
    captureTerminalProductEvent(client, { name: "rm -rf" } as never);
    expect(client.capture).not.toHaveBeenCalled();
  });
});
