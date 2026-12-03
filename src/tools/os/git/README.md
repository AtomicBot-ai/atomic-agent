# Git tools and remote credentials

Status: current
Owner: src/tools/os/git/

Git read and remote-mutation operations have different resource/approval classes. Preserve subprocess argument handling, host/path validation, credential headers and scope of destructive operations. Credentials must not persist in remote URLs or tool summaries.

A repository's own `.git/config` can name programs git starts by itself. Every call goes through [git-runner.ts](git-runner.ts) with the prefix from [git-safe-prefix.ts](git-safe-prefix.ts) (ATO-2806, the same list the `@diff` / `@git` mentions and the desktop use): no fsmonitor, no signature check (`gpg.program`), no `ext::` helper, no submodule diff, and `core.hooksPath` pointed at nothing, approved writes included: add, commit, checkout, pull and fetch never run the repository's hooks (ATO-3447; husky / lint-staged checks do not run on an agent commit, Git LFS still checks files out through its filter). Only push (Git LFS uploads from `pre-push`) and clone (the operator's own template hooks) keep them. `diff` and `show` pass `--no-ext-diff --no-textconv --submodule=short`, `blame` `--no-textconv` (ATO-3443). Calls that compare working-tree files (`status`, `diff`, the commit preview) read the repo's filters first and turn them off, real Git LFS excepted ([git-filter-off.ts](git-filter-off.ts), ATO-3445); a filter that cannot be turned off fails the call. Attack tests: [git-hostile-config.test.ts](git-hostile-config.test.ts).

A model-supplied revision, range, remote, branch or URL that starts with `-` is refused before git runs ([git-arg-guard.ts](git-arg-guard.ts)); paths always go after `--`. Git would otherwise read the value as an option, such as `--output=<file>` on a read-only `show`.

For a channel guest, `show` and `diff` append exclude pathspecs for `.env` files and credential folders and peel each revision to a commit ([git-guest-pathspec.ts](git-guest-pathspec.ts)), so a whole-commit patch or a blob id cannot print a secret; owner calls are unchanged.

Read [tool instructions](../../AGENTS.md), [Git API helpers](../../../github/README.md), [git registry](index.ts), and adjacent git tests. Remote fetch/pull/push/clone behavior must be checked separately from read-only status/diff/log.
