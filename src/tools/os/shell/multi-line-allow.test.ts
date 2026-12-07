import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalGate } from "../../../approval/approval-gate.js";
import type { ToolContext } from "../../tool-registry.js";
import type { GuardVerdict } from "../shell-command-guard/guard-types.js";
import { withoutMultiLineAllow } from "./multi-line-allow.js";
import { buildOsShellTool } from "./shell.js";

const ALLOW: GuardVerdict = { action: "allow", rule: "safe.echo_literal", reason: "echo literal" };

describe("withoutMultiLineAllow", () => {
  it.each(["echo hi\nmake", "wmic cpu get\nmake", "uname -a\r\nreboot", "echo hi\rmake"])(
    "an allow on a subshell line with a break asks: %j",
    (line) => {
      expect(withoutMultiLineAllow(ALLOW, true, line)).toMatchObject({
        action: "approval_required",
        rule: "subshell.multi_line",
      });
    },
  );

  it("leaves a one-line allow, a direct-exec call and a non-allow verdict alone", () => {
    expect(withoutMultiLineAllow(ALLOW, true, "echo hi make")).toBe(ALLOW);
    expect(withoutMultiLineAllow(ALLOW, false, "echo hi\nmake")).toBe(ALLOW);
    const ask: GuardVerdict = { action: "approval_required", rule: "default", reason: "x" };
    expect(withoutMultiLineAllow(ask, true, "echo hi\nmake")).toBe(ask);
  });
});

/**
 * Review round 1 of ATO-1722: `sh -c` runs each line as a command, but
 * the guard reads the line split on whitespace, so the second line of
 * `echo hi\ntouch x` (on main) or `wmic cpu get\nmake` (the new probe
 * list) ran without a question.
 */
describe.skipIf(process.platform === "win32")("os.shell.run: a second line never rides an allowed first one", () => {
  let dir: string;
  let gate: ApprovalGate;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "atomic-shell-multiline-"));
    gate = new ApprovalGate({ level: 1, emit: () => undefined });
    gate.setSessionPolicy("s1", { onPrompt: "refuse", reason: "nobody to ask" });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const ctx = (): ToolContext => ({ workingDir: dir, sessionId: "s1", stepIndex: 0, signal: new AbortController().signal });

  it("echo on line one does not carry an unasked command on line two", async () => {
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    await expect(tool.run({ cmd: "echo hi\ntouch made.txt" }, ctx())).rejects.toMatchObject({
      name: "ApprovalDeniedError",
    });
    await expect(stat(join(dir, "made.txt"))).rejects.toThrow();
  });

  it("a hardware probe on line one asks too", async () => {
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    await expect(tool.run({ cmd: "wmic cpu get\ntouch" }, ctx())).rejects.toMatchObject({
      name: "ApprovalDeniedError",
    });
  });

  it("a one-line echo still runs unasked", async () => {
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    const result = await tool.run({ cmd: "echo hi there" }, ctx());
    expect(result.status).toBe("ok");
  });
});
