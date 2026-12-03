import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseUserConfigFile } from "../../src/config/config-schema.js";
import { weakAnswerReason, type WeakAnswerSignal } from "../../src/runtime/composition/local-first-weak-answer.js";
import { buildArmConfig, CLOUD_PROVIDER_ID, LOCAL_PROVIDER_ID, parseArms } from "./arms.mjs";
import { buildCascadePlan, cascadeRow, cascadeTasks, readRunSpend } from "./run.mjs";
import { classifySwitch, foldRunStream, WEAK_ANSWER_REASONS } from "./run-stream.mjs";
import { renderMarkdown, summarize } from "./summary.mjs";

// The bench modules are plain .mjs (the runner needs no build); give the rows a shape here.
interface Row {
  arm: string;
  task: string;
  pass: boolean;
  escalated: boolean;
  escalationKind: string | null;
  escalationSignal: string | null;
  cloudUsd: number;
  unpricedCalls: number;
  wallSec: number;
}

interface Summary {
  arms: Record<string, Record<string, unknown>>;
  perTask: Array<{ task: string; arms: Record<string, Record<string, unknown>> }>;
}

const cloud = { model: "openai/gpt-5-mini" };
const base = { serverUrl: "http://127.0.0.1:18190/v1", thinking: "off", maxSteps: 25, cloud };

type Llm = {
  activeTextProvider: string;
  providers: Array<{ id: string; kind: string }>;
  fallback: Record<string, unknown>;
};
const llmOf = (cfg: unknown): Llm => (parseUserConfigFile(cfg) as unknown as { llm: Llm }).llm;

describe("cascade bench arms (ATO-2434)", () => {
  it("parses arm lists in a fixed order", () => {
    expect(parseArms("all")).toEqual(["local", "cloud", "cascade"]);
    expect(parseArms("cascade,local")).toEqual(["local", "cascade"]);
    expect(() => parseArms("fusion")).toThrow(/unknown arm/);
  });

  it("local arm: only the local link, no fallover anywhere", () => {
    const llm = llmOf(buildArmConfig("local", base));
    expect(llm.activeTextProvider).toBe(LOCAL_PROVIDER_ID);
    expect(llm.providers.map((p) => p.id)).toEqual([LOCAL_PROVIDER_ID]);
    expect(llm.fallback).toMatchObject({ appendLocal: false, localFirst: false });
  });

  it("cloud arm: the cloud link is active and nothing follows it", () => {
    const llm = llmOf(buildArmConfig("cloud", base));
    expect(llm.activeTextProvider).toBe(CLOUD_PROVIDER_ID);
    expect(llm.fallback).toMatchObject({ chain: [CLOUD_PROVIDER_ID], appendLocal: false, localFirst: false });
  });

  it("cascade arm: local-first with escalation and the optional USD caps, accepted by the real config parser", () => {
    const llm = llmOf(buildArmConfig("cascade", { ...base, turnUsd: "0.05", dayUsd: 2 }));
    expect(llm.activeTextProvider).toBe(CLOUD_PROVIDER_ID);
    expect(llm.providers.find((p) => p.id === LOCAL_PROVIDER_ID)?.kind).toBe("llama-server");
    expect(llm.fallback).toMatchObject({
      localFirst: true,
      localFirstEscalate: true,
      localFirstMaxTurnUsd: 0.05,
      localFirstMaxDayUsd: 2,
    });
    const uncapped = llmOf(buildArmConfig("cascade", base)).fallback;
    expect(uncapped.localFirstMaxTurnUsd).toBeUndefined();
  });

  it("refuses a cloud arm without a model and a cap that is not positive", () => {
    expect(() => buildArmConfig("cloud", { ...base, cloud: {} })).toThrow(/--cloud-model/);
    expect(() => buildArmConfig("cascade", { ...base, turnUsd: "-1" })).toThrow(/--turn-usd/);
    expect(() => buildArmConfig("cloud", { ...base, cloud: { model: "m", kind: "openai-compatible" } })).toThrow(/--cloud-base-url/);
  });

  it("plans single-turn tasks only and validates the arms before anything starts", () => {
    const plan = buildCascadePlan({ "cloud-model": "m", tasks: "core", repeats: "2" });
    expect(plan.arms).toEqual(["local", "cloud", "cascade"]);
    expect(plan.runs).toBe(3 * plan.tasks.length * 2);
    expect(cascadeTasks("all", 32768).every((t: { turns(c: unknown): string[] }) => t.turns({ window: 32768 }).length === 1)).toBe(true);
    expect(cascadeTasks("all", 32768).some((t: { id: string }) => t.id === "l1")).toBe(false);
    expect(() => buildCascadePlan({ tasks: "core" })).toThrow(/--cloud-model/);
    expect(buildCascadePlan({ arms: "local", tasks: "t1" }).runs).toBe(1);
  });
});

describe("cascade bench stream fold", () => {
  it("keeps the escalation sentences in step with the runtime's", () => {
    const signals: WeakAnswerSignal[] = ["empty", "truncated", "loop", "verify-failed", "tool-refusals"];
    expect(Object.keys(WEAK_ANSWER_REASONS).sort()).toEqual([...signals].sort());
    for (const s of signals) expect((WEAK_ANSWER_REASONS as Record<string, string>)[s]).toBe(weakAnswerReason(s));
  });

  it("tells a weak-answer escalation from a provider fallover", () => {
    expect(classifySwitch("the local model was repeating itself")).toEqual({ kind: "weak-answer", signal: "loop" });
    expect(classifySwitch("local-llama is unreachable")).toEqual({ kind: "provider-error", signal: null });
  });

  it("folds the first away switch, the reply and the cloud spend", () => {
    const lines = [
      { type: "start", sessionId: "s" },
      { type: "provider_switched", step: 3, direction: "away", from: "local-llama", to: "cloud", reason: WEAK_ANSWER_REASONS.truncated },
      { type: "message", text: "working", progress: true },
      "not json",
      { type: "result", isError: false, result: "done", steps: 7, durationMs: 1200, usage: { costUsd: 0.0123, pricedCalls: 4, unpricedCalls: 0, localCalls: 3 } },
    ].map((l) => (typeof l === "string" ? l : JSON.stringify(l)));
    const s = foldRunStream(lines.join("\n"));
    expect(s.escalated).toBe(true);
    expect(s.escalation).toMatchObject({ kind: "weak-answer", signal: "truncated", step: 3, from: "local-llama" });
    expect(s.reply).toBe("done");
    expect(s.result).toMatchObject({ costUsd: 0.0123, pricedCalls: 4, localCalls: 3, steps: 7 });
    expect(foldRunStream(JSON.stringify({ type: "result", usage: null })).result?.costUsd).toBe(0);
  });
});

describe("cascade bench summary", () => {
  const row = (r: Partial<Row>): Row => ({
    arm: "cascade",
    task: "t1",
    pass: true,
    escalated: false,
    escalationKind: null,
    escalationSignal: null,
    cloudUsd: 0,
    unpricedCalls: 0,
    wallSec: 10,
    ...r,
  });

  it("builds a row from a finished run", () => {
    const stream = foldRunStream(
      [
        JSON.stringify({ type: "provider_switched", direction: "away", from: "a", to: "b", reason: "server down" }),
        JSON.stringify({ type: "result", usage: { costUsd: 0.5, unpricedCalls: 1 } }),
      ].join("\n"),
    );
    const r = cascadeRow({ arm: "cascade", task: "h1", repeat: 1, verdict: { pass: false, reason: "x" }, res: { durationMs: 4600, exitCode: 1, timedOut: false }, stream });
    expect(r).toMatchObject({ escalated: true, escalationKind: "provider-error", cloudUsd: 0.5, unpricedCalls: 1, wallSec: 5, pass: false });
  });

  it("counts the title and reflection side calls in cloudUsd (review round 1)", () => {
    const stream = foldRunStream(JSON.stringify({ type: "result", usage: { costUsd: 0, pricedCalls: 0 } }));
    const base = { arm: "cascade", task: "h1", repeat: 1, verdict: { pass: true }, res: { durationMs: 1000, exitCode: 0, timedOut: false }, stream };
    // Solved locally, but the title and reflection went to the cloud.
    const r = cascadeRow({ ...base, spend: { usd: 0.003, pricedCalls: 2, unpricedCalls: 0 } });
    expect(r).toMatchObject({ cloudUsd: 0.003, sessionUsd: 0, sideCallsUsd: 0.003, pricedCalls: 2 });
    expect(cascadeRow(base)).toMatchObject({ cloudUsd: 0, sideCallsUsd: 0 });
  });

  it("reads the run's whole spend from the state dir's daily total", () => {
    const dir = mkdtempSync(join(tmpdir(), "cascade-spend-"));
    try {
      expect(readRunSpend(dir)).toBeNull();
      writeFileSync(join(dir, "daily-spend.json"), JSON.stringify({ day: "2026-12-03", usd: 0.01, pricedCalls: 3, unpricedCalls: 1 }));
      expect(readRunSpend(dir)).toEqual({ usd: 0.01, pricedCalls: 3, unpricedCalls: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aggregates pass rate, escalation reasons, USD and wall time per arm", () => {
    const rows = [
      row({ arm: "local", task: "t1", pass: false, wallSec: 30 }),
      row({ arm: "local", task: "t2", pass: true, wallSec: 10 }),
      row({ arm: "cloud", task: "t1", cloudUsd: 0.02, wallSec: 8 }),
      row({ arm: "cloud", task: "t2", cloudUsd: 0.04, wallSec: 12 }),
      row({ arm: "cascade", task: "t1", escalated: true, escalationKind: "weak-answer", escalationSignal: "loop", cloudUsd: 0.01, wallSec: 40 }),
      row({ arm: "cascade", task: "t2", escalated: true, escalationKind: "provider-error", pass: false, unpricedCalls: 2, wallSec: 20 }),
    ];
    const s = summarize(rows) as unknown as Summary;
    expect(s.arms.local).toMatchObject({ runs: 2, passed: 1, passRate: 0.5, cloudUsdTotal: 0, wallSecMedian: 20 });
    expect(s.arms.cloud).toMatchObject({ passRate: 1, cloudUsdTotal: 0.06, cloudUsdPerPass: 0.03 });
    expect(s.arms.cascade).toMatchObject({
      escalated: 2,
      escalationRate: 1,
      escalatedPassed: 1,
      escalationReasons: { "weak:loop": 1, "provider-error": 1 },
      unpricedCloudCalls: 2,
    });
    expect(s.perTask.find((t) => t.task === "t1")?.arms.cascade).toMatchObject({ escalated: 1, cloudUsd: 0.01 });
    const md = renderMarkdown(summarize(rows), { runId: "r1", cloudModel: "m" });
    expect(md).toContain("| cascade | 1/2 (50%) | 2 (100%) | 1 |");
    expect(md).toContain("- cascade: weak:loop 1, provider-error 1");
    expect(md).toContain("lower bound");
  });
});
