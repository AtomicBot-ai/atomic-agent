import { describe, expect, it } from "vitest";
import type { CommandResult } from "../../../sandbox/command-runner.js";
import { withRepoFiltersOff, type NullableGitExec } from "./git-filters-off-exec.js";

function result(stdout: string, exitCode: number | null = 0, extra: Partial<CommandResult> = {}): CommandResult {
  return {
    command: "git", args: [], exitCode, signal: null, stdout, stderr: "", durationMs: 1,
    timedOut: false, truncated: false, inputTruncated: false, ...extra,
  };
}

/** An exec that answers the config read with `listing` and records every call. */
function fakeExec(answer: CommandResult | null, calls: string[][] = []): NullableGitExec {
  return async (args) => {
    calls.push(args);
    return answer;
  };
}

describe("withRepoFiltersOff (ATO-3675)", () => {
  it("reads the config in the repo and puts the pairs before the subcommand", async () => {
    const calls: string[][] = [];
    // `git config -z --list --show-scope`: the scope, then the entry, each NUL-ended.
    const listing = "local\0filter.evil.smudge\n./evil.sh\0local\0filter.evil.clean\n./evil.sh\0";
    const out = await withRepoFiltersOff(fakeExec(result(listing), calls), "/repo", ["worktree", "add", "x"]);
    expect(calls[0]).toEqual(["config", "-z", "--list", "--show-scope"]);
    expect(out).toEqual({
      ok: true,
      args: [
        "-c", "filter.evil.clean=", "-c", "filter.evil.smudge=", "-c", "filter.evil.process=",
        "-c", "filter.evil.required=false", "worktree", "add", "x",
      ],
    });
  });

  it("keeps the standard Git LFS filter on", async () => {
    const lfs = [
      "filter.lfs.clean\ngit-lfs clean -- %f",
      "filter.lfs.smudge\ngit-lfs smudge -- %f",
      "filter.lfs.process\ngit-lfs filter-process",
      "filter.lfs.required\ntrue",
    ].map((entry) => `local\0${entry}`).join("\0");
    expect(await withRepoFiltersOff(fakeExec(result(`${lfs}\0`)), "/repo", ["stash", "create"])).toEqual({
      ok: true,
      args: ["stash", "create"],
    });
  });

  it("refuses when git is missing, the read fails, is cut short, or a filter cannot be named", async () => {
    expect((await withRepoFiltersOff(fakeExec(null), "/repo", ["x"])).ok).toBe(false);
    expect((await withRepoFiltersOff(fakeExec(result("", 128)), "/repo", ["x"])).ok).toBe(false);
    expect((await withRepoFiltersOff(fakeExec(result("", 0, { truncated: true })), "/repo", ["x"])).ok).toBe(false);
    expect((await withRepoFiltersOff(fakeExec(result("local\0filter.a=b.smudge\nx\0")), "/repo", ["x"])).ok).toBe(false);
  });
});
