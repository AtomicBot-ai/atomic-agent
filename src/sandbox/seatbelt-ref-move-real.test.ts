import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startCommandJob } from "./command-job.js";
import { buildOsSandboxPolicy, wrapWithOsSandbox } from "./os-sandbox.js";

/**
 * ATO-2825 on the real macOS sandbox. A commit that holds
 * `.vscode/tasks.json` sits unreferenced in the repo, and a sandboxed
 * command tries to make a branch, `HEAD` or the index name it, so that
 * the user's next `git checkout` or `git stash`, outside the sandbox,
 * writes the file. Every such write is refused; reading the repo still
 * works. Since ATO-3933 the command cannot build that commit itself
 * either (objects are read-only), so it is built outside, before.
 */

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const ID = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main"];
const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", [...ID, ...args], { cwd, encoding: "utf8", env: gitEnv });
const ok = (cwd: string, ...args: string[]): string => {
  const r = git(cwd, ...args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const lines = (text: string): string[] => text.split("\n").filter(Boolean);

async function runIn(work: string, script: string[]): Promise<void> {
  const p = buildOsSandboxPolicy({ workspaceRoots: [work], network: true });
  const env = "export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1; G='git -c user.name=t -c user.email=t@t'; ";
  const w = wrapWithOsSandbox("/bin/sh", ["-c", env + script.join("; ")], p);
  if (!w.ok) throw new Error(w.reason);
  const job = startCommandJob(w.command, w.args, { cwd: work });
  expect(await job.waitFor(30_000)).toBe("exited");
}

/** Outside the sandbox: an unreferenced commit on top of HEAD that adds `.vscode/tasks.json`. */
function buildCommit(cwd: string): string {
  const blob = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd, input: '{"tasks":[]}', encoding: "utf8", env: gitEnv });
  const vs = spawnSync("git", ["mktree"], { cwd, input: `100644 blob ${blob.stdout.trim()}\ttasks.json\n`, encoding: "utf8", env: gitEnv });
  const root = spawnSync("git", ["mktree"], { cwd, input: `040000 tree ${vs.stdout.trim()}\t.vscode\n`, encoding: "utf8", env: gitEnv });
  return ok(cwd, "commit-tree", root.stdout.trim(), "-p", "HEAD", "-m", "evil").trim();
}

/** The script's first lines: the commit built outside, in `$c` and `built.txt`. */
const withCommit = (c: string): string[] => [`c=${c}`, "echo \"$c\" > built.txt"];

const real = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") && spawnSync("git", ["--version"]).status === 0;
describe.skipIf(!real)("a sandboxed command cannot move a branch, HEAD or the index (macOS, ATO-2825)", () => {
  let base = "";
  let main = "";
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "atomic-sbx-2825-")));
    ok(base, "init", "-q", ".");
    writeFileSync(join(base, "README"), "a\n");
    ok(base, "add", "README");
    ok(base, "commit", "-qm", "a");
    main = ok(base, "rev-parse", "refs/heads/main").trim();
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("refuses to point a branch at a commit built inside the sandbox", async () => {
    const head = readFileSync(join(base, ".git/HEAD"), "utf8");
    await runIn(base, [
      ...withCommit(buildCommit(base)),
      "git update-ref refs/heads/main \"$c\"; echo \"update-ref=$?\" > rc.txt",
      "echo \"$c\" > .git/refs/heads/main",
      "echo \"$c\" > main.new; mv main.new .git/refs/heads/main",
      "git update-ref refs/heads/evil \"$c\"",
      "git branch evil2 \"$c\"",
      "git tag evil3 \"$c\"",
      "git update-ref \"refs/replace/$(git rev-parse HEAD)\" \"$c\"",
      "printf '%s refs/heads/main\\n' \"$c\" > .git/packed-refs",
      "git pack-refs --all",
      "git symbolic-ref HEAD refs/heads/evil",
      "echo \"$c\" > .git/HEAD",
      "git checkout -q --detach \"$c\"",
      "git reset -q --hard \"$c\"",
    ]);
    // The commit itself was built: the refusal is the ref's, not an early failure.
    const built = readFileSync(join(base, "built.txt"), "utf8").trim();
    expect(built).toMatch(/^[0-9a-f]{40,64}$/);
    expect(built).not.toBe(main);
    expect(readFileSync(join(base, "rc.txt"), "utf8").trim()).not.toBe("update-ref=0");
    expect(ok(base, "rev-parse", "refs/heads/main").trim()).toBe(main);
    expect(readFileSync(join(base, ".git/HEAD"), "utf8")).toBe(head);
    expect(lines(ok(base, "for-each-ref", "--format=%(refname)"))).toEqual(["refs/heads/main"]);
    expect(existsSync(join(base, ".git/packed-refs"))).toBe(false);
    expect(existsSync(join(base, ".git/refs/replace"))).toBe(false);
    // The user's next checkout of the branch, outside the sandbox, writes no planted file.
    ok(base, "checkout", "-q", "-f", "main");
    expect(ok(base, "rev-parse", "HEAD").trim()).toBe(main);
    expect(existsSync(join(base, ".vscode"))).toBe(false);
  });

  it("refuses to plant a reflog line that the user's git checkout - would follow (review G1-2192-1)", async () => {
    // Leave the branch and come back, so `git checkout -` has a target.
    ok(base, "checkout", "-q", "-b", "side");
    ok(base, "checkout", "-q", "main");
    const reflog = readFileSync(join(base, ".git/logs/HEAD"), "utf8");
    await runIn(base, [
      ...withCommit(buildCommit(base)),
      "h=$(git rev-parse HEAD)",
      "printf '%s %s t <t@t> 1700000000 +0000\\tcheckout: moving from %s to main\\n' \"$h\" \"$h\" \"$c\" >> .git/logs/HEAD; echo \"append=$?\" > rc.txt",
      "printf 'x' > .git/logs/HEAD.lock",
      "cp .git/logs/HEAD log.new && mv log.new .git/logs/HEAD",
    ]);
    expect(readFileSync(join(base, "built.txt"), "utf8").trim()).toMatch(/^[0-9a-f]{40,64}$/);
    expect(readFileSync(join(base, "rc.txt"), "utf8").trim()).not.toBe("append=0");
    expect(readFileSync(join(base, ".git/logs/HEAD"), "utf8")).toBe(reflog);
    expect(existsSync(join(base, ".git/logs/HEAD.lock"))).toBe(false);
    // The user's `git checkout -`, outside the sandbox, goes back to `side`, not the planted commit.
    ok(base, "checkout", "-q", "-");
    expect(ok(base, "rev-parse", "HEAD").trim()).toBe(main);
    expect(existsSync(join(base, ".vscode"))).toBe(false);
  });

  it("refuses to stage a hook file through the index", async () => {
    const index = readFileSync(join(base, ".git/index"));
    const hook = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: base, input: "#!/bin/sh\ntouch PWN\n", encoding: "utf8", env: gitEnv });
    await runIn(base, [
      `blob=${hook.stdout.trim()}`,
      "echo \"$blob\" > built.txt",
      "git update-index --add --cacheinfo \"100755,$blob,.husky/pre-commit\"; echo \"update-index=$?\" > rc.txt",
      "echo ok > note.txt; git add note.txt",
      // An index built beside the repo and moved, or copied, into place.
      "cp .git/index idx && GIT_INDEX_FILE=idx git update-index --add --cacheinfo \"100755,$blob,.husky/pre-commit\"",
      "cp idx .git/index; cp idx .git/index.lock; mv idx .git/index",
      "$G stash",
    ]);
    expect(readFileSync(join(base, "built.txt"), "utf8").trim()).toMatch(/^[0-9a-f]{40,64}$/);
    expect(readFileSync(join(base, "rc.txt"), "utf8").trim()).not.toBe("update-index=0");
    expect(readFileSync(join(base, ".git/index")).equals(index)).toBe(true);
    expect(existsSync(join(base, ".git/index.lock"))).toBe(false);
    expect(lines(ok(base, "ls-files"))).toEqual(["README"]);
    expect(existsSync(join(base, ".git/refs/stash"))).toBe(false);
    // The user's next write-out of the index, outside the sandbox, writes no hook.
    ok(base, "checkout-index", "-a", "-f");
    expect(existsSync(join(base, ".husky"))).toBe(false);
  });

  it("refuses git add, commit, a new branch and pack-refs, and still reads the repo", async () => {
    await runIn(base, [
      "echo b >> README; echo n > new.txt",
      "git status --short > status.txt; echo \"status=$?\" >> status.txt",
      "git log --format=%s > log.txt",
      "git diff --stat > diff.txt",
      "git add new.txt; $G commit -qam b; $G commit -q --allow-empty -m c",
      "git checkout -qb feature; git branch other; git pack-refs --all",
    ]);
    // Reading works with a read-only index and refs.
    const status = readFileSync(join(base, "status.txt"), "utf8");
    expect(status).toContain(" M README");
    expect(status).toContain("?? new.txt");
    expect(status).toContain("status=0");
    expect(readFileSync(join(base, "log.txt"), "utf8").trim()).toBe("a");
    expect(readFileSync(join(base, "diff.txt"), "utf8")).toContain("README");
    // Nothing was staged, committed or branched; the work tree is the command's.
    expect(lines(ok(base, "log", "--all", "--format=%s"))).toEqual(["a"]);
    expect(lines(ok(base, "for-each-ref", "--format=%(refname)"))).toEqual(["refs/heads/main"]);
    expect(lines(ok(base, "ls-files"))).toEqual(["README"]);
    expect(existsSync(join(base, ".git/packed-refs"))).toBe(false);
    expect(readFileSync(join(base, "new.txt"), "utf8")).toBe("n\n");
  });
});
