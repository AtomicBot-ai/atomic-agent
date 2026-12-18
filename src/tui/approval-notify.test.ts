import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPROVAL_NOTIFICATION_TITLE,
  armApprovalNotification,
  formatApprovalNotification,
  scheduleApprovalNotification,
} from "./approval-notify.js";

const BEL = String.fromCharCode(7);
const ESC = String.fromCharCode(27);

function fakeDeps() {
  const writes: string[] = [];
  const raised: Array<{ title: string; body: string }> = [];
  return {
    writes,
    raised,
    deps: { write: (chunk: string) => writes.push(chunk), raise: (note: { title: string; body: string }) => raised.push(note) },
  };
}

describe("formatApprovalNotification (ATO-4568)", () => {
  it("names the kind of action, the tool and the folder", () => {
    const note = formatApprovalNotification({ tool: "os.shell.run", category: "shell", workingDirName: "app" });
    expect(note.title).toBe(APPROVAL_NOTIFICATION_TITLE);
    expect(note.body).toContain("os.shell.run");
    expect(note.body).toContain("app");
  });

  it("strips control bytes a tool name must not smuggle into an OSC", () => {
    const note = formatApprovalNotification({ tool: `mcp.x${ESC}]9;evil${BEL}`, category: undefined });
    expect(note.body).not.toContain(ESC);
    expect(note.body).not.toContain(BEL);
  });
});

describe("scheduling the approval note (ATO-4568)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("rings the terminal and raises the OS note once the grace runs out", () => {
    const { writes, raised, deps } = fakeDeps();
    scheduleApprovalNotification({ title: "t", body: "b" }, 30_000, deps);
    vi.advanceTimersByTime(29_999);
    expect(writes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(writes[0]).toBe(`${ESC}]9;t — b${BEL}`);
    expect(raised).toEqual([{ title: "t", body: "b" }]);
  });

  it("stays quiet when the prompt is answered first", () => {
    const { writes, raised, deps } = fakeDeps();
    const cancel = scheduleApprovalNotification({ title: "t", body: "b" }, 30_000, deps);
    cancel();
    vi.advanceTimersByTime(60_000);
    expect(writes).toEqual([]);
    expect(raised).toEqual([]);
  });

  it("is off with tui.notify.enabled off, without a TTY, and with no prompt", () => {
    const { writes, deps } = fakeDeps();
    const base = { approval: { tool: "os.fs.write", category: "fs_write_home" as const }, notify: { enabled: true, minDurationMs: 0 }, isTTY: true, workingDir: "/w/app" };
    expect(armApprovalNotification({ ...base, notify: { enabled: false, minDurationMs: 0 } }, deps)).toBeUndefined();
    expect(armApprovalNotification({ ...base, isTTY: false }, deps)).toBeUndefined();
    expect(armApprovalNotification({ ...base, approval: null }, deps)).toBeUndefined();
    vi.advanceTimersByTime(1_000);
    expect(writes).toEqual([]);
    const cancel = armApprovalNotification(base, deps);
    expect(cancel).toBeTypeOf("function");
    vi.advanceTimersByTime(0);
    expect(writes.join("")).toContain("os.fs.write");
    expect(writes.join("")).toContain("app");
  });
});
