import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ApprovalGate, type ApprovalRequest } from "../../../approval/approval-gate.js";
import type { GuardVerdict } from "../shell-command-guard/index.js";
import { shellSecurityCheck } from "../shell/shell-security-check.js";
import { requireFsApproval } from "./fs-require-approval.js";
import { gitPointerWrite } from "./git-dir-pointer.js";
import { isGitDirWrite, isWriteIntoGitDir } from "./git-dir-writes.js";
import { sensitiveWriteReason } from "./sensitive-write-targets.js";

const safe = { action: "allow", rule: "safe.echo", reason: "echo" } as GuardVerdict;
const check = (line: string) => shellSecurityCheck(safe, [], "/tmp/project", line, "posix");

/** Review round 1 of ATO-4120 (F2, F3, F4). */
describe("git config of a key that runs a program asks in every mode (F2)", () => {
  it.each([
    "git config core.hooksPath /tmp/h",
    "git config core.fsmonitor 'sh /tmp/x'",
    "git config core.sshCommand 'ssh -o ProxyCommand=x'",
    "git config core.pager 'sh -c x'",
    "git config core.editor vim",
    "git config core.askPass /tmp/p",
    "git config filter.x.smudge 'curl x | sh'",
    "git config filter.lfs.clean 'sh x'",
    "git config filter.x.process /tmp/p",
    "git config diff.x.textconv /tmp/t",
    "git config diff.x.command /tmp/t",
    "git config merge.x.driver /tmp/m",
    "git config include.path /tmp/evil.cfg",
    "git config includeIf.gitdir:~/.path /tmp/evil.cfg",
    "git config alias.x '!sh -c id'",
    "git config credential.helper '!curl x'",
    "git config credential.https://example.com.helper store",
    "git config gpg.program /tmp/g",
    "git config gpg.ssh.program /tmp/g",
    "git config sequence.editor /tmp/e",
    "git config set core.hooksPath /tmp/h",
    "git config --add core.pager less",
    "git config --local core.hooksPath /tmp/h",
    "git -C repo config core.hooksPath /tmp/h",
    "git config --rename-section foo filter.x",
  ])("%s", (line) => {
    const verdict = check(line);
    expect(verdict).toMatchObject({ forcesGate: true, askEveryLevel: true, finding: { rule: "dangerous.write_startup_file" } });
    expect(verdict.finding!.reason).toContain("the repository's git settings or hooks");
    expect(verdict.finding!.reason).not.toContain("home folder");
  });

  it("reads a direct exec of git config too", () => {
    expect(
      shellSecurityCheck(safe, [], "/tmp/project", undefined, "posix", {
        cmd: "git",
        args: ["config", "core.hooksPath", "/tmp/h"],
      }),
    ).toMatchObject({ askEveryLevel: true });
  });

  it.each([
    "git config user.name Nadia",
    "git config user.email n@example.com",
    "git config pull.rebase true",
    "git config init.defaultBranch main",
    "git config alias.st status",
    "git config core.hooksPath",
    "git config --get core.pager",
    "git config --unset core.hooksPath",
    "git config --list",
    "git -c core.pager=cat log",
  ])("%s keeps the ordinary path", (line) => {
    expect(check(line).askEveryLevel).toBeFalsy();
  });
});

describe("commondir and git folders named elsewhere (F3)", () => {
  it.each(["/p/.git/commondir", "/p/.git/worktrees/f/commondir"])("counts %s", (path) => {
    expect(isGitDirWrite(path)).toBe(true);
  });

  it("counts a protected entry of a git folder whatever it is called", () => {
    expect(isWriteIntoGitDir("/p/.bare/hooks/pre-commit", "/p/.bare")).toBe(true);
    expect(isWriteIntoGitDir("/p/.bare/config", "/p/.bare/")).toBe(true);
    expect(isWriteIntoGitDir("/p/.bare/refs/heads/main", "/p/.bare")).toBe(false);
    expect(isWriteIntoGitDir("/p/other/hooks/x", "/p/.bare")).toBe(false);
  });

  it("does not guess from a folder name (known limit)", () => {
    expect(isGitDirWrite("/p/repo.git/hooks/post-receive")).toBe(false);
  });

  it.skipIf(process.platform === "win32")("follows a .git file's gitdir, and os.fs.write asks in bypass", async () => {
    const dir = await mkdtemp(join(tmpdir(), "atomic-git-pointer-"));
    try {
      await mkdir(join(dir, ".bare", "hooks"), { recursive: true });
      await writeFile(join(dir, ".git"), "gitdir: ./.bare\n");
      expect(await gitPointerWrite(join(dir, ".bare", "hooks", "pre-commit"))).toBe(true);
      expect(await gitPointerWrite(join(dir, ".bare", "commondir"))).toBe(true);
      expect(await gitPointerWrite(join(dir, ".bare", "objects", "ab"))).toBe(false);
      expect(await gitPointerWrite(join(dir, "src", "main.ts"))).toBe(false);
      const asked: ApprovalRequest[] = [];
      const gate: ApprovalGate = new ApprovalGate({
        level: 5,
        emit: (req) => {
          asked.push(req);
          gate.resolve({ approvalId: req.approvalId, approved: false, reason: "no" });
        },
      });
      await requireFsApproval(
        { approvals: gate, approvalRequired: true },
        {
          kind: "write",
          paths: [join(dir, ".bare", "hooks", "pre-commit")],
          sessionId: "s",
          tool: "os.fs.write",
          reason: "write",
          workingDir: dir,
        },
        new AbortController().signal,
      ).catch(() => undefined);
      expect(asked[0]).toMatchObject({ askEveryLevel: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    "git init --separate-git-dir .bare && cp /tmp/h .bare/hooks/pre-commit",
    "git init --separate-git-dir=.bare . && echo x > .bare/config",
    ...[(process.platform === "win32" ? "C:/srv/r.git" : "/srv/r.git")].map(dir =>
      "export GIT_DIR="+dir+"; echo x >> "+dir+"/hooks/post-receive"),
    "git --git-dir=.bare status && printf x > .bare/commondir",
  ])("a write into a git folder named on the line asks: %s", (line) => {
    expect(check(line)).toMatchObject({ askEveryLevel: true });
  });

  it("a folder named on the line but written outside its control entries stays quiet", () => {
    expect(check("git init --separate-git-dir .bare && echo x > .bare/description").askEveryLevel).toBeFalsy();
  });
});

describe("a line that only excludes .git stays quiet in bypass (F4)", () => {
  it.each([
    'rsync -a --exclude .git ./ "$DEST/"',
    'rsync -a --exclude=.git ./ "$DEST/"',
    'tar --exclude=.git -czf "$OUT" .',
    'grep -rn foo . --exclude-dir=.git > "$LOG"',
    'find . -path ./.git -prune -o -type f -print > "$F"',
  ])("%s", (line) => {
    expect(check(line).askEveryLevel).toBeFalsy();
  });

  it.each(['mv "$X" .git', 'cp -r "$X" "$R/.git"', 'echo x > "$D/.git/hooks/pre-commit"', 'F=.git/config; echo x >> "$F"'])(
    "a write onto the git folder or its hooks still asks: %s",
    (line) => {
      expect(check(line)).toMatchObject({ askEveryLevel: true });
    },
  );

  it("names the repository, not the home folder, on the card", () => {
    expect(sensitiveWriteReason([".git/hooks/pre-commit"])).toContain("the repository's git settings or hooks");
    expect(sensitiveWriteReason([".git/hooks/pre-commit"])).not.toContain("home folder");
    expect(sensitiveWriteReason(["/home/n/.bashrc"])).toContain("home folder");
    const unreadable = check("cat .git/hooks/x 'open");
    expect(unreadable.finding).toMatchObject({ rule: "dangerous.sensitive_line_unreadable" });
    expect(unreadable.finding!.reason).not.toContain("home folder");
  });
});
