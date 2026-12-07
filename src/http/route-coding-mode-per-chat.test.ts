import { afterEach, describe, expect, it } from "vitest";

import { resolveCodingMode, type CodingMode } from "../approval/coding-mode.js";
import { startTestHarness, type Harness } from "./test-harness.js";

/**
 * ATO-4205: the desktop's mode chip sends the chat's id, and the stance
 * it picks belongs to that chat. Before, every POST moved the one live
 * level and plan flag of the process, so Bypass in one chat ran all of
 * them in Bypass.
 */
interface ModeJson {
  mode: CodingMode;
  approvalLevel: number;
  planMode: boolean;
  baseLevel: number;
}

async function getMode(baseUrl: string, sessionId?: string): Promise<{ status: number; json: ModeJson }> {
  const q = sessionId === undefined ? "" : `?sessionId=${encodeURIComponent(sessionId)}`;
  const res = await fetch(`${baseUrl}/api/coding-mode${q}`);
  return { status: res.status, json: (await res.json()) as ModeJson };
}

async function setMode(
  baseUrl: string,
  mode: CodingMode,
  sessionId?: unknown,
): Promise<{ status: number; json: ModeJson }> {
  const res = await fetch(`${baseUrl}/api/coding-mode`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(sessionId === undefined ? { mode } : { mode, sessionId }),
  });
  return { status: res.status, json: (await res.json()) as ModeJson };
}

describe("/api/coding-mode per chat", () => {
  let harness: Harness | null = null;

  afterEach(async () => {
    if (harness) await harness.cleanup();
    harness = null;
  });

  it("Bypass in chat A leaves chat B and the standing level asking", async () => {
    harness = await startTestHarness({ approvalLevel: 1 });
    const base = harness.runtime.config.agent.approvalLevel;
    const bypass = resolveCodingMode("bypass", base);

    const posted = await setMode(harness.baseUrl, "bypass", "chat-a");
    expect(posted.status).toBe(200);
    expect(posted.json).toMatchObject({ mode: "bypass", approvalLevel: bypass.approvalLevel });

    expect(harness.runtime.getApprovalLevel("chat-a")).toBe(bypass.approvalLevel);
    expect(harness.runtime.getApprovalLevel("chat-b")).toBe(base);
    expect(harness.runtime.getApprovalLevel()).toBe(base);

    // The gate itself judges chat B at the standing level.
    expect(harness.runtime.approvals.wouldPrompt("chat-b", "shell")).toBe(true);
    expect(harness.runtime.approvals.wouldPrompt("chat-a", "shell")).toBe(false);
  });

  it("switching chats reads each chat's own mode, and a new chat starts at the default", async () => {
    harness = await startTestHarness({ approvalLevel: 1 });
    await setMode(harness.baseUrl, "bypass", "chat-a");
    await setMode(harness.baseUrl, "plan", "chat-b");

    expect((await getMode(harness.baseUrl, "chat-a")).json.mode).toBe("bypass");
    const b = (await getMode(harness.baseUrl, "chat-b")).json;
    expect(b).toMatchObject({ mode: "plan", planMode: true });
    expect((await getMode(harness.baseUrl, "chat-a")).json.planMode).toBe(false);

    // A chat that picked nothing, and the standing stance, are untouched.
    expect((await getMode(harness.baseUrl, "fresh-chat")).json).toMatchObject({ mode: "default", planMode: false });
    expect((await getMode(harness.baseUrl)).json).toMatchObject({ mode: "default", planMode: false });
    expect(harness.runtime.getPlanMode()).toBe(false);
    expect(harness.runtime.getPlanMode("chat-b")).toBe(true);
  });

  it("without a sessionId the call still moves the standing stance", async () => {
    harness = await startTestHarness({ approvalLevel: 1 });
    await setMode(harness.baseUrl, "auto");
    const auto = resolveCodingMode("auto", harness.runtime.config.agent.approvalLevel);
    expect(harness.runtime.getApprovalLevel()).toBe(auto.approvalLevel);
    // A chat that chose nothing follows it.
    expect((await getMode(harness.baseUrl, "fresh-chat")).json.mode).toBe("auto");
  });

  it("refuses a sessionId that cannot be one", async () => {
    harness = await startTestHarness({ approvalLevel: 1 });
    expect((await setMode(harness.baseUrl, "bypass", 42)).status).toBe(400);
    expect((await setMode(harness.baseUrl, "bypass", "")).status).toBe(400);
    expect(harness.runtime.getApprovalLevel()).toBe(harness.runtime.config.agent.approvalLevel);
  });
});
