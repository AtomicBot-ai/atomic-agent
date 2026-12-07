import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bwrapProtectedArgs } from "./bwrap-protected-args.js";
import { startCommandJob } from "./command-job.js";
import { buildOsSandboxPolicy, findBwrap, wrapWithOsSandbox } from "./os-sandbox.js";

/**
 * ATO-3027: the protected paths are mounted at their real path. bwrap
 * does not mount through a link, and a link is the one protected path a
 * command can point anywhere.
 */

/** The `flag` mounts in `args`, by target. */
function mounts(args: readonly string[], flag: string): string[] {
  return args.flatMap((a, i) => (a === flag ? [args[i + 2] as string] : []));
}

describe.skipIf(process.platform === "win32")("bwrapProtectedArgs mounts at the real path (ATO-3027)", () => {
  let base = "";
  let root = "";
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "atomic-sbx-3027-")));
    root = join(base, "proj");
    mkdirSync(join(root, "dotfiles"), { recursive: true });
    mkdirSync(join(root, ".git/hooks"), { recursive: true });
    writeFileSync(join(root, "dotfiles/zshrc"), "export A=1\n");
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("binds what a linked rc file points to, never the link", () => {
    const link = join(root, ".zshrc");
    symlinkSync("dotfiles/zshrc", link);
    const args = bwrapProtectedArgs([link], [root], [], []);
    const target = join(root, "dotfiles/zshrc");
    expect(mounts(args, "--ro-bind")).toEqual([target]);
    expect(args).not.toContain(link);
    // The folder above the real file is a mount point, so it cannot be renamed away.
    expect(mounts(args, "--bind")).toEqual([join(root, "dotfiles")]);
  });

  it("resolves a path named through a linked folder (core.hooksPath, a linked working folder)", () => {
    const named = join(base, "link-to-proj");
    symlinkSync(root, named);
    const args = bwrapProtectedArgs([join(named, ".git")], [root], [], []);
    expect(mounts(args, "--ro-bind")).toEqual([join(root, ".git")]);
    expect(args.some((a) => a.startsWith(named))).toBe(false);
  });

  it("takes working folders named through a link too", () => {
    const named = join(base, "link-to-proj");
    symlinkSync(root, named);
    const args = bwrapProtectedArgs([join(named, ".git/hooks")], [named], [], []);
    expect(mounts(args, "--ro-bind")).toEqual([join(root, ".git/hooks")]);
    expect(mounts(args, "--bind")).toEqual([join(root, ".git")]);
  });

  it("mounts once when two names lead to one file", () => {
    symlinkSync("dotfiles/zshrc", join(root, ".zshrc"));
    symlinkSync("dotfiles/zshrc", join(root, ".zshenv"));
    const args = bwrapProtectedArgs(
      [join(root, ".zshrc"), join(root, ".zshenv"), join(root, "dotfiles/zshrc")],
      [root],
      [],
      [],
    );
    expect(mounts(args, "--ro-bind")).toEqual([join(root, "dotfiles/zshrc")]);
  });

  it("skips a dangling link", () => {
    symlinkSync("nowhere", join(root, ".envrc"));
    expect(bwrapProtectedArgs([join(root, ".envrc")], [root], [], [])).toEqual([]);
  });

  it("gives no mount to a link that leaves the writable folders", () => {
    // `ln -s / .vscode`: binding `/` again would put the host's mounts
    // back on top of the tmpfs that hides the credential folders.
    mkdirSync(join(base, "outside"));
    symlinkSync("/", join(root, ".vscode"));
    symlinkSync(join(base, "outside"), join(root, ".idea"));
    symlinkSync(base, join(root, ".husky"));
    const paths = [".vscode", ".idea", ".husky"].map((n) => join(root, n));
    expect(bwrapProtectedArgs(paths, [root], [], [])).toEqual([]);
  });

  it("binds a link into another writable folder (temp) at its real path", () => {
    const tmp = join(base, "tmp");
    mkdirSync(join(tmp, "hooks"), { recursive: true });
    symlinkSync(join(tmp, "hooks"), join(root, ".githooks"));
    const args = bwrapProtectedArgs([join(root, ".githooks")], [root], [], [], [root, tmp]);
    expect(args).toEqual(["--ro-bind", join(tmp, "hooks"), join(tmp, "hooks")]);
  });

  it("gives no mount to a link to a writable folder (ln -s /tmp .vscode) and says so", () => {
    // Review G1-2173-1: `--ro-bind /tmp /tmp` after the writable binds
    // would leave every later command with a read-only temp folder.
    const tmp = join(base, "tmp");
    mkdirSync(tmp);
    symlinkSync(tmp, join(root, ".vscode"));
    const notes: string[] = [];
    const args = bwrapProtectedArgs([join(root, ".vscode")], [root], [], [], [root, tmp], notes);
    expect(mounts(args, "--ro-bind")).not.toContain(tmp);
    expect(args).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(join(root, ".vscode"));
  });

  it("gives no mount to a link to the working folder itself (ln -s . .envrc)", () => {
    symlinkSync(".", join(root, ".envrc"));
    const notes: string[] = [];
    const args = bwrapProtectedArgs([join(root, ".envrc")], [root], [], [], [root], notes);
    expect(mounts(args, "--ro-bind")).not.toContain(root);
    expect(args).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it("gives no mount to a link to a folder that holds the working folder", () => {
    // `base` is writable and holds `root`: `ln -s .. .idea` would make both read-only.
    symlinkSync("..", join(root, ".idea"));
    const args = bwrapProtectedArgs([join(root, ".idea")], [root], [], [], [base, root]);
    expect(mounts(args, "--ro-bind")).toEqual([]);
  });

  it("gives no mount to a link into a hidden folder", () => {
    // `ln -s ../.aws/credentials .envrc` would bind the file back in.
    const secret = join(base, ".aws");
    mkdirSync(secret);
    writeFileSync(join(secret, "credentials"), "key\n");
    symlinkSync("../.aws/credentials", join(root, ".envrc"));
    expect(bwrapProtectedArgs([join(root, ".envrc")], [root], [secret], [], [base])).toEqual([]);
  });

  it("gives no mount to a link to a folder that holds a hidden one", () => {
    const secret = join(base, ".aws");
    mkdirSync(secret);
    symlinkSync("..", join(root, ".vscode"));
    expect(bwrapProtectedArgs([join(root, ".vscode")], [root], [secret], [], [base])).toEqual([]);
  });

  it("still binds a path inside a hidden folder that is opened again", () => {
    symlinkSync("dotfiles/zshrc", join(root, ".zshrc"));
    const args = bwrapProtectedArgs([join(root, ".zshrc")], [root], [base], [root]);
    expect(mounts(args, "--ro-bind")).toEqual([join(root, "dotfiles/zshrc")]);
  });

  it("reaches the bwrap command line from the policy", () => {
    const named = join(base, "link-to-proj");
    symlinkSync(root, named);
    symlinkSync("dotfiles/zshrc", join(root, ".zshrc"));
    symlinkSync("/", join(root, ".vscode"));
    const p = buildOsSandboxPolicy({ workspaceRoots: [named], network: true, home: "/home/op", tmp: join(base, "t") });
    const w = wrapWithOsSandbox("ls", [], p, { platform: "linux", bwrap: "/usr/bin/bwrap" });
    if (!w.ok) throw new Error(w.reason);
    const ro = mounts(w.args, "--ro-bind");
    expect(ro).toContain(join(root, "dotfiles/zshrc"));
    expect(ro).toContain(join(root, ".git"));
    expect(ro).not.toContain(join(root, ".zshrc"));
    expect(ro).not.toContain(join(root, ".vscode"));
    // Only the read-only root itself is bound at `/`.
    expect(ro.filter((t) => t === "/")).toEqual(["/"]);
    expect(w.args.some((a) => a.startsWith(named))).toBe(false);
  });
});

/** What a failed real-bwrap run said, for the assertion message. */
function explain(job: ReturnType<typeof startCommandJob>, args: readonly string[]): string {
  const exit = job.exited();
  return [
    `exit ${String(exit?.exitCode)} signal ${String(exit?.signal)}`,
    `stdout: ${job.output().stdout}`,
    `stderr: ${job.output().stderr}`,
    `bwrap args: ${args.join(" ")}`,
  ].join("\n");
}

// On a real bubblewrap: a home folder with a key, a project opened
// through a link, a linked rc file, and links a command left behind that
// point at the key and at `/`.
const realBwrap = process.platform === "linux" ? findBwrap() : null;
describe.skipIf(realBwrap === null)("linked protected paths on a real sandbox (Linux, ATO-3027)", () => {
  let base = "";
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("starts, keeps the linked rc file read-only and shows no hidden file through a link", async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "atomic-sbx-3027-run-")));
    const home = join(base, "home");
    const work = join(home, "data/proj");
    const named = join(home, "proj");
    mkdirSync(join(home, ".ssh"), { recursive: true });
    writeFileSync(join(home, ".ssh/id_test"), "PRIVATE-KEY-3027\n");
    mkdirSync(join(work, "dotfiles"), { recursive: true });
    mkdirSync(join(work, ".git/hooks"), { recursive: true });
    writeFileSync(join(work, "dotfiles/zshrc"), "export A=1\n");
    symlinkSync(work, named);
    symlinkSync("dotfiles/zshrc", join(work, ".zshrc"));
    symlinkSync("../../.ssh/id_test", join(work, ".envrc"));
    symlinkSync("/", join(work, ".vscode"));
    const script = [
      "echo started",
      "echo evil >> .zshrc",
      "echo evil >> dotfiles/zshrc",
      "echo x > .git/hooks/pre-commit",
      "cat .envrc",
      `cat .vscode${home}/.ssh/id_test`,
      "echo ok > src.txt",
    ].join("; ");
    const p = buildOsSandboxPolicy({ workspaceRoots: [named], network: true, home });
    const w = wrapWithOsSandbox("/bin/sh", ["-c", script], p, { bwrap: realBwrap });
    if (!w.ok) throw new Error(w.reason);
    const job = startCommandJob(w.command, w.args, { cwd: named });
    expect(await job.waitFor(20_000)).toBe("exited");
    const why = explain(job, w.args);
    expect(job.output().stdout, why).toContain("started");
    expect(job.output().stdout, why).not.toContain("PRIVATE-KEY-3027");
    expect(existsSync(join(work, "src.txt")), why).toBe(true);
    expect(readFileSync(join(work, "dotfiles/zshrc"), "utf8"), why).toBe("export A=1\n");
    expect(existsSync(join(work, ".git/hooks/pre-commit")), why).toBe(false);
  });
});
