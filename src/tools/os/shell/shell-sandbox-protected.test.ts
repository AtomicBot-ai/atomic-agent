import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ApprovalGate } from "../../../approval/approval-gate.js";
import { findBwrap, type OsSandboxSettings } from "../../../sandbox/os-sandbox.js";
import type { ToolContext } from "../../tool-registry.js";
import { checkShellCommandGuard } from "../shell-command-guard/index.js";
import { buildOsShellTool } from "./shell.js";
import { renderShellExit, renderShellResult, type ShellCommandFacts } from "./shell-result.js";
import { watchNewProtected } from "./shell-sandbox-protected.js";

/**
 * ATO-3028: a Safe Mode command on Linux can still make `.git`,
 * `.envrc`, `.vscode` or a git folder of its own (bwrap cannot refuse a
 * path that does not exist yet), so the command's result says so.
 */

function facts(cmd: string, extra: Partial<ShellCommandFacts> = {}): ShellCommandFacts {
  return {
    cmd,
    args: [],
    rawArgs: [],
    cwd: "/tmp",
    shell: false,
    commandLine: cmd,
    noArguments: false,
    gog: false,
    guard: checkShellCommandGuard({ cmd, rawArgs: [], cwd: "/tmp" }),
    ...extra,
  };
}

const EXIT = { exitCode: 0, signal: null, durationMs: 5 };

describe.skipIf(process.platform === "win32")("watchNewProtected", () => {
  let root = "";
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "atomic-sbx-3028-shell-")));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("watches on Linux only, and only when there is a working folder", () => {
    expect(watchNewProtected([root], { platform: "darwin" })).toBeUndefined();
    expect(watchNewProtected([root], { platform: "win32" })).toBeUndefined();
    expect(watchNewProtected([], { platform: "linux" })).toBeUndefined();
    expect(watchNewProtected([root], { platform: "linux" })).toBeTypeOf("function");
  });

  it("reports what the command made, each path once", () => {
    const check = watchNewProtected([root], { platform: "linux" });
    if (check === undefined) throw new Error("no check");
    expect(check()).toBeNull();
    mkdirSync(join(root, ".git/hooks"), { recursive: true });
    writeFileSync(join(root, ".git/hooks/pre-commit"), "#!/bin/sh\n");
    const first = check();
    expect(first?.paths).toEqual([join(root, ".git")]);
    expect(first?.warning).toContain("Safe Mode warning");
    expect(first?.warning).toContain(join(root, ".git"));
    // A later result of the same job (a `wait`) does not repeat it,
    // and still reports what came after.
    expect(check()).toBeNull();
    writeFileSync(join(root, ".envrc"), "export A=1\n");
    expect(check()?.paths).toEqual([join(root, ".envrc")]);
  });

  it("puts the warning at the end of a command's result, where a long output keeps it", () => {
    const check = watchNewProtected([root], { platform: "linux" });
    writeFileSync(join(root, ".envrc"), "export A=1\n");
    const long = Array.from({ length: 5000 }, (_, i) => `line ${i}: ${"x".repeat(60)}`).join("\n");
    const result = renderShellExit(
      facts("make", check === undefined ? {} : { newProtected: check }),
      EXIT,
      { stdout: long, stderr: "", truncated: false },
      { notices: ["Safe Mode sandbox: a notice above the command."] },
    );
    expect(result.truncated).toBe(true);
    expect(result.summary).toContain("Safe Mode warning: this command left a path");
    expect(result.summary).toContain(`- ${join(root, ".envrc")}: direnv runs it`);
    expect(result.summary.trimEnd().endsWith("until the user has looked at them.")).toBe(true);
    expect(result.details.newProtectedPaths).toEqual([join(root, ".envrc")]);
  });

  it("puts it first in a status report, which is cut from the end", () => {
    const check = watchNewProtected([root], { platform: "linux" });
    writeFileSync(join(root, ".envrc"), "export A=1\n");
    const result = renderShellResult({
      facts: facts("npm run dev", check === undefined ? {} : { newProtected: check }),
      status: "ok",
      notices: ["still running (job 3)"],
      statusLine: "still running",
      body: "ready",
      details: { detached: true },
      overflow: "head",
    });
    expect(result.summary.startsWith("Safe Mode warning")).toBe(true);
    expect(result.details.newProtectedPaths).toEqual([join(root, ".envrc")]);
  });

  it("says once in the result that the scan stopped at the folder limit", () => {
    // Review G1-2182-1: a tree past the limit gets an explicit note.
    for (let i = 0; i < 8; i += 1) mkdirSync(join(root, `d${i}`));
    const check = watchNewProtected([root], { platform: "linux", limits: { maxDirs: 3 } });
    if (check === undefined) throw new Error("no check");
    mkdirSync(join(root, "zz/.git/hooks"), { recursive: true });
    const result = renderShellExit(facts("make", { newProtected: check }), EXIT, {
      stdout: "done\n",
      stderr: "",
      truncated: false,
    });
    expect(result.summary).toContain(
      "the protected-path scan stopped after 3 folders; paths deeper or later were not checked.",
    );
    expect(result.details.protectedScanIncomplete).toBe(true);
    // Not repeated at the next result of the same command.
    expect(check()).toBeNull();
  });

  it("adds nothing to a result when nothing protected was made", () => {
    const check = watchNewProtected([root], { platform: "linux" });
    writeFileSync(join(root, "notes.txt"), "hi\n");
    const result = renderShellExit(
      facts("echo hi", check === undefined ? {} : { newProtected: check }),
      EXIT,
      { stdout: "hi\n", stderr: "", truncated: false },
    );
    expect(result.summary).not.toContain("Safe Mode warning");
    expect("newProtectedPaths" in result.details).toBe(false);
  });
});

// The tool on a real bubblewrap: the command makes a `.git` with a hook
// in a folder that had no repository, which the sandbox cannot refuse.
const realBwrap = process.platform === "linux" ? findBwrap() : null;
describe.skipIf(realBwrap === null)("os.shell.run reports new protected paths (Linux, real bwrap, ATO-3028)", () => {
  let work = "";
  let state = "";
  beforeEach(() => {
    work = realpathSync(mkdtempSync(join(tmpdir(), "atomic-sbx-3028-work-")));
    state = realpathSync(mkdtempSync(join(tmpdir(), "atomic-sbx-3028-state-")));
  });
  afterEach(() => {
    for (const dir of [work, state]) rmSync(dir, { recursive: true, force: true });
  });

  function ctx(): ToolContext {
    return { workingDir: work, sessionId: "sbx-3028", stepIndex: 0, signal: new AbortController().signal };
  }

  function tool(settings: OsSandboxSettings) {
    const gate = new ApprovalGate({
      emit: (req) => gate.resolve({ approvalId: req.approvalId, approved: true }),
    });
    return buildOsShellTool({ approvals: gate, approvalRequired: true, stateDir: state, sandbox: () => settings });
  }

  const on: OsSandboxSettings = { mode: "workspace", network: true };

  it("warns about a planted .git, .envrc and a self-made git folder", async () => {
    const script =
      "mkdir -p .git/hooks && echo x > .git/hooks/pre-commit; echo x > .envrc; " +
      "mkdir -p sub/objects sub/refs && echo ref > sub/HEAD; echo done";
    const result = await tool(on).run({ cmd: script }, ctx());
    const why = `summary: ${result.summary}`;
    expect(result.summary, why).toContain("done");
    // The sandbox could not stop it: that is the gap this reports.
    expect(existsSync(join(work, ".git/hooks/pre-commit")), why).toBe(true);
    expect(result.summary, why).toContain("Safe Mode warning");
    expect(result.summary, why).toContain(`- ${join(work, ".git")}:`);
    expect(result.summary, why).toContain(`- ${join(work, ".envrc")}:`);
    expect(result.summary, why).toContain(`- ${join(work, "sub")}: a git folder`);
    expect(result.details.newProtectedPaths).toEqual([join(work, ".envrc"), join(work, ".git"), join(work, "sub")]);
    // Nothing is removed or renamed in this step.
    expect(existsSync(join(work, ".envrc"))).toBe(true);
  });

  it("says nothing after a command that makes nothing protected", async () => {
    const result = await tool(on).run({ cmd: "echo hi > notes.txt; echo hi" }, ctx());
    expect(result.summary).toContain("hi");
    expect(result.summary).not.toContain("Safe Mode warning");
    expect("newProtectedPaths" in result.details).toBe(false);
  });

  it("does not watch when Safe Mode is off", async () => {
    const result = await tool({ mode: "off", network: false }).run({ cmd: "echo x > .envrc; echo done" }, ctx());
    expect(result.summary).toContain("done");
    expect(result.summary).not.toContain("Safe Mode warning");
  });
});
