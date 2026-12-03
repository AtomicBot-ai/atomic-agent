import { describe, expect, it } from "vitest";
import { gitSafePrefix, SAFE_DIFF_FLAGS } from "./git-safe-prefix.js";

describe("gitSafePrefix (ATO-2806)", () => {
  it("turns off fsmonitor, hooks, signature checks, ext:: and submodule diffs", () => {
    expect(gitSafePrefix("darwin")).toEqual([
      "--no-pager", "--no-optional-locks",
      "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
      "-c", "core.hooksPath=/dev/null", "-c", "log.showSignature=false",
      "-c", "protocol.ext.allow=never", "-c", "diff.submodule=short",
    ]);
    expect(gitSafePrefix("win32")).toContain("core.hooksPath=NUL");
  });

  it("keeps the repo's hooks only when an approved write asks for them", () => {
    const prefix = gitSafePrefix("darwin", { allowRepoHooks: true });
    expect(prefix.some((a) => a.startsWith("core.hooksPath="))).toBe(false);
    expect(prefix).toContain("core.fsmonitor=false");
  });

  it("diff flags stop external diff, textconv and submodule diffs", () => {
    expect(SAFE_DIFF_FLAGS).toEqual(["--no-ext-diff", "--no-textconv", "--submodule=short"]);
  });
});
