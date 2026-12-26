import { realpathSync } from "node:fs";
import { FILTER_CONFIG_ARGS, filterOffArgs } from "./git-filter-off.js";
import { runGitCode, type Git } from "./project-tree-git.js";

// Do not return a raw remote URL to the window. Only public GitHub URL shapes are accepted.
export function githubRepository(remote: string): string | null {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+)\/([\w.-]+)$/i.exec(remote.trim());
  if (!match) return null;
  const name = match[2]!.replace(/\.git$/i,"");
  return name && name !== "." && name !== ".." ? "https://github.com/"+match[1]+"/"+name : null;
}

export async function reviewWorktree(root: string, git: Git = runGitCode) {
  const run = async (args: string[], codes=[0]) => {
    const result = await git(root,args);
    if (result.cut || !codes.includes(result.code)) throw Error("Git review incomplete. Check the working copy and Git output size.");
    return result;
  };
  const top = (await run(["rev-parse","--show-toplevel"])).out.trimEnd();
  if (!top || realpathSync(top) !== realpathSync(root)) throw Error("The worker copy is no longer the root of its checkout.");
  const off = await filterOffArgs(root, async dir => {
    const result = await git(dir,FILTER_CONFIG_ARGS);
    return result.cut ? null : result;
  });
  if (!off.ok) throw Error("Could not check repository filters.");
  const head = async () => (await run(["rev-parse","--verify","HEAD"])).out.trim();
  const sha = await head();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) throw Error("Invalid commit identifier.");
  const status = async () => (await run([...off.args,"status","--porcelain=v1","--no-renames","-z","--untracked-files=all"])).out;
  const before = await status();
  const paths = before.split("\0").filter(Boolean);
  const conflicts = paths.filter(line=>/^(DD|AU|UD|UA|DU|AA|UU) /.test(line)).length;
  const diff = [...off.args,"diff","--no-ext-diff","--no-textconv","--submodule=short","--check"];
  const staged = await run([...diff,"--cached","--"],[0,2]);
  const working = await run([...diff,"--"],[0,2]);
  const diagnostics = (label: string, out: string) => out.split("\n")
    .filter(line=>line && !line.startsWith("+")).slice(0,5).map(line=>label+": "+line);
  const remote = await run(["config","--get","remote.origin.url"],[0,1]);
  if (sha !== await head() || before !== await status()) throw Error("The checkout changed during review. Check again.");
  return {
    sha, repository: githubRepository(remote.out), checkedAt: Date.now(),
    changed:paths.length, conflicts, untracked:paths.filter(line=>line.startsWith("?? ")).length,
    files:paths.slice(0,50), cleanDiff:staged.code===0 && working.code===0 && !conflicts,
    issues:[...diagnostics("Staged",staged.out),...diagnostics("Unstaged",working.out)]
  };
}
