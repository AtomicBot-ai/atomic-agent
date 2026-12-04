import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installEvilFilter, makeGitRepo, runGitRaw, writeRepoFile } from "../tools/os/git/test-helpers.js";
import { createEmptySessionState } from "./session-state.js";
import { bindSessionWorktree } from "./session-worktree.js";

/**
 * ATO-3675, decision A (03.12): `/new worktree` makes its copy with the
 * repository's clean/smudge filters off. The tool's worktree leaves no
 * marker; a bare `git worktree add` of the same repo creates it, so the
 * filter is proven live.
 */
describe.skipIf(process.platform === "win32")("session worktree with a hostile filter (real git)", () => {
  let repo: string;
  let scratch: string;
  let marker: string;

  beforeEach(async () => {
    repo = await makeGitRepo("atomic-session-filter-");
    scratch = await mkdtemp(join(tmpdir(), "atomic-session-filter-wt-"));
    marker = join(scratch, "filter-ran");
    await writeRepoFile(repo, "a.txt", "one\n");
    await runGitRaw(repo, ["add", "a.txt"]);
    await runGitRaw(repo, ["commit", "-q", "-m", "init"]);
    await installEvilFilter(repo, marker);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(scratch, { recursive: true, force: true });
  });

  it("never runs the repo's smudge filter while writing the copy", async () => {
    const session = createEmptySessionState({ id: "s-filter01", workingDir: repo });
    const bound = await bindSessionWorktree(session, { worktreesDir: join(scratch, "worktrees") });
    expect(existsSync(join(bound.workingDir, "a.txt"))).toBe(true);
    expect(existsSync(marker)).toBe(false);

    await runGitRaw(repo, ["worktree", "add", "-q", "--detach", join(scratch, "bare-copy"), "HEAD"]);
    expect(existsSync(marker)).toBe(true);
  });
});
