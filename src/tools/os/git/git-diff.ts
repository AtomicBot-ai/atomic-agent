import { compressToolResult } from "../../../compressor/result-compressor.js";
import type { ToolDefinition } from "../../tool-registry.js";
import { refuseOptionLike } from "./git-arg-guard.js";
import { GUEST_SECRET_EXCLUDES, guestCommitRevision } from "./git-guest-pathspec.js";
import { requireGitSuccess, runGit } from "./git-runner.js";
import { SAFE_DIFF_FLAGS } from "./git-safe-prefix.js";

export const osGitDiffTool: ToolDefinition = {
  name: "os.git.diff",
  description:
    "Show a unified diff. Args (all optional): revisionRange (e.g. 'HEAD~3..HEAD' or single 'HEAD~1'), staged (bool — --cached), paths (array of path filters), context (lines of context, default 3). Read-only.",
  readonly: true,
  async run(rawArgs, ctx) {
    const repo = typeof rawArgs.repo === "string" ? rawArgs.repo : undefined;
    const revisionRange =
      typeof rawArgs.revisionRange === "string" &&
      rawArgs.revisionRange.length > 0
        ? rawArgs.revisionRange
        : undefined;
    refuseOptionLike("os.git.diff", "revisionRange", revisionRange);
    const staged = rawArgs.staged === true;
    const context = parseContext(rawArgs.context, 3);
    const paths = parsePaths(rawArgs.paths);

    // No external diff, textconv or submodule diff from the repo's config
    // (ATO-3443); SAFE_DIFF_FLAGS carries the guest's `--submodule=short`.
    const args: string[] = ["diff", `--unified=${context}`, ...SAFE_DIFF_FLAGS];
    if (staged) args.push("--cached");
    // A guest's diff leaves out `.env` and credential files, and a
    // guest's range must name commits (ATO-2732, git-guest-pathspec.ts).
    const guest = ctx.guest === true;
    if (revisionRange) args.push(guest ? guestCommitRevision(revisionRange) : revisionRange);
    if (paths.length > 0 || guest) {
      args.push("--");
      args.push(...paths);
      if (guest) args.push(...GUEST_SECRET_EXCLUDES);
    }

    const result = await runGit({
      repo,
      workingDir: ctx.workingDir,
      guest: ctx.guest,
      args,
      signal: ctx.signal,
      timeoutMs: 30_000,
      maxOutputBytes: 2 * 1024 * 1024,
      // The working tree is compared: the repo's clean filters stay off (ATO-3445).
      filtersOff: true,
    });
    requireGitSuccess("os.git.diff", result);

    const stats = countAddRemove(result.stdout);
    const empty = result.stdout.trim().length === 0;

    return compressToolResult(
      {
        tool: "os.git.diff",
        status: "ok",
        output: empty ? "(no diff)" : result.stdout,
        details: {
          empty,
          added: stats.added,
          removed: stats.removed,
          truncated: result.truncated,
          repoRoot: result.repoRoot,
          revisionRange: revisionRange ?? null,
          staged,
          paths,
        },
      },
      { maxSummaryLength: 64 * 1024, maxTailLines: 4000 },
    );
  },
};

function parseContext(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
    throw new Error("os.git.diff: `context` must be a non-negative number");
  }
  return Math.floor(raw);
}

function parsePaths(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("os.git.diff: `paths` must be an array of strings");
  }
  const out: string[] = [];
  for (const p of raw) {
    if (typeof p !== "string" || p.length === 0) {
      throw new Error("os.git.diff: `paths` entries must be non-empty strings");
    }
    out.push(p);
  }
  return out;
}

function countAddRemove(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}
