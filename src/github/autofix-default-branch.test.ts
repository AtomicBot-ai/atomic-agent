import { describe, expect, it } from "vitest";
import {
  autofixEnabledSlugs,
  couldBeGithubRemoteUrl,
  decideAutofixDefaultBranchPush,
  decideUnrecognisedRemotePush,
  enabledAutofixPrs,
  pushRefspecNames,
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

describe("pushRefspecNames (review round 1)", () => {
  it("reads both sides of a refspec the way git does", () => {
    expect(pushRefspecNames("heads/main")).toEqual(["main"]);
    expect(pushRefspecNames("refs/heads/main")).toEqual(["main"]);
    expect(pushRefspecNames("refs/heads/heads/main")).toEqual(["main"]);
    expect(pushRefspecNames("main:main")).toEqual(["main"]);
    expect(pushRefspecNames("HEAD:main")).toEqual(["HEAD", "main"]);
    expect(pushRefspecNames("+feat/x:refs/heads/main")).toEqual(["feat/x", "main"]);
    expect(pushRefspecNames(":main")).toEqual(["main"]);
    expect(pushRefspecNames("feat/heads/x")).toEqual(["feat/heads/x"]);
  });
});

describe("decideUnrecognisedRemotePush (review round 1)", () => {
  const base = { url: "git@gh-work:acme/widgets.git", autofixSlugs: ["acme/widgets"], remoteHead: "release" };

  it("refuses a protected name or the remote's HEAD on a host alias", () => {
    expect(decideUnrecognisedRemotePush({ ...base, branches: ["main"] })).toMatchObject({ ok: false, refused: "unrecognised_remote" });
    expect(decideUnrecognisedRemotePush({ ...base, branches: ["feat/x", "release"] })).toMatchObject({ ok: false });
    expect(decideUnrecognisedRemotePush({ ...base, remoteHead: null, branches: ["master"] })).toMatchObject({ ok: false });
  });

  it("with no recorded HEAD refuses only the protected names, not every branch (review round 2)", () => {
    expect(decideUnrecognisedRemotePush({ ...base, remoteHead: null, branches: ["feat/x"] })).toEqual({ ok: true });
  });

  it("lets a URL of another host through, main included (review round 2)", () => {
    for (const url of ["https://gitlab.com/acme/widgets.git", "git@git.example.com:acme/widgets.git", "ssh://git@10.0.0.5/acme/widgets.git"]) {
      expect(decideUnrecognisedRemotePush({ ...base, url, remoteHead: null, branches: ["main"] }), url).toEqual({ ok: true });
    }
  });

  it("lets a feature branch through, and everything through with autofix off everywhere", () => {
    expect(decideUnrecognisedRemotePush({ ...base, branches: ["feat/x"] })).toEqual({ ok: true });
    expect(decideUnrecognisedRemotePush({ ...base, autofixSlugs: [], remoteHead: null, branches: ["main"] })).toEqual({ ok: true });
  });
});

describe("autofixEnabledSlugs", () => {
  it("lists each repository with an enabled PR once", () => {
    expect(autofixEnabledSlugs({ "acme/widgets#1": on, "acme/widgets#2": on, "acme/off#3": off, junk: on })).toEqual(["acme/widgets"]);
  });
});

describe("couldBeGithubRemoteUrl (review round 2)", () => {
  it("is true only for host aliases and github.com hosts", () => {
    for (const url of ["git@gh-work:acme/w.git", "gh-work:acme/w.git", "ssh://git@gh-work/acme/w.git", "https://user:x@gh-work/acme/w.git", "https://github.com/acme/w/extra", "git@ssh.github.com:acme/w"]) {
      expect(couldBeGithubRemoteUrl(url), url).toBe(true);
    }
    for (const url of ["https://gitlab.com/acme/w.git", "git@git.example.com:acme/w.git", "ssh://git@[::1]/acme/w.git", "file:///srv/repo.git", "/srv/repo.git", "../repo", "C:\\repos\\w", ""]) {
      expect(couldBeGithubRemoteUrl(url), url).toBe(false);
    }
  });
});
