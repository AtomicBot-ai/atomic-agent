import { compressToolResult } from "../../../compressor/result-compressor.js";
import type { ToolDefinition } from "../../tool-registry.js";
import type { FsDangerousToolOptions } from "../fs/fs-require-approval.js";
import { buildGitErrorResult, describeGitFailure } from "./git-error-result.js";
import { requireGitMutationApproval } from "./git-mutation-approval.js";
import { confirmRepoPrograms } from "./git-repo-programs.js";
import { resolveGitToplevel } from "./git-repo-probe.js";
import { requireGitSuccess, runGit } from "./git-runner.js";

/**
 * Switch branches, optionally creating one first.
 *
 * A checkout rewrites the working tree, so it goes through the gate
 * like a shell command would — a model that "just switches to main"
 * on top of uncommitted work is exactly the kind of thing the
 * operator wants to see coming. Git itself refuses to discard local
 * changes (no `--force` is ever passed), so the worst case is a
 * refusal, never lost work.
 */
export function buildOsGitCheckoutTool(
  options: FsDangerousToolOptions,
): ToolDefinition {
  return {
    name: "os.git.checkout",
    description:
      "Switch to a branch, or create one and switch to it. Args: `branch` (required), `create` (default false — create the branch first), `startPoint` (commit-ish the new branch starts from; default HEAD), `repo` (optional path). May require approval.",
    readonly: false,
    async run(rawArgs, ctx) {
      const repo = typeof rawArgs.repo === "string" ? rawArgs.repo : undefined;
      const branch = requireBranchName(rawArgs.branch, "os.git.checkout");
      const create = rawArgs.create === true;
      const startPoint =
        typeof rawArgs.startPoint === "string" && rawArgs.startPoint.trim()
          ? requireRevision(rawArgs.startPoint, "os.git.checkout", "startPoint")
          : undefined;
      if (startPoint && !create) {
        throw new Error(
          "os.git.checkout: `startPoint` only makes sense with `create: true`",
        );
      }
      const args = create
        ? ["checkout", "-b", branch, ...(startPoint ? [startPoint] : [])]
        : ["checkout", branch];

      const toplevel = await resolveGitToplevel({
        repo,
        workingDir: ctx.workingDir,
        signal: ctx.signal,
      });
      if (!toplevel.ok)
        return buildGitErrorResult(
          "os.git.checkout",
          `os.git.checkout: ${toplevel.message}`,
        );

      // A checkout is a write to the whole repository — including, in a
      // repository that happens to hold the agent's own config, the
      // trust surface itself. The funnel categorises it against the
      // repo root and escalates to `trust_config` in that case.
      await requireGitMutationApproval(
        options,
        {
          sessionId: ctx.sessionId,
          tool: "os.git.checkout",
          repoRoot: toplevel.root,
          reason: create
            ? `create branch ${branch}${startPoint ? ` from ${startPoint}` : ""} and switch to it in ${toplevel.root}`
            : `switch to branch ${branch} in ${toplevel.root}`,
          preview: `git ${args.join(" ")}`,
          workingDir: ctx.workingDir,
          trustConfigPaths: options.trustConfigPaths,
        },
        ctx.signal,
      );

      // The repo's own smudge filters run on checkout: named in a second approval.
      const filters = await confirmRepoPrograms({
        tool: "os.git.checkout",
        probe: { repo, workingDir: ctx.workingDir, signal: ctx.signal },
        kinds: ["filters"],
        ask: (reason, preview) =>
          requireGitMutationApproval(
            options,
            {
              sessionId: ctx.sessionId,
              tool: "os.git.checkout",
              repoRoot: toplevel.root,
              reason,
              preview,
              workingDir: ctx.workingDir,
              trustConfigPaths: options.trustConfigPaths,
            },
            ctx.signal,
          ),
      });
      if (filters !== null) return filters;

      const result = await runGit({
        repo,
        workingDir: ctx.workingDir,
        args,
        signal: ctx.signal,
        // No repository hooks (ATO-3447): a cloned repo's post-checkout does not run.
      });
      // A failed checkout is the case `git-error-result.ts` exists for:
      // "a write verb fails for reasons the model must reason about and
      // recover from … so those come back as a `status: "error"` result
      // whose output carries git's own words, not as an exception that
      // ends the step". This verb was still throwing, so its failure
      // went through the generic tool-error path on the compressor's
      // bare 400-char default — measured in the field at 399 characters,
      // cut mid-path, with `Please commit your changes or stash them
      // before you switch branches.` gone. That sentence is the whole
      // content of the failure.
      //
      // A timeout still throws: nothing came back to reason about.
      if (result.timedOut) requireGitSuccess("os.git.checkout", result);
      if (result.exitCode !== 0) {
        return buildGitErrorResult(
          "os.git.checkout",
          describeGitFailure(result),
          { branch, created: create, repoRoot: result.repoRoot },
        );
      }
      const output =
        result.stderr.trim() || result.stdout.trim() || `switched to ${branch}`;
      return compressToolResult({
        tool: "os.git.checkout",
        status: "ok",
        output,
        details: {
          branch,
          created: create,
          startPoint: startPoint ?? null,
          repoRoot: result.repoRoot,
        },
      });
    },
  };
}

/**
 * A branch name that could be mistaken for a flag (`-b`, `--orphan`)
 * would change what the command does; git's own ref rules reject the
 * rest. Checked here so the refusal names the tool, not a git usage
 * screen.
 */
export function requireBranchName(raw: unknown, tool: string): string {
  return requireRevision(raw, tool, "branch");
}

/**
 * Same rule for any commit-ish the model hands git as a positional:
 * git permutes options after positionals, so a `startPoint` of
 * `--force` would turn `checkout -b x --force` into a working-tree
 * reset. Rejected here, by name, before git sees it.
 */
export function requireRevision(
  raw: unknown,
  tool: string,
  field: string,
): string {
  const branch = checkRef(raw, tool, field);
  return branch;
}

function checkRef(raw: unknown, tool: string, field: string): string {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error(`${tool}: \`${field}\` must be a non-empty string`);
  }
  const branch = raw.trim();
  if (branch.startsWith("-")) {
    throw new Error(`${tool}: \`${field}\` must not start with '-'`);
  }
  if (/\s/.test(branch)) {
    throw new Error(`${tool}: \`${field}\` must not contain whitespace`);
  }
  return branch;
}
