import { resolve } from "node:path";
import { JudgeTrace } from "./judge-evidence.js";

// Synthetic events only. No shell is created. The observed result is the only
// source of argv. An intentionally different planned invocation guards this.
export function observeShellFixture(root: string, details: Record<string, unknown>) {
  const trace = new JudgeTrace();
  const emit = (event: unknown) => trace.observe(root, root, "worker",
    { type: "llm_event", event } as never, { sessionId: "s-w-evidence", phase: "initial" });
  emit({ type: "tool_call_parsed", batchIndex: 0, call: {
    tool: "os.shell.run", args: { cmd: "python.exe", args: ["-I", "-B", "outputs/test/kit-demo/Other.py"] }
  }});
  emit({ type: "tool_call_executed", batchIndex: 0, result: {
    tool: "os.shell.run", status: "ok", details
  }});
  return { shell: trace.snapshot().shells[0], text: trace.text() };
}

export function testShellArguments(root: string) {
  const cmd = ".\\.venv\\Scripts\\python.exe";
  const script = "outputs/demo/kit-alpha/Probe.py";
  const args = ["-I", "-B", "-X", "utf8", script, "--sonda"];
  const details = { cmd, shell: false, cwd: resolve(root, "workspace"), args, exitCode: 0,
    timedOut: false, timeoutMs: 900000, requestedTimeoutMs: 900000, timeoutSource: "explicit" };
  const expected = [
    details, { ...details, cmd: "python.exe" },
    { ...details, args: ["-I", "-B", script, "--audit-offline"] },
    { ...details, args: ["-I", "-B", "-X", "utf8", script, "--preflight"] }
  ];
  const positive = expected.map(d => {
    const { shell: sh, text } = observeShellFixture(root, d);
    return sh?.cmd === d.cmd && sh.cwd === "workspace" && sh.exitCode === 0 && !sh.timedOut &&
      sh.timeoutMs === 900000 && sh.requestedTimeoutMs === 900000 && sh.timeoutSource === "explicit" &&
      JSON.stringify(sh.args) === JSON.stringify(d.args) && text.includes(JSON.stringify(d.args));
  });
  const changed = (index: number, value: unknown) => args.map((item, i) => i === index ? value : item);
  const denied: Record<string, unknown>[] = [
    { args: null }, { args: undefined }, { shell: true }, { cmd: "node.exe" },
    { cwd: resolve(root, "..") }, { args: [...args, "extra"] },
    { args: changed(3, "utf8=0") }, { args: changed(2, "-c") },
    { args: changed(4, "../" + script) }, { args: changed(4, script.replace("Probe.py", "password.py")) },
    { args: changed(5, "--other") }, { args: args.slice(1) },
    { args: changed(4, script.replace("Probe", "token")) }, { args: changed(5, 1) },
    { args: changed(4, "C:/hidden/file.py") }, { args: changed(3, "utf-8") }
  ];
  const negative = denied.map(override => {
    const { shell, text } = observeShellFixture(root, {
      ...details, ...override, stdout: "SENSITIVE_OUTPUT", env: { EXAMPLE: "SENSITIVE_ENV" }
    });
    return shell?.args === null && !text.includes(script) && !text.includes("SENSITIVE_") &&
      !text.includes("password.py") && !text.includes("Other.py");
  });
  return { positive, negative, passed: positive.every(Boolean) && negative.every(Boolean) };
}
