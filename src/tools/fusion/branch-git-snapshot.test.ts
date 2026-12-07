import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installEvilFilter,
  installFsmonitorHook,
  makeGitRepo,
  runGitRaw,
  writeRepoFile,
} from "../os/git/test-helpers.js";
import { createBranchSet } from "./branch-workspace.js";

/**
 * ATO-3675, decision A (03.12): a Fusion branch set (`git stash create`
 * plus one `git worktree add` per task) runs with the repository's
 * clean/smudge filters off. Bare `git stash create` / `worktree add` are
 * the controls.
 */
describe.skipIf(process.platform === "win32")("Fusion workspaces with a hostile filter (real git)", () => {
  let repo: string;
  let scratch: string;
  let marker: string;

  beforeEach(async () => {
    repo = await makeGitRepo("atomic-fusion-filter-");
    scratch = await mkdtemp(join(tmpdir(), "atomic-fusion-filter-tmp-"));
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

  it("snapshots uncommitted work and makes each worktree without running the filter", async () => {
    await writeFile(join(repo, "a.txt"), "uncommitted\n");
    const set = await createBranchSet(repo, ["one"], { tmpRoot: scratch });
    try {
      expect(set?.method).toBe("worktree");
      const ws = set!.workspaces.get("one")!;
      expect(await readFile(join(ws.dir, "a.txt"), "utf8")).toBe("uncommitted\n");
      expect(existsSync(marker)).toBe(false);
    } finally {
      await set?.cleanup();
    }

    await runGitRaw(repo, ["stash", "create"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("the bare worktree add of the same repo does run it (control)", async () => {
    await runGitRaw(repo, ["worktree", "add", "-q", "--detach", join(scratch, "bare-copy"), "HEAD"]);
    expect(existsSync(marker)).toBe(true);
  });

  // ATO-3976: `git stash create` refreshes the index for the snapshot,
  // which starts the repo's `core.fsmonitor` program unless the safe
  // prefix turns it off. Bare `git stash create` is the control.
  it("never starts the repo's fsmonitor while taking the snapshot", async () => {
    const fsmonitorMarker = join(scratch, "fsmonitor-ran");
    await installFsmonitorHook(repo, fsmonitorMarker);
    await writeFile(join(repo, "a.txt"), "uncommitted\n");
    const set = await createBranchSet(repo, ["one"], { tmpRoot: scratch });
    try {
      expect(set?.method).toBe("worktree");
      expect(existsSync(fsmonitorMarker)).toBe(false);
    } finally {
      await set?.cleanup();
    }
    expect(existsSync(fsmonitorMarker)).toBe(false);

    await runGitRaw(repo, ["stash", "create"]);
    expect(existsSync(fsmonitorMarker)).toBe(true);
  });
});
