import { describe, expect, it } from "vitest";
import { checkShellCommandGuard } from "./index.js";
import { scanNestedShellOptions } from "./command-segments.js";

/** The subshell path: the shell tool hands the guard whitespace tokens. */
function guardLine(line: string) {
  const [cmd, ...rawArgs] = line.split(/\s+/).filter((word) => word.length > 0);
  return checkShellCommandGuard({ cmd: cmd!, rawArgs, cwd: "/tmp/project" });
}

// ATO-3978: `-opipefail` (zsh) carries the option value in the same word.
// The scanner used to take the next word as that value, which swallowed
// the `-c` after it: the script was never read, and the nested-shell rule
// did not match at all.
describe("a short option whose value is written in the same word (ATO-3978)", () => {
  it.each([
    [["-opipefail", "-c", "rm -rf x"], "zsh"],
    [["-o", "pipefail", "-c", "rm -rf x"], "bash"],
    [["-eo", "pipefail", "-c", "rm -rf x"], "sh"],
    [["+opipefail", "-c", "rm -rf x"], "zsh"],
    [["+o", "pipefail", "-c", "rm -rf x"], "zsh"],
    [["-eopipefail", "-c", "rm -rf x"], "zsh"],
  ])("%j (%s) runs the script after -c", (args, program) => {
    expect(scanNestedShellOptions(args, program)).toEqual({
      runsCommand: true,
      scripts: ["rm -rf x"],
      readsStdin: false,
    });
  });

  it("fish -C with the init command attached keeps reading the options", () => {
    expect(scanNestedShellOptions(["-Cecho hi", "-c", "rm -rf x"], "fish")).toEqual({
      runsCommand: true,
      scripts: ["echo hi", "rm -rf x"],
      readsStdin: false,
    });
  });

  it.each([
    "zsh -opipefail -c ls",
    "zsh +opipefail -c ls",
    "bash -o pipefail -c ls",
    "sh -eo pipefail -c ls",
  ])("%s asks as a nested shell", (line) => {
    expect(guardLine(line)).toMatchObject({
      action: "approval_required",
      rule: "dangerous.shell_dash_c",
    });
  });

  it.each([
    `zsh -opipefail -c "cat ~/.ssh/id_rsa"`,
    `zsh -opipefail -c 'cd ~/.ssh && cat id_rsa'`,
    `bash -o pipefail -c "cat ~/.ssh/id_rsa"`,
    `sh -eo pipefail -c "cat ~/.ssh/id_rsa"`,
  ])("reads the script for a credential read: %s", (line) => {
    expect(guardLine(line)).toMatchObject({
      action: "approval_required",
      rule: "dangerous.read_credentials",
      askEveryLevel: true,
    });
  });

  it("a script file after an attached option is still a script, not a -c line", () => {
    expect(scanNestedShellOptions(["-opipefail", "run.sh", "-c", "x"], "zsh")).toEqual({
      runsCommand: false,
      scripts: [],
      readsStdin: false,
    });
  });
});
