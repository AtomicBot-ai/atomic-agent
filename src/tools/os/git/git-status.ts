import { compressToolResult } from "../../../compressor/result-compressor.js";
import { listingResultCaps } from "../../../compressor/listing-caps.js";
import type { ToolDefinition } from "../../tool-registry.js";
import { requireGitSuccess, runGit } from "./git-runner.js";

/**
 * Each status entry corresponds to one path reported by
 * `git status --porcelain=v1 -z`. Codes are standard git:
 * ' ' = unmodified, M = modified, A = added, D = deleted, R = renamed,
 * C = copied, U = updated-but-unmerged, ? = untracked.
 */
export interface GitStatusEntry {
  path: string;
  indexStatus: string;
  workingStatus: string;
  renamedFrom?: string;
}

/**
 * Estimated width of one rendered path line: two status codes, a
 * space, the path, and an optional `  (from <orig>)`. Paths are not
 * clamped, so this is an estimate, not a ceiling.
 */
const PATH_CHARS = 280;

export const osGitStatusTool: ToolDefinition = {
  name: "os.git.status",
  description:
    "Show working-tree status (porcelain). Returns a structured list of changed/untracked paths plus the current branch. Read-only.",
  readonly: true,
  async run(rawArgs, ctx) {
    const repo = typeof rawArgs.repo === "string" ? rawArgs.repo : undefined;
    // --porcelain=v1 -z → stable machine-readable format; NUL-delimited so
    // paths with spaces or newlines parse unambiguously.
    const [statusResult, branchResult] = await Promise.all([
      runGit({
        repo,
        workingDir: ctx.workingDir,
        guest: ctx.guest,
        args: ["status", "--porcelain=v1", "-z", "--branch"],
        signal: ctx.signal,
        // Compares working-tree files: the repo's clean filters stay off (ATO-3445).
        filtersOff: true,
      }),
      runGit({
        repo,
        workingDir: ctx.workingDir,
        guest: ctx.guest,
        // `symbolic-ref --short HEAD` works even on a repo without any
        // commits yet (detached vs not doesn't matter here — we just
        // want whatever HEAD currently points at, or "(detached)").
        args: ["symbolic-ref", "--short", "-q", "HEAD"],
        signal: ctx.signal,
        timeoutMs: 5_000,
      }),
    ]);
    requireGitSuccess("os.git.status", statusResult);
    // symbolic-ref returns non-zero on detached HEAD; that's expected,
    // so fall back to a short commit hash instead of throwing.
    const { entries, branchInfo } = parsePorcelain(statusResult.stdout);
    let branch = branchResult.stdout.trim();
    if (!branch) {
      const headHash = await runGit({
        repo,
        workingDir: ctx.workingDir,
        guest: ctx.guest,
        args: ["rev-parse", "--short", "HEAD"],
        signal: ctx.signal,
        timeoutMs: 5_000,
      });
      branch =
        headHash.exitCode === 0
          ? `(detached ${headHash.stdout.trim()})`
          : "(unborn)";
    }

    const human = formatHuman(branch, branchInfo, entries);
    return compressToolResult(
      {
        tool: "os.git.status",
        status: "ok",
        output: human,
        details: {
          branch,
          branchInfo,
          entries,
          clean: entries.length === 0,
          repoRoot: statusResult.repoRoot,
        },
      },
      // `# branch: …` is line 1, so the default 12-line tail drops the
      // branch header first and then the earliest paths. The tool has
      // no `limit` of its own — the row count is whatever git reported
      // — so budget the rows we are about to print at PATH_CHARS each.
      // ~14 dirty paths fit the shared ceiling; past that the header
      // and the first paths survive, which is the right end of a
      // status.
      listingResultCaps(entries.length, PATH_CHARS),
    );
  },
};

/**
 * Parse `git status --porcelain=v1 -z` output.
 *
 * Format:
 *   XY<SP><path>[<NUL><origPath>]<NUL>
 * where XY are two status codes (index + working tree). When the status
 * is `R` (rename) or `C` (copy), the ORIG path is emitted as a separate
 * NUL-delimited token right after the new path.
 *
 * The very first record may be `## <branch>...` pseudo-header when
 * `--branch` is passed — we extract that into branchInfo.
 */
export function parsePorcelain(stdout: string): {
  entries: GitStatusEntry[];
  branchInfo: string | null;
} {
  if (!stdout) return { entries: [], branchInfo: null };
  const records = stdout.split("\0");
  const entries: GitStatusEntry[] = [];
  let branchInfo: string | null = null;
  let i = 0;
  while (i < records.length) {
    const rec = records[i];
    if (rec === undefined || rec === "") {
      i++;
      continue;
    }
    if (rec.startsWith("## ")) {
      branchInfo = rec.slice(3);
      i++;
      continue;
    }
    const indexStatus = rec.charAt(0);
    const workingStatus = rec.charAt(1);
    const path = rec.slice(3);
    const entry: GitStatusEntry = { path, indexStatus, workingStatus };
    // Rename/copy: next token is the original path.
    if (indexStatus === "R" || indexStatus === "C") {
      const orig = records[i + 1];
      if (orig !== undefined) {
        entry.renamedFrom = orig;
        i += 2;
      } else {
        i++;
      }
    } else {
      i++;
    }
    entries.push(entry);
  }
  return { entries, branchInfo };
}

function formatHuman(
  branch: string,
  branchInfo: string | null,
  entries: readonly GitStatusEntry[],
): string {
  const lines: string[] = [];
  lines.push(`# branch: ${branch}${branchInfo ? ` (${branchInfo})` : ""}`);
  if (entries.length === 0) {
    lines.push("(working tree clean)");
    return lines.join("\n");
  }
  for (const e of entries) {
    const mark = `${e.indexStatus || " "}${e.workingStatus || " "}`;
    const rename = e.renamedFrom ? `  (from ${e.renamedFrom})` : "";
    lines.push(`${mark} ${e.path}${rename}`);
  }
  return lines.join("\n");
}
