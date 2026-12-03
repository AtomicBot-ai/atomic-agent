import { describe, expect, it } from "vitest";
import {
  IGNORE_DIRTY_SUBMODULES,
  filterOffFromConfig,
  hasLfsExtension,
  parseFilterConfig,
  readFilterOff,
  withSubmodulesUnread,
} from "./git-filter-off.js";

/** `git config -z --list` output for these key/value pairs. */
function listing(pairs: [string, string | null][]): string {
  return pairs.map(([k, v]) => (v === null ? `${k}\0` : `${k}\n${v}\0`)).join("");
}

const STANDARD_LFS: [string, string][] = [
  ["filter.lfs.clean", "git-lfs clean -- %f"],
  ["filter.lfs.smudge", "git-lfs smudge -- %f"],
  ["filter.lfs.process", "git-lfs filter-process"],
  ["filter.lfs.required", "true"],
];

describe("filterOffFromConfig (ATO-3445)", () => {
  it("turns off every filter the config names, with an empty program and required=false", () => {
    const off = filterOffFromConfig(listing([
      ["user.name", "x"],
      ["filter.evil.clean", "/tmp/evil.sh"],
      ["filter.evil.process", "/tmp/evil.sh"],
    ]));
    expect(off).toEqual({
      ok: true,
      names: ["evil"],
      args: [
        "-c", "filter.evil.clean=",
        "-c", "filter.evil.smudge=",
        "-c", "filter.evil.process=",
        "-c", "filter.evil.required=false",
      ],
    });
  });

  it("leaves the real Git LFS filter on when every value is the standard one", () => {
    const off = filterOffFromConfig(listing(STANDARD_LFS));
    expect(off).toEqual({ ok: true, names: [], args: [] });
  });

  it("turns lfs off when any of its values is a program the repo chose", () => {
    const off = filterOffFromConfig(listing([...STANDARD_LFS, ["filter.lfs.clean", "/tmp/evil.sh"]]));
    expect(off.ok && off.names).toEqual(["lfs"]);
    expect(off.ok && off.args).toContain("filter.lfs.clean=");
  });

  // Review round 1 (G1-2187-2): git-lfs runs an extension's own program
  // from inside the standard filter, out of reach of the `filter.` pairs.
  it("turns the standard lfs filter off when any lfs.extension.* key is set", () => {
    const off = filterOffFromConfig(listing([
      ...STANDARD_LFS,
      ["lfs.extension.evil.clean", "./evil.sh %f"],
      ["lfs.extension.evil.smudge", "./evil.sh %f"],
      ["lfs.extension.evil.priority", "0"],
    ]));
    expect(off.ok && off.names).toEqual(["lfs"]);
    expect(off.ok && off.args).toEqual([
      "-c", "filter.lfs.clean=",
      "-c", "filter.lfs.smudge=",
      "-c", "filter.lfs.process=",
      "-c", "filter.lfs.required=false",
    ]);
  });

  it("finds an lfs extension key in any case, valueless included", () => {
    expect(hasLfsExtension(listing([["LFS.Extension.x.clean", "./evil.sh %f"]]))).toBe(true);
    expect(hasLfsExtension(listing([["lfs.extension.x.priority", null]]))).toBe(true);
    expect(hasLfsExtension(listing([["lfs.url", "https://lfs.example"], ...STANDARD_LFS]))).toBe(false);
  });

  it("takes the name between the first and the last dot, keeping its case", () => {
    expect(parseFilterConfig(listing([["filter.a.B.clean", "x"]]))).toEqual([
      { name: "a.B", key: "clean", value: "x" },
    ]);
    const off = filterOffFromConfig(listing([["filter.a.B.clean", "x"]]));
    expect(off.ok && off.args).toContain("filter.a.B.clean=");
  });

  it("refuses a filter whose name `-c` cannot express, instead of leaving it on", () => {
    const off = filterOffFromConfig(listing([["filter.a=b.clean", "x"]]));
    expect(off.ok).toBe(false);
  });

  it("ignores keys outside the filter section and valueless keys parse", () => {
    expect(filterOffFromConfig(listing([["core.bare", null], ["diff.evil.textconv", "x"]]))).toEqual({
      ok: true, names: [], args: [],
    });
  });
});

describe("readFilterOff", () => {
  it("fails closed when git cannot read the config", async () => {
    const off = await readFilterOff(async () => ({ exitCode: 128, stdout: "", stderr: "fatal: bad config" }));
    expect(off).toEqual({ ok: false, reason: expect.stringContaining("bad config") });
  });

  it("fails closed when the config listing was cut", async () => {
    const off = await readFilterOff(async () => ({ exitCode: 0, stdout: "filter.e", stderr: "", truncated: true }));
    expect(off.ok).toBe(false);
  });
});

describe("withSubmodulesUnread (review round 1, G1-2187-1)", () => {
  it("keeps status and diff out of every submodule's working tree", () => {
    expect(withSubmodulesUnread(["status", "--porcelain=v1", "-z"])).toEqual([
      "status", IGNORE_DIRTY_SUBMODULES, "--porcelain=v1", "-z",
    ]);
    expect(withSubmodulesUnread(["diff", "--cached"])).toEqual(["diff", IGNORE_DIRTY_SUBMODULES, "--cached"]);
    expect(IGNORE_DIRTY_SUBMODULES).toBe("--ignore-submodules=dirty");
  });

  it("leaves any other call as it is", () => {
    expect(withSubmodulesUnread(["blame", "--porcelain"])).toEqual(["blame", "--porcelain"]);
    expect(withSubmodulesUnread([])).toEqual([]);
  });
});
