/**
 * The `os.git.push` side of PR autofix (ATO-2516): while autofix is on
 * for a PR in a repository, a plain push to that repository's default
 * branch (or to main / master / trunk / develop) is refused, before the
 * remote-sync check and the approval prompt.
 *
 * Installed by wrapping the registered `os.git.push` on the registry
 * (as `read-scope/confine-reads.ts` wraps the read tools), so the git
 * tool itself stays as it is. The decision is the pure
 * `decideAutofixDefaultBranchPush`; this file only gathers the facts:
 * the remote's GitHub slug, the target branch, the autofix state and
 * the default branch (GitHub when a token exists, else
 * `refs/remotes/<remote>/HEAD`). Nothing here throws past the tool: a
 * fact that cannot be read lets the push through to the tool's own
 * checks, except the default branch while autofix is on, which refuses.
 */

import { compressToolResult, type CompressedToolResult } from "../../compressor/result-compressor.js";
import { isOfflineNetwork } from "../../llm/offline-network.js";
import {
  AutofixStore,
  GithubApi,
  decideAutofixDefaultBranchPush,
  enabledAutofixPrs,
  formatRepoSlug,
  parseGithubRemote,
  resolveGithubToken,
  type GithubRepoRef,
} from "../../github/index.js";
import type { ToolContext, ToolDefinition, ToolRegistry } from "../tool-registry.js";
import { runGit } from "../os/git/git-runner.js";

const TOOL = "os.git.push";

/** One short git read; `exitCode` 0 and `stdout` on success. */
export type GitProbe = (input: {
  repo: string | undefined;
  ctx: ToolContext;
  args: string[];
}) => Promise<{ exitCode: number | null; stdout: string }>;

export interface AutofixPushGuardOptions {
  /** Where autofix state lives. */
  stateDir: () => string;
  /** Test seam; production reads `GITHUB_TOKEN` at call time. */
  resolveToken?: () => string | null;
  /** Test seam; production builds a real client. */
  apiFactory?: (token: string) => Pick<GithubApi, "getRepo">;
  /** Test seam; production reads the network kill switch. */
  isOffline?: () => boolean;
  /** Test seam; production runs git. */
  git?: GitProbe;
}

const defaultGit: GitProbe = async ({ repo, ctx, args }) =>
  runGit({ repo, workingDir: ctx.workingDir, args, signal: ctx.signal, timeoutMs: 5_000, guest: ctx.guest });

/** Definitions this module produced, so a second install does not wrap twice. */
const GUARDED = new WeakSet<ToolDefinition>();

/** Wrap the registered `os.git.push`. Returns whether it was there to wrap. */
export function guardAutofixDefaultBranchPush(
  registry: Pick<ToolRegistry, "has" | "get" | "register">,
  options: AutofixPushGuardOptions,
): boolean {
  if (!registry.has(TOOL)) return false;
  const inner = registry.get(TOOL);
  if (GUARDED.has(inner)) return true;
  const wrapped: ToolDefinition = {
    ...inner,
    async run(args, ctx) {
      let refusal: CompressedToolResult | null = null;
      try {
        refusal = await checkAutofixPush(args, ctx, options);
      } catch {
        refusal = null;
      }
      return refusal ?? inner.run(args, ctx);
    },
  };
  GUARDED.add(wrapped);
  registry.register(wrapped);
  return true;
}

function plainName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // `refs/heads/main` pushes main just the same.
  const name = raw.trim().replace(/^refs\/heads\//, "");
  return name.length > 0 && !name.startsWith("-") ? name : null;
}

async function readLine(git: GitProbe, repo: string | undefined, ctx: ToolContext, args: string[]): Promise<string | null> {
  try {
    const res = await git({ repo, ctx, args });
    const out = res.stdout.trim();
    return res.exitCode === 0 && out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

async function readDefaultBranch(
  ref: GithubRepoRef,
  remote: string,
  repo: string | undefined,
  ctx: ToolContext,
  options: AutofixPushGuardOptions,
  git: GitProbe,
): Promise<string | null> {
  const offline = (options.isOffline ?? (() => isOfflineNetwork()))();
  const token = offline ? null : (options.resolveToken ?? (() => resolveGithubToken()))();
  if (token) {
    try {
      const api = (options.apiFactory ?? ((t: string) => new GithubApi({ token: t })))(token);
      const name = (await api.getRepo(ref.owner, ref.repo)).defaultBranch;
      if (name.length > 0) return name;
    } catch {
      // Fall back to what the last fetch recorded.
    }
  }
  const head = await readLine(git, repo, ctx, ["symbolic-ref", "--short", "-q", `refs/remotes/${remote}/HEAD`]);
  if (head === null) return null;
  return head.startsWith(`${remote}/`) ? head.slice(remote.length + 1) : head;
}

/** The refusal result, or null to let the push go on to the tool. */
export async function checkAutofixPush(
  args: Record<string, unknown>,
  ctx: ToolContext,
  options: AutofixPushGuardOptions,
): Promise<CompressedToolResult | null> {
  const git = options.git ?? defaultGit;
  const repo = typeof args.repo === "string" && args.repo.trim() ? args.repo : undefined;
  // The same default as the tool: anything but a non-blank string means origin.
  const remote = typeof args.remote === "string" && args.remote.trim() ? plainName(args.remote) : "origin";
  // A malformed name is the tool's to reject, with its own message.
  if (remote === null) return null;
  const url = await readLine(git, repo, ctx, ["remote", "get-url", "--push", remote]);
  const ref = url === null ? null : parseGithubRemote(url);
  if (ref === null) return null;
  const slug = formatRepoSlug(ref);
  let autofixPrs: number[];
  try {
    autofixPrs = enabledAutofixPrs(await new AutofixStore(options.stateDir()).all(), slug);
  } catch {
    return null;
  }
  if (autofixPrs.length === 0) return null;
  const branch =
    args.branch === undefined || args.branch === null
      ? await readLine(git, repo, ctx, ["symbolic-ref", "--short", "-q", "HEAD"])
      : plainName(args.branch);
  // A detached HEAD or a bad name: the tool refuses that itself.
  if (branch === null) return null;
  const defaultBranch = await readDefaultBranch(ref, remote, repo, ctx, options, git);
  const decision = decideAutofixDefaultBranchPush({ repoSlug: slug, branch, autofixPrs, defaultBranch });
  if (decision.ok) return null;
  return compressToolResult({
    tool: TOOL,
    status: "error",
    output: decision.reason,
    details: { refused: decision.refused, repo: slug, remote, branch, defaultBranch, autofixPrs },
  });
}
