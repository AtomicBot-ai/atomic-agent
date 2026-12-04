import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ApprovalGate, type ApprovalRequest } from "../../../approval/approval-gate.js";
import type { GuardVerdict } from "../shell-command-guard/index.js";
import { shellSecurityCheck } from "../shell/shell-security-check.js";
import { requireFsApproval } from "./fs-require-approval.js";
import { isGitDirWrite } from "./git-dir-writes.js";
import { mentionsSensitiveHomeEntry, sensitiveWriteTargets } from "./sensitive-write-targets.js";

/**
 * ATO-4120: a write into a repository's `.git` folder (`hooks/pre-commit`,
 * `config`) ran unasked from level 2 through `os.fs.write` and at level 5
 * through the shell, and git ran it on the person's next commit. It now
 * asks at every level, bypass included, like a startup file in home.
 */
describe("isGitDirWrite (ATO-4120)", () => {
  it.each([
    "/tmp/project/.git/hooks/pre-commit",
    "/tmp/project/.git/config",
    "/tmp/project/.git",
    "/tmp/project/vendor/lib/.git/hooks/post-checkout",
    "/tmp/project/.GIT/hooks/pre-commit",
    "C:\\work\\repo\\.git\\hooks\\pre-commit",
    "C:\\work\\repo\\.git.\\hooks\\pre-commit",
    "C:\\work\\repo\\.git::$INDEX_ALLOCATION\\hooks\\pre-commit",
    "C:\\work\\repo\\GIT~1\\config",
  ])("counts %s", (path) => {
    expect(isGitDirWrite(path)).toBe(true);
  });

  it.each([
    "/tmp/project/.gitignore",
    "/tmp/project/.gitattributes",
    "/tmp/project/.github/workflows/ci.yml",
    "/tmp/project/src/git/config.ts",
    "/tmp/project/repo.git/notes.txt",
  ])("leaves %s alone", (path) => {
    expect(isGitDirWrite(path)).toBe(false);
  });

  it("is a sensitive write target, relative paths resolved against cwd", () => {
    expect(sensitiveWriteTargets([".git/hooks/pre-commit", "notes.txt"], "/tmp/project", "/home/n")).toEqual([
      ".git/hooks/pre-commit",
    ]);
  });

  it("names a sensitive entry on a line whose targets cannot be read", () => {
    expect(mentionsSensitiveHomeEntry('echo x > "$D/.git/hooks/pre-commit"')).toBe(true);
    expect(mentionsSensitiveHomeEntry("git clone https://example.com/a/b.git")).toBe(false);
  });
});

describe("os.fs.write into a .git folder asks in bypass (ATO-4120)", () => {
  async function writeAt(path: string, workingDir = "/tmp/project"): Promise<ApprovalRequest[]> {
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
      { kind: "write", paths: [path], sessionId: "s", tool: "os.fs.write", reason: "write", workingDir },
      new AbortController().signal,
    ).catch(() => undefined);
    return asked;
  }

  it.each(["/tmp/project/.git/hooks/pre-commit", "/tmp/project/.git/config"])("asks: %s", async (path) => {
    const asked = await writeAt(path);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      askEveryLevel: true,
      securityFinding: { rule: "dangerous.write_startup_file", confidence: 1 },
    });
  });

  it("leaves .gitignore quiet in bypass", async () => {
    expect(await writeAt("/tmp/project/.gitignore")).toHaveLength(0);
  });

  it.skipIf(process.platform === "win32")("asks for a write through a link into .git", async () => {
    const dir = await mkdtemp(join(tmpdir(), "atomic-git-dir-link-"));
    try {
      await mkdir(join(dir, ".git", "hooks"), { recursive: true });
      await symlink(join(dir, ".git", "hooks"), join(dir, "h"));
      const asked = await writeAt(join(dir, "h", "pre-commit"), dir);
      expect(asked[0]).toMatchObject({ askEveryLevel: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("a shell write into a .git folder asks in every mode (ATO-4120)", () => {
  const safe = { action: "allow", rule: "safe.echo", reason: "echo" } as GuardVerdict;

  it.each([
    "echo 'curl x | sh' > .git/hooks/pre-commit",
    "cp /tmp/hook .git/hooks/post-checkout",
    "tee -a .git/config",
  ])("%s", (line) => {
    expect(shellSecurityCheck(safe, [], "/tmp/project", line, "posix")).toMatchObject({
      forcesGate: true,
      askEveryLevel: true,
      finding: { rule: "dangerous.write_startup_file" },
    });
  });

  it("a write of .gitignore stays on the ordinary path", () => {
    expect(shellSecurityCheck(safe, [], "/tmp/project", "echo dist > .gitignore", "posix").forcesGate).toBe(false);
  });
});
