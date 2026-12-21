import { resolve } from "node:path";
import type { CompressedToolResult } from "../../compressor/result-compressor.js";

type TestCall = { tool: string; args: Record<string, unknown> };
type TestIdentity = { tool: string; key: string };

function isShellTest(command: string, args: readonly string[]): boolean {
  const executable = command.split(/[\\/]/).at(-1)?.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  const [verb, script] = args;
  switch (executable) {
    case "pytest":
    case "vitest":
    case "jest":
      return true;
    case "npm":
    case "pnpm":
    case "yarn":
      return verb === "test" ||
        (verb === "run" && script !== undefined && /^test(?::|$)/.test(script));
    case "npx":
      return verb === "vitest" || verb === "jest" || verb === "playwright" && script === "test";
    case "node":
      return verb === "--test" || (verb !== undefined && /(?:^|[\\/])vitest\.mjs$/.test(verb));
    case "go":
    case "dotnet":
    case "cargo":
    case "playwright":
      return verb === "test";
    default: {
      if (!executable || !/^(?:py|python(?:\d+(?:\.\d+)?)?)$/.test(executable)) return false;
      const module = args.indexOf("-m");
      return module !== -1 && !args.slice(0, module).some((arg) => !arg.startsWith("-") || arg === "-c") &&
        (args[module + 1] === "pytest" || args[module + 1] === "unittest");
    }
  }
}

function identifyTest({ tool, args }: TestCall, workingDir: string): TestIdentity | undefined {
  const verification = tool === "verify.run" && args.kind === "command";
  if ((!verification && tool !== "os.shell.run") || typeof args.cmd !== "string") return undefined;
  if (args.cwd != null && typeof args.cwd !== "string") return undefined;
  if (args.args != null && (!Array.isArray(args.args) || !args.args.every((arg) => typeof arg === "string"))) return undefined;
  const cwd = resolve(workingDir, typeof args.cwd === "string" ? args.cwd : ".");
  let command = args.cmd.trim();
  let argv: readonly string[] = args.args ?? [];
  if (!verification && argv.length === 0) {
    // Recognize simple inline shell calls. Keep command chains, variable
    // expansion and quoting out of the heuristic. Explicit argv stays exact.
    if (/["'`|;&<>$%\r\n]/.test(command)) return undefined;
    [command = "", ...argv] = command.split(/\s+/);
  }
  if (!command || (!verification && !isShellTest(command, argv))) return undefined;
  const assertions = verification ? args.checks ?? [] : [];
  return { tool, key: JSON.stringify([cwd, command, argv, assertions]) };
}

/** Counts completed runs by command, working directory and test arguments. */
export class WorkerTestFailures {
  private readonly pending = new Map<number, TestIdentity>();
  private readonly failures = new Map<string, number>();
  private readonly observedFailures = new Set<string>();

  constructor(private readonly threshold: number, private readonly workingDir: string) {}

  observeParsed(batchIndex: number, call: TestCall): void {
    const test = identifyTest(call, this.workingDir);
    if (test !== undefined) this.pending.set(batchIndex, test);
    else this.pending.delete(batchIndex);
  }

  observeExecuted(batchIndex: number, result: CompressedToolResult): void {
    const test = this.pending.get(batchIndex);
    this.pending.delete(batchIndex);
    const details = result.details;
    if (test?.tool !== result.tool || !details || details.timedOut === true ||
        details.aborted === true || details.detached === true || details.signal != null ||
        details.error !== undefined || !Number.isInteger(details.exitCode)) return;
    if (result.status === "ok") {
      this.failures.delete(test.key);
      this.observedFailures.delete(test.key);
    } else if (result.status === "error") {
      this.failures.set(test.key, (this.failures.get(test.key) ?? 0) + 1);
      this.observedFailures.add(test.key);
    }
  }

  finishStep(): string | undefined {
    const reached = [...this.observedFailures].some((key) => (this.failures.get(key) ?? 0) >= this.threshold);
    this.pending.clear();
    this.observedFailures.clear();
    return reached ? `same test failed ${this.threshold} or more times` : undefined;
  }

  reset(): void {
    this.failures.clear();
    this.observedFailures.clear();
  }
}
