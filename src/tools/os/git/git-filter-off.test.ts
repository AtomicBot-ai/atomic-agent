import { describe, expect, it } from "vitest";
import { filterOffFromConfig, parseFilterConfig, readFilterOff } from "./git-filter-off.js";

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
