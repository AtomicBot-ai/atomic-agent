import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rm } from "node:fs/promises";
import { runGit } from "./git-runner.js";
import { makeGitRepo, runGitRaw } from "./test-helpers.js";

describe("runGit", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await makeGitRepo();
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("prepends --no-pager so git never blocks on a pager (cross-platform)", async () => {
    const result = await runGit({
      repo,
      workingDir: repo,
      args: ["rev-parse", "--is-inside-work-tree"],
      signal: new AbortController().signal,
    });
    expect(result.args[0]).toBe("--no-pager");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("true");
  });

  it("points core.hooksPath at nothing unless an approved write keeps the repo's hooks (ATO-2806)", async () => {
    const hooks = (allowRepoHooks?: boolean) =>
      runGit({
        repo,
        workingDir: repo,
        args: ["rev-parse", "--git-path", "hooks"],
        signal: new AbortController().signal,
        allowRepoHooks,
      });
    const nullPath = process.platform === "win32" ? "NUL" : "/dev/null";
    expect((await hooks()).stdout.trim()).toBe(nullPath);
    expect((await hooks(true)).stdout.trim()).not.toBe(nullPath);
  });

  it("refuses to run a filtered call when a filter cannot be turned off", async () => {
    await runGitRaw(repo, ["config", "filter.a=b.clean", "/bin/false"]);
    await expect(
      runGit({
        repo,
        workingDir: repo,
        args: ["status"],
        signal: new AbortController().signal,
        filtersOff: true,
      }),
    ).rejects.toThrow(/cannot be told to skip/);
  });
});

