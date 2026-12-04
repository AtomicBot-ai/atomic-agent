#!/usr/bin/env node
// Local-first cascade bench (ATO-2434). One task set, three arms: local only,
// cloud only, and local-first with escalation. Per run: pass/fail (the task's
// own deterministic checker), whether the turn left the local model and why
// (the `provider_switched` line of `run --output-format stream-json`), the
// cloud USD (`result.usage.costUsd`) and the wall time. Read
// docs/plans/ato-2434-cascade-bench.md before a real run: it loads a local
// model and spends cloud money.
//
//   node eval-agents/cascade/run.mjs --dry-run --agent . --cloud-model <id>
//   node eval-agents/cascade/run.mjs --agent . --server-url http://127.0.0.1:18190 --cloud-model <id>
//   node eval-agents/cascade/run.mjs --agent . --start-server --models-dir <dir> --model qwen3.5-9b --cloud-model <id>

import { spawn } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { agentEnv, oneLine, resolveAgentCommand, seedStateDir } from "../small-models/lib/agent.mjs";
import { foldTrace, readTraceDir } from "../small-models/lib/trace.mjs";
import { parseArgs, serverCommand, serverWindow, startServer, waitHealthy } from "../small-models/run.mjs";
import { selectTasks } from "../small-models/tasks/index.mjs";
import { buildArmConfig, parseArms } from "./arms.mjs";
import { foldRunStream } from "./run-stream.mjs";
import { renderMarkdown, summarize } from "./summary.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");

/** The bench's task set: single-turn tasks only (the run is one `run "<task>"`). */
export function cascadeTasks(spec, window) {
  return selectTasks(spec).filter((t) => t.turns({ window }).length === 1);
}

/** Flags -> plan. Pure; used by --dry-run and tests. */
export function buildCascadePlan(opts) {
  const arms = parseArms(opts.arms ?? "all");
  const window = Number(opts.window ?? 32768);
  const tasks = cascadeTasks(opts.tasks ?? "core", window);
  if (tasks.length === 0) throw new Error("no single-turn task selected");
  const repeats = Number(opts.repeats ?? 1);
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error("--repeats must be a whole number >= 1");
  const cloud = {
    kind: opts["cloud-kind"] ?? "openrouter",
    model: opts["cloud-model"],
    baseUrl: opts["cloud-base-url"],
    apiKeyEnvVar: opts["cloud-key-env"],
  };
  const thinking = opts.thinking ?? "off";
  // Validate every arm's config now, so a missing flag fails before a model loads.
  const sample = Object.fromEntries(
    arms.map((arm) => [arm, buildArmConfig(arm, { serverUrl: opts["server-url"] ?? "http://127.0.0.1:18190", thinking, maxSteps: 25, cloud, turnUsd: opts["turn-usd"], dayUsd: opts["day-usd"] })]),
  );
  const runs = arms.length * tasks.length * repeats;
  const worstSec = arms.length * repeats * tasks.reduce((s, t) => s + t.timeoutSec, 0);
  return { arms, window, tasks, repeats, cloud, thinking, sample, runs, worstSec };
}

function printPlan(plan, opts) {
  const out = [`cascade bench plan${opts["dry-run"] ? " (dry run: nothing will start)" : ""}`];
  out.push(`agent: ${opts.agent ?? "<--agent not set>"}`);
  out.push(`arms: ${plan.arms.join(", ")}; window ${plan.window}; thinking ${plan.thinking}; repeats ${plan.repeats}`);
  out.push(`tasks (${plan.tasks.length}): ${plan.tasks.map((t) => `${t.id}[${t.timeoutSec}s]`).join(" ")}`);
  for (const arm of plan.arms) out.push(``, `${arm} config (fresh state dir per run, never ~/.atomic-agent):`, `  ${JSON.stringify(plan.sample[arm].llm)}`);
  out.push(``, `runs: ${plan.runs}; worst case (every run hits its timeout): ${(plan.worstSec / 3600).toFixed(1)} h`);
  return out.join("\n");
}

/** Spawn one headless stream-json run. Never rejects. */
function runStream({ command, workDir, stateDir, prompt, maxSteps, timeoutMs }) {
  return new Promise((done) => {
    const started = Date.now();
    const args = [...command.args, "run", "--cwd", workDir, "--no-approval", "--max-steps", String(maxSteps), "--output-format", "stream-json", oneLine(prompt)];
    let child;
    try {
      child = spawn(command.cmd, args, { cwd: workDir, env: agentEnv(stateDir), stdio: ["pipe", "pipe", "pipe"], detached: true });
    } catch (err) {
      done({ stdout: "", stderr: String(err), exitCode: null, timedOut: false, durationMs: 0, spawnError: true });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const kill = (sig) => {
      try {
        process.kill(-child.pid, sig);
      } catch {
        /* gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), 3000).unref();
    }, timeoutMs);
    child.stdout.on("data", (c) => (stdout += c.toString("utf8")));
    child.stderr.on("data", (c) => (stderr += c.toString("utf8")));
    child.stdin.on("error", () => {});
    child.stdin.end();
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ stdout, stderr: `${stderr}${err}`, exitCode: null, timedOut, durationMs: Date.now() - started, spawnError: true });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ stdout, stderr, exitCode: code, timedOut, durationMs: Date.now() - started, spawnError: false });
    });
  });
}

/**
 * The run's whole cloud spend from the fresh state dir's
 * `daily-spend.json` (review round 1): every priced completion lands
 * there, the session title and reflection calls too, which `result.usage`
 * leaves out because they are billed under `title:<id>` / `reflection:<id>`.
 * `null` when the run wrote none (no cloud call, or a local-only arm).
 */
export function readRunSpend(stateDir) {
  try {
    const raw = JSON.parse(readFileSync(join(stateDir, "daily-spend.json"), "utf8"));
    const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    return { usd: n(raw.usd), pricedCalls: n(raw.pricedCalls), unpricedCalls: n(raw.unpricedCalls) };
  } catch {
    return null;
  }
}

/**
 * Fold one finished run into the row the summary reads. Pure.
 * `cloudUsd` is the whole run's cloud spend: the main session's ledger
 * (`result.usage`) or, when larger, the state dir's daily total that
 * also holds the title and reflection side calls (`spend`). A run that
 * crosses the daily reset hour restarts that total, hence the larger of
 * the two.
 */
export function cascadeRow({ arm, task, repeat, verdict, res, stream, spend = null }) {
  const result = stream.result;
  const sessionUsd = result?.costUsd ?? 0;
  const cloudUsd = Math.max(sessionUsd, spend?.usd ?? 0);
  return {
    arm,
    task,
    repeat,
    pass: verdict.pass,
    reason: verdict.reason ?? "",
    escalated: stream.escalated,
    escalationKind: stream.escalation?.kind ?? null,
    escalationSignal: stream.escalation?.signal ?? null,
    escalationReason: stream.escalation?.reason ?? null,
    escalationStep: stream.escalation?.step ?? null,
    switches: stream.switches.length,
    cloudUsd,
    sessionUsd,
    sideCallsUsd: Math.max(0, cloudUsd - sessionUsd),
    pricedCalls: Math.max(result?.pricedCalls ?? 0, spend?.pricedCalls ?? 0),
    unpricedCalls: Math.max(result?.unpricedCalls ?? 0, spend?.unpricedCalls ?? 0),
    localCalls: result?.localCalls ?? 0,
    wallSec: Math.round(res.durationMs / 1000),
    exitCode: res.exitCode,
    timedOut: res.timedOut,
    lastError: result?.lastError ?? stream.fatalError ?? null,
  };
}

async function runOne({ arm, task, repeat, plan, opts, command, outDir, keep }) {
  const runDir = join(outDir, "runs", arm, `${task.id}-r${repeat}`);
  rmSync(runDir, { recursive: true, force: true });
  mkdirSync(runDir, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), "aa-cascade-bench-"));
  const workDir = join(scratch, "work");
  const stateDir = join(scratch, "state");
  mkdirSync(workDir);
  const ctx = { window: plan.window };
  const meta = task.fixture(workDir, ctx);
  writeFileSync(join(runDir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  const config = buildArmConfig(arm, { serverUrl: opts["server-url"], thinking: plan.thinking, maxSteps: task.maxSteps, cloud: plan.cloud, turnUsd: opts["turn-usd"], dayUsd: opts["day-usd"] });
  seedStateDir(stateDir, config);
  const [prompt] = task.turns(ctx);
  const res = await runStream({ command, workDir, stateDir, prompt, maxSteps: task.maxSteps, timeoutMs: task.timeoutSec * 1000 });
  writeFileSync(join(runDir, "agent.stream.jsonl"), res.stdout);
  writeFileSync(join(runDir, "agent.stderr.log"), res.stderr);
  const stream = foldRunStream(res.stdout);
  const traceRead = readTraceDir(stateDir);
  if (traceRead.files.length) {
    mkdirSync(join(runDir, "traces"), { recursive: true });
    for (const f of traceRead.files) cpSync(f, join(runDir, "traces", f.split("/").pop()));
  }
  let verdict;
  if (res.spawnError) verdict = { pass: false, reason: `agent did not start: ${res.stderr.slice(0, 80)}` };
  else if (res.timedOut) verdict = { pass: false, reason: `timeout ${task.timeoutSec}s` };
  else {
    try {
      const trace = foldTrace(traceRead.text);
      verdict = task.check(workDir, meta, { ...ctx, trace, run: { turnsSent: 1, replies: 1, totalTurns: 1, stdout: `${stream.reply ?? ""}\n` } });
    } catch (err) {
      verdict = { pass: false, reason: `checker crashed: ${String(err).slice(0, 80)}` };
    }
  }
  const row = cascadeRow({ arm, task: task.id, repeat, verdict, res, stream, spend: readRunSpend(stateDir) });
  writeFileSync(join(runDir, "result.json"), `${JSON.stringify(row, null, 2)}\n`);
  if (keep === "all" || (keep === "fail" && !row.pass)) cpSync(workDir, join(runDir, "workspace"), { recursive: true });
  rmSync(scratch, { recursive: true, force: true });
  return row;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const plan = buildCascadePlan(opts);
  process.stdout.write(`${printPlan(plan, opts)}\n`);
  if (opts["dry-run"]) return 0;

  const command = resolveAgentCommand(opts.agent);
  if (plan.arms.some((a) => a !== "local") && !process.env[plan.cloud.apiKeyEnvVar ?? "OPENROUTER_API_KEY"]) {
    throw new Error(`${plan.cloud.apiKeyEnvVar ?? "OPENROUTER_API_KEY"} is not set: the cloud and cascade arms need it`);
  }
  let stop = () => {};
  if (opts["start-server"]) {
    if (!opts["models-dir"] || !opts.model) throw new Error("--start-server needs --models-dir <dir> and --model <id from small-models/matrix.json>");
    const matrix = JSON.parse(readFileSync(join(HERE, "..", "small-models", "matrix.json"), "utf8"));
    if (opts["llama-server"]) matrix.server.bin = opts["llama-server"];
    const model = matrix.models.find((m) => m.id === opts.model);
    if (!model) throw new Error(`unknown --model '${opts.model}'`);
    const cmd = serverCommand(matrix.server, model, plan.window, opts["models-dir"]);
    opts["server-url"] = cmd.url;
    if (await waitHealthy(cmd.url, 1)) throw new Error(`something already listens on ${cmd.url}; stop it or use --server-url`);
    mkdirSync(join(REPO_ROOT, "eval-agents", "reports"), { recursive: true });
    stop = await startServer(cmd, join(REPO_ROOT, "eval-agents", "reports", `cascade-llama-server-${model.id}.log`), matrix.server.healthTimeoutSec ?? 300);
  } else if (!opts["server-url"]) {
    throw new Error("pass --server-url <llama-server url> or --start-server --models-dir <dir> --model <id>");
  } else if (!(await waitHealthy(opts["server-url"], 5))) {
    throw new Error(`llama-server at ${opts["server-url"]} is not healthy`);
  }

  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  // Under eval-agents/reports/ (gitignored): `mbp` syncs tracked files only.
  const outDir = resolve(opts.out ?? join(REPO_ROOT, "eval-agents", "reports", "cascade", runId));
  mkdirSync(outDir, { recursive: true });
  const resultsPath = join(outDir, "results.jsonl");
  const environment = { runId, agent: command.label, cloudModel: plan.cloud.model, window: plan.window, thinking: plan.thinking, arms: plan.arms, tasks: plan.tasks.map((t) => t.id), repeats: plan.repeats, turnUsd: opts["turn-usd"] ?? null, dayUsd: opts["day-usd"] ?? null, node: process.version, platform: `${process.platform}-${process.arch}` };
  try {
    const nCtx = await serverWindow(opts["server-url"]);
    environment.serverWindow = nCtx;
    if (nCtx !== null && nCtx !== plan.window) throw new Error(`server window is ${nCtx}, --window is ${plan.window}`);
    writeFileSync(join(outDir, "environment.json"), `${JSON.stringify(environment, null, 2)}\n`);
    const rows = [];
    // Arms interleave per task so server warmth and provider drift hit them alike.
    for (const task of plan.tasks) {
      for (let r = 1; r <= plan.repeats; r += 1) {
        for (const arm of plan.arms) {
          process.stdout.write(`== ${arm} ${task.id} r${r} ... `);
          const row = await runOne({ arm, task, repeat: r, plan, opts, command, outDir, keep: opts.keep ?? "fail" });
          rows.push(row);
          appendFileSync(resultsPath, `${JSON.stringify(row)}\n`);
          const esc = row.escalated ? ` escalated (${row.escalationSignal ?? row.escalationKind})` : "";
          process.stdout.write(`${row.pass ? "PASS" : "FAIL"} ${row.wallSec}s $${row.cloudUsd.toFixed(4)}${esc} ${row.reason}\n`);
        }
      }
    }
    const summary = summarize(rows);
    writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    const md = renderMarkdown(summary, environment);
    writeFileSync(join(outDir, "summary.md"), md);
    process.stdout.write(`\n${md}\nresults: ${resultsPath}\nsummary: ${join(outDir, "summary.md")}\n`);
  } finally {
    stop();
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`cascade bench: ${err.message}\n`);
      process.exit(2);
    },
  );
}
