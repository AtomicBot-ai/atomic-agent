import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { observeShellFixture, testShellArguments } from "./shell-arguments-self-test.js";

const root = resolve("fixture");
const path = "outputs/demo/kit-alpha/Probe.py";
const prefix = ["-I", "-B", "-X", "utf8"];
const argv = [...prefix, path, "--sonda"];
const base = {
  cmd: ".\\.venv\\Scripts\\python.exe",
  args: argv,
  shell: false,
  cwd: resolve(root, "workspace"),
  timeoutSource: "explicit",
  timeoutMs: 900000,
  requestedTimeoutMs: 900000,
  timedOut: false,
  exitCode: 0,
};

describe("Isolated Python evidence", () => {
  it("observes six literal arguments from a synthetic completed event, independently of the prompt", () => {
    const args = argv.slice();
    const { shell, text } = observeShellFixture(root, { ...base, args });
    args[4] = "changed";
    expect(shell).toMatchObject({ cmd: base.cmd, args: argv, cwd: "workspace", timeoutMs: 900000, exitCode: 0 });
    expect(text).toContain(JSON.stringify(argv));
    expect(text).not.toContain("Other.py");
  });
  it("runs compiled positive and privacy fixtures", () => {
    expect(testShellArguments(root)).toMatchObject({ passed: true });
  });
  const modes = [[], ["--sonda"], ["--audit-offline"], ["--preflight"], ["--verifica"],
    ["--prova-a"], ["--prova-b"], ["--prova-c"], ["--prova-d"]];
  for (const flags of [prefix, prefix.slice(0, 2)]) {
    for (const mode of modes) {
      it([...flags, "script", ...mode].join(" "), () => {
        const args = [...flags, path.replaceAll("/", "\\"), ...mode];
        expect(observeShellFixture(root, { ...base, args }).shell?.args).toEqual(args);
      });
    }
  }
  for (const [i, args] of [
    [...prefix, path, "--sonda", "--verifica"], [...prefix, path, "--sonda=x"],
    ["-I", "-B", "-Xutf8", path, "--sonda"], ["-B", "-I", "-X", "utf8", path, "--sonda"],
    ["-I", "-B", "-X", "utf8", "-X", "utf8", path], ["-I", "-B", "-X", path],
    ["-I", "-B", "-m", "utf8", path, "--sonda"], [...prefix, path, "--SONDA"],
    [...prefix, path.replace("Probe", "api_key")], [...prefix, path.replace("Probe", "private")],
    [...prefix, path + "/../x.py"], [...prefix, "/" + path], [...prefix, path + "\n"],
    [...prefix, "outputs/a/kit-x/secret.py"], [...prefix, path, "--sonda\n"],
    [...prefix, path, ""], [...prefix, path, null], [...prefix, path, {}], [...prefix, 25],
    ["-I", "-B", "-X", "utf8", "-c", "print(1)"]
  ].entries()) {
    it("withholds unapproved tuple " + i, () => {
      const { shell, text } = observeShellFixture(root, { ...base, args });
      expect(shell?.args).toBeNull();
      expect(text).not.toContain("Probe.py");
    });
  }
  it("never fills a missing argument list from the planned call", () => {
    for (const args of [null, undefined, argv.join(" ")]) {
      const { shell, text } = observeShellFixture(root, { ...base, args });
      expect(shell?.args).toBeNull();
      expect(text).not.toContain("Other.py");
    }
  });
  it("leaves a timeout and unknown exit intact", () => {
    const { shell } = observeShellFixture(root, { ...base, timedOut: true });
    expect(shell).toMatchObject({ args: argv, timedOut: true, exitCode: null });
  });
});
