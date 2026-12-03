/**
 * May a plain `os.git.push` write this branch while PR autofix is on
 * for the repository (ATO-2516)? A pure decision; the tool wrapper in
 * `src/tools/github/autofix-push-guard.ts` gathers the facts.
 *
 * While autofix is enabled for any PR of a repository, the agent's
 * fixes go through `github.pr.autofix` "push", which only writes the
 * PR's own head branch. A direct push to the default branch (or to the
 * protected names autofix never writes) would step around that guard,
 * so it is refused. When the default branch cannot be learnt at all,
 * the push is refused too (fail closed), but only while autofix is on:
 * with autofix off nothing here applies. Precedent: GitHub's protected
 * default branch, and Qwen Code's `/autofix-pr` guarded push.
 */

import { AUTOFIX_PROTECTED_BRANCHES } from "./pr-autofix-guard.js";
import { parseAutofixKey } from "./pr-autofix-store.js";
import type { AutofixState } from "./pr-autofix-guard.js";

export interface DefaultBranchPushInput {
  /** `owner/name` of the remote the push writes to. */
  repoSlug: string;
  /** The remote branch the push writes. */
  branch: string;
  /** PR numbers of this repository with autofix enabled. */
  autofixPrs: readonly number[];
  /** The default branch, or null when neither GitHub nor `<remote>/HEAD` said. */
  defaultBranch: string | null;
}

export type DefaultBranchRefusal = "default_branch" | "protected_branch" | "default_branch_unknown";

export type DefaultBranchPushDecision =
  | { ok: true }
  | { ok: false; refused: DefaultBranchRefusal; reason: string };

/** The PRs of `slug` whose autofix is enabled (paused still counts), sorted. */
export function enabledAutofixPrs(
  all: Readonly<Record<string, AutofixState>>,
  slug: string,
): number[] {
  const want = slug.toLowerCase();
  const out: number[] = [];
  for (const [key, state] of Object.entries(all)) {
    const parsed = parseAutofixKey(key);
    if (parsed && parsed.slug.toLowerCase() === want && state?.enabled === true) {
      out.push(parsed.number);
    }
  }
  return out.sort((a, b) => a - b);
}

export function decideAutofixDefaultBranchPush(
  input: DefaultBranchPushInput,
): DefaultBranchPushDecision {
  if (input.autofixPrs.length === 0) return { ok: true };
  const { repoSlug: slug, branch } = input;
  const prs = input.autofixPrs.map((n) => `#${n}`).join(", ");
  const first = input.autofixPrs[0]!;
  const way = `Push the fix to the PR's own branch with github.pr.autofix {"action": "push", "number": ${first}}, or ask the user to turn autofix off (github.pr.autofix "disable") before pushing here.`;
  const lead = `refused: autofix is on for ${slug} (${prs})`;
  if (input.defaultBranch !== null && branch === input.defaultBranch) {
    return {
      ok: false,
      refused: "default_branch",
      reason: `${lead}, and ${branch} is the repository's default branch; os.git.push does not write it while autofix is on. ${way}`,
    };
  }
  if (AUTOFIX_PROTECTED_BRANCHES.has(branch)) {
    return {
      ok: false,
      refused: "protected_branch",
      reason: `${lead}, and ${branch} is a protected branch name; os.git.push does not write it while autofix is on. ${way}`,
    };
  }
  if (input.defaultBranch === null) {
    return {
      ok: false,
      refused: "default_branch_unknown",
      reason: `${lead}, and the repository's default branch could not be read (no answer from GitHub, no remote HEAD), so this push to ${branch} cannot be shown to be safe. ${way}`,
    };
  }
  return { ok: true };
}
