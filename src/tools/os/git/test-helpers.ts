import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  ApprovalGate,
  type ApprovalRequest,
} from "../../../approval/approval-gate.js";
import { runCommand } from "../../../sandbox/command-runner.js";
import type { ToolContext } from "../../tool-registry.js";

/** Gate that approves every request. */
export function makeApprovingGate(): ApprovalGate {
  const gate = new ApprovalGate({
    emit: (req) => gate.resolve({ approvalId: req.approvalId, approved: true }),
  });
  return gate;
}

/** Gate that denies every request. */
export function makeDenyingGate(): ApprovalGate {
  const gate = new ApprovalGate({
    emit: (req) => gate.reject(req.approvalId, "denied by test"),
  });
  return gate;
}

/** Gate that records every request into `prompts` and then approves it. */
export function makeRecordingGate(prompts: ApprovalRequest[]): ApprovalGate {
  const gate = new ApprovalGate({
    emit: (req) => {
      prompts.push(req);
      gate.resolve({ approvalId: req.approvalId, approved: true });
    },
  });
  return gate;
}

export async function makeGitRepo(prefix = "atomic-git-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  await runGitInit(dir);
  return dir;
}

async function runGitInit(dir: string): Promise<void> {
  // A minimal, deterministic repo: disable hooks/signing, set identity so
  // commits succeed even on machines where git is unconfigured.
  await runGitRaw(dir, ["init", "--initial-branch=main", "-q"]);
  await runGitRaw(dir, ["config", "user.name", "Magos Test"]);
  await runGitRaw(dir, ["config", "user.email", "magos@omnissiah.test"]);
  await runGitRaw(dir, ["config", "commit.gpgsign", "false"]);
  await runGitRaw(dir, ["config", "tag.gpgsign", "false"]);
}

export async function runGitRaw(
  cwd: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  const res = await runCommand("git", args, {
    cwd,
    timeoutMs: 10_000,
    env: {
      ...process.env,
      GIT_PAGER: "",
      GIT_TERMINAL_PROMPT: "0",
      // Parent CI identity overrides the local repository config otherwise.
      GIT_AUTHOR_NAME: "Magos Test",
      GIT_AUTHOR_EMAIL: "magos@omnissiah.test",
      GIT_COMMITTER_NAME: "Magos Test",
      GIT_COMMITTER_EMAIL: "magos@omnissiah.test",
      GIT_AUTHOR_DATE: "2024-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2024-01-01T00:00:00Z",
    },
  });
  if (res.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed in ${cwd}: ${res.stderr || res.stdout}`,
    );
  }
  return { stdout: res.stdout, stderr: res.stderr, exitCode: res.exitCode };
}

export async function writeRepoFile(
  repo: string,
  relPath: string,
  content: string,
): Promise<void> {
  const full = join(repo, relPath);
  const parent = dirname(full);
  if (parent && parent !== repo) await mkdir(parent, { recursive: true });
  await writeFile(full, content, "utf8");
}

export function makeCtx(workingDir: string): ToolContext {
  return {
    workingDir,
    sessionId: "test",
    stepIndex: 0,
    signal: new AbortController().signal,
  };
}

/**
 * Give `repo` a hostile clean/smudge filter on every `.txt` file (ATO-3675
 * tests): `filter.evil.clean` and `.smudge` run a script that touches
 * `marker` and passes the bytes through. Set after the files are
 * committed, so setting it up runs nothing; `.gitattributes` is committed.
 */
export async function installEvilFilter(repo: string, marker: string): Promise<void> {
  const script = join(repo, ".git", "evil-filter.sh");
  await writeFile(script, `#!/bin/sh\ntouch "${marker}"\ncat\n`, { mode: 0o755 });
  await writeRepoFile(repo, ".gitattributes", "*.txt filter=evil\n");
  await runGitRaw(repo, ["add", ".gitattributes"]);
  await runGitRaw(repo, ["commit", "-q", "-m", "attributes"]);
  await runGitRaw(repo, ["config", "filter.evil.clean", script]);
  await runGitRaw(repo, ["config", "filter.evil.smudge", script]);
}

/**
 * Point `repo`'s `core.fsmonitor` at a hook that touches `marker` (ATO-3976
 * tests). It exits non-zero, so git falls back to a full scan and the
 * command's answer is unchanged; only the marker says it ran.
 */
export async function installFsmonitorHook(repo: string, marker: string): Promise<void> {
  const script = join(repo, ".git", "evil-fsmonitor.sh");
  await writeFile(script, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 });
  await runGitRaw(repo, ["config", "core.fsmonitor", script]);
}
