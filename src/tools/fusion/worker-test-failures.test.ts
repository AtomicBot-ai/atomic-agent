import { describe, expect, it } from "vitest";
import { WorkerTestFailures } from "./worker-test-failures.js";

const command = {
  tool: "os.shell.run",
  args: { cmd: ".\\.venv-solidworks\\Scripts\\python.exe", args: ["-B", "-m", "unittest", "tests.test_g14"], cwd: "cad" },
};

function step(
  tracker: WorkerTestFailures,
  call = command,
  status: "ok" | "error" = "error",
  details: Record<string, unknown> = { exitCode: 1 },
) {
  tracker.observeParsed(0, call);
  tracker.observeExecuted(0, { tool: call.tool, status, summary: "test output", details, truncated: false });
  return tracker.finishStep();
}

describe("repeated worker test failures", () => {
  it("counts failures by command, cwd and test selector across unrelated tool steps", () => {
    const tracker = new WorkerTestFailures(3, process.cwd());
    const differentSelector = { ...command, args: { ...command.args, args: ["-B", "-m", "unittest", "tests.test_g15"] } };
    const differentFolder = { ...command, args: { ...command.args, cwd: "other" } };
    expect(step(tracker)).toBeUndefined();
    expect(step(tracker, differentSelector)).toBeUndefined();
    expect(step(tracker, differentFolder)).toBeUndefined();
    expect(tracker.finishStep()).toBeUndefined();
    expect(step(tracker, command, "error", { exitCode: 2 })).toBeUndefined();
    expect(step(tracker, { ...command, args: { ...command.args, cwd: "./cad" } }))
      .toBe("same test failed 3 or more times");
    tracker.reset();
    expect(step(tracker)).toBeUndefined();
  });

  it("resets only the matching test on a pass and ignores non-results", () => {
    const tracker = new WorkerTestFailures(3, process.cwd());
    step(tracker);
    step(tracker);
    for (const details of [
      { exitCode: 1, timedOut: true }, { exitCode: null }, { exitCode: 1, signal: "SIGTERM" },
      { exitCode: 1, aborted: true }, { detached: true }, { exitCode: 1, error: "spawn failed" },
    ]) expect(step(tracker, command, "error", details)).toBeUndefined();
    step(tracker, command, "ok", { exitCode: 0 });
    expect(step(tracker)).toBeUndefined();
    expect(step(tracker)).toBeUndefined();
    expect(step(tracker)).toBe("same test failed 3 or more times");
  });

  it("recognizes simple inline tests and excludes unrelated shell errors and command chains", () => {
    const tracker = new WorkerTestFailures(2, process.cwd());
    for (const cmd of ["git status", "npm test && git status", "python -c raise", "npm run start"]) {
      const call = { ...command, args: { ...command.args, cmd, args: [] } };
      expect(step(tracker, call)).toBeUndefined();
      expect(step(tracker, call)).toBeUndefined();
    }
    const direct = { ...command, args: { ...command.args, cmd: "npm", args: ["run", "test:unit"] } };
    const inline = { ...command, args: { ...command.args, cmd: "npm run test:unit", args: [] } };
    expect(step(tracker, direct)).toBeUndefined();
    expect(step(tracker, inline)).toBe("same test failed 2 or more times");
  });
});
