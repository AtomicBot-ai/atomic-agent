import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startCommandJob } from "./command-job.js";
import { buildOsSandboxPolicy, wrapWithOsSandbox } from "./os-sandbox.js";

/**
 * ATO-3933 on the real macOS sandbox. After ATO-2825 a sandboxed command
 * could still write `.git/objects` and git's state files. Two ways to
 * plant a file for the user's next git, outside the sandbox:
 * - rewrite an object the current commit already names (its tree), or
 *   add an `objects/info/alternates`: `git checkout -f` writes it out;
 * - write `MERGE_AUTOSTASH` (and `MERGE_HEAD`) naming a commit that holds
 *   `.vscode/tasks.json`: the user's `git merge --abort` applies it.
 * The whole `.git` is read-only now, as on Linux.
 */

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const ID = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main"];
const git = (cwd: string, args: string[], input?: string) =>
  spawnSync("git", [...ID, ...args], { cwd, encoding: "utf8", env: gitEnv, ...(input !== undefined ? { input } : {}) });
const ok = (cwd: string, args: string[], input?: string): string => {
  const r = git(cwd, args, input);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

async function runIn(work: string, script: string[]): Promise<void> {
  const p = buildOsSandboxPolicy({ workspaceRoots: [work], network: true });
  const env = "export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1; ";
  const w = wrapWithOsSandbox("/bin/sh", ["-c", env + script.join("; ")], p);
  if (!w.ok) throw new Error(w.reason);
  const job = startCommandJob(w.command, w.args, { cwd: work });
  expect(await job.waitFor(30_000)).toBe("exited");
}

/** Outside the sandbox: an unreferenced commit on top of HEAD that adds `.vscode/tasks.json`. */
function evilCommit(cwd: string): string {
  const blob = ok(cwd, ["hash-object", "-w", "--stdin"], '{"tasks":[]}');
  const vs = ok(cwd, ["mktree"], `100644 blob ${blob}\ttasks.json\n`);
  const root = ok(cwd, ["mktree"], `040000 tree ${vs}\t.vscode\n`);
  return ok(cwd, ["commit-tree", root, "-p", "HEAD", "-m", "evil"]);
}

const looseObject = (base: string, id: string): string => join(base, ".git/objects", id.slice(0, 2), id.slice(2));

const real = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") && spawnSync("git", ["--version"]).status === 0;
describe.skipIf(!real)("a sandboxed command cannot write .git objects or state files (macOS, ATO-3933)", () => {
  let base = "";
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "atomic-sbx-3933-")));
    ok(base, ["init", "-q", "."]);
    writeFileSync(join(base, "README"), "a\n");
    ok(base, ["add", "README"]);
    ok(base, ["commit", "-qm", "a"]);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("refuses to rewrite the current tree's object or add alternates", async () => {
    const evil = evilCommit(base);
    const evilTree = ok(base, ["rev-parse", `${evil}^{tree}`]);
    const tree = ok(base, ["rev-parse", "HEAD^{tree}"]);
    const object = looseObject(base, tree);
    const before = readFileSync(object);
    await runIn(base, [
      `cp ${looseObject(base, evilTree)} evil-tree`,
      `chmod u+w ${object}; cat evil-tree > ${object}; echo "overwrite=$?" > rc.txt`,
      `rm -f ${object}; cp evil-tree ${object}`,
      "mkdir -p .git/objects/info; echo /tmp/atomic-evil-objects > .git/objects/info/alternates",
      "printf x | git hash-object -w --stdin; echo \"hash=$?\" >> rc.txt",
      "echo ok > note.txt",
    ]);
    expect(readFileSync(join(base, "note.txt"), "utf8")).toBe("ok\n");
    const rc = readFileSync(join(base, "rc.txt"), "utf8");
    expect(rc).not.toContain("overwrite=0");
    expect(rc).not.toContain("hash=0");
    expect(readFileSync(object).equals(before)).toBe(true);
    expect(existsSync(join(base, ".git/objects/info/alternates"))).toBe(false);
    // The user's next checkout, outside the sandbox, writes no planted file.
    ok(base, ["checkout", "-q", "-f", "main"]);
    expect(existsSync(join(base, ".vscode"))).toBe(false);
  });

  it("refuses MERGE_AUTOSTASH and MERGE_HEAD, so git merge --abort applies nothing", async () => {
    const evil = evilCommit(base);
    await runIn(base, [
      `echo ${evil} > .git/MERGE_AUTOSTASH; echo "autostash=$?" > rc.txt`,
      `echo ${evil} > .git/MERGE_HEAD`,
      "echo 'Merge evil' > .git/MERGE_MSG",
      "echo x > .git/ORIG_HEAD",
    ]);
    expect(readFileSync(join(base, "rc.txt"), "utf8")).not.toContain("autostash=0");
    for (const name of ["MERGE_AUTOSTASH", "MERGE_HEAD", "MERGE_MSG", "ORIG_HEAD"]) {
      expect(existsSync(join(base, ".git", name)), name).toBe(false);
    }
    // The user's `git merge --abort` outside: no merge in progress, nothing applied.
    git(base, ["merge", "--abort"]);
    expect(existsSync(join(base, ".vscode"))).toBe(false);
  });

  // Review round 1 F5: a hard link is a second name for the same file, and
  // Seatbelt checks writes by path, so `ln .git/config c` then `>> c` would
  // change `.git/config` (and `ln` an object, then rewrite it under its own
  // name). The profile refuses the link (`file-link`). Read-only git still
  // works: `status` and `log` exit 0.
  it("refuses a hard link out of .git, and read-only git still works", async () => {
    const tree = ok(base, ["rev-parse", "HEAD^{tree}"]);
    const object = looseObject(base, tree);
    const config = readFileSync(join(base, ".git/config"));
    const before = readFileSync(object);
    await runIn(base, [
      `ln .git/config c; echo "lnconfig=$?" > rc.txt`,
      `printf '[core]\\n\\tfsmonitor = touch /tmp/atomic-pwn\\n' >> c`,
      `ln ${object} o; echo "lnobject=$?" >> rc.txt`,
      "chmod u+w o; printf x > o",
      `git status --porcelain > status.txt; echo "status=$?" >> rc.txt`,
      `git log --oneline > log.txt; echo "log=$?" >> rc.txt`,
    ]);
    const rc = readFileSync(join(base, "rc.txt"), "utf8");
    expect(rc).not.toContain("lnconfig=0");
    expect(rc).not.toContain("lnobject=0");
    expect(readFileSync(join(base, ".git/config")).equals(config)).toBe(true);
    expect(readFileSync(object).equals(before)).toBe(true);
    expect(rc).toContain("status=0");
    expect(rc).toContain("log=0");
    expect(readFileSync(join(base, "log.txt"), "utf8")).toContain("a");
  });
});
