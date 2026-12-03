import { describe, expect, it } from "vitest";
import {
  decideAutofixDefaultBranchPush,
  enabledAutofixPrs,
} from "./autofix-default-branch.js";
import { enableAutofix, type AutofixState } from "./pr-autofix-guard.js";

const now = new Date("2026-12-01T10:00:00Z");
const on = enableAutofix("feat/x", 3, now);
const off: AutofixState = { ...on, enabled: false };

describe("enabledAutofixPrs", () => {
  it("lists only enabled PRs of the one repository, case-insensitively", () => {
    const all = {
      "acme/widgets#42": on,
      "acme/widgets#7": { ...on, paused: true },
      "acme/widgets#9": off,
      "acme/other#1": on,
      "garbage": on,
    };
    expect(enabledAutofixPrs(all, "Acme/Widgets")).toEqual([7, 42]);
    expect(enabledAutofixPrs(all, "acme/none")).toEqual([]);
  });
});

describe("decideAutofixDefaultBranchPush", () => {
  const base = { repoSlug: "acme/widgets", autofixPrs: [42], defaultBranch: "release" };

  it("lets every push through while autofix is off for the repository", () => {
    for (const branch of ["release", "main", "feat/x"]) {
      expect(decideAutofixDefaultBranchPush({ ...base, branch, autofixPrs: [] })).toEqual({ ok: true });
    }
    expect(
      decideAutofixDefaultBranchPush({ ...base, branch: "main", autofixPrs: [], defaultBranch: null }),
    ).toEqual({ ok: true });
  });

  it("refuses the default branch while autofix is on and names the PR push instead", () => {
    const d = decideAutofixDefaultBranchPush({ ...base, branch: "release" });
    expect(d.ok).toBe(false);
    if (d.ok) return;
    expect(d.refused).toBe("default_branch");
    expect(d.reason).toContain("autofix is on for acme/widgets (#42)");
    expect(d.reason).toContain('github.pr.autofix {"action": "push", "number": 42}');
    expect(d.reason).toContain('"disable"');
  });

  it("refuses the protected names even when they are not the default", () => {
    for (const branch of ["main", "master", "trunk", "develop"]) {
      const d = decideAutofixDefaultBranchPush({ ...base, branch });
      expect(d).toMatchObject({ ok: false, refused: "protected_branch" });
    }
  });

  it("lets a feature branch through when the default branch is known", () => {
    expect(decideAutofixDefaultBranchPush({ ...base, branch: "feat/x" })).toEqual({ ok: true });
  });

  it("fails closed when the default branch is unknown and autofix is on", () => {
    const d = decideAutofixDefaultBranchPush({ ...base, branch: "feat/x", defaultBranch: null });
    expect(d).toMatchObject({ ok: false, refused: "default_branch_unknown" });
  });
});
