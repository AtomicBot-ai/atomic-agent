#!/usr/bin/env node
// Summary of a cascade bench run (ATO-2434): per-arm pass rate, escalation
// rate and reasons, cloud USD and wall time, plus a per-task table.
//
//   node eval-agents/cascade/summary.mjs <results.jsonl> [--out <dir>]
//
// Writes summary.json and summary.md next to the results (or into --out).

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { median } from "../small-models/lib/util.mjs";
import { ARMS } from "./arms.mjs";

export function parseJsonl(text) {
  return String(text)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

const round = (n, digits) => (n === null ? null : Number(n.toFixed(digits)));

/** Aggregate rows into per-arm numbers. Pure. */
export function summarize(rows) {
  const arms = {};
  for (const arm of ARMS) {
    const mine = rows.filter((r) => r.arm === arm);
    if (mine.length === 0) continue;
    const passed = mine.filter((r) => r.pass).length;
    const escalated = mine.filter((r) => r.escalated);
    const bySignal = {};
    for (const r of escalated) {
      const key = r.escalationKind === "weak-answer" ? `weak:${r.escalationSignal}` : "provider-error";
      bySignal[key] = (bySignal[key] ?? 0) + 1;
    }
    const usd = mine.map((r) => r.cloudUsd ?? 0);
    const usdTotal = usd.reduce((s, v) => s + v, 0);
    const wall = mine.map((r) => r.wallSec ?? 0);
    arms[arm] = {
      runs: mine.length,
      passed,
      passRate: round(passed / mine.length, 3),
      escalated: escalated.length,
      escalationRate: round(escalated.length / mine.length, 3),
      escalatedPassed: escalated.filter((r) => r.pass).length,
      escalationReasons: bySignal,
      cloudUsdTotal: round(usdTotal, 6),
      cloudUsdPerRun: round(usdTotal / mine.length, 6),
      cloudUsdPerPass: passed === 0 ? null : round(usdTotal / passed, 6),
      unpricedCloudCalls: mine.reduce((s, r) => s + (r.unpricedCalls ?? 0), 0),
      wallSecTotal: wall.reduce((s, v) => s + v, 0),
      wallSecMedian: median(wall),
    };
  }
  const tasks = [...new Set(rows.map((r) => r.task))];
  const perTask = tasks.map((task) => {
    const cell = {};
    for (const arm of Object.keys(arms)) {
      const mine = rows.filter((r) => r.task === task && r.arm === arm);
      cell[arm] = {
        passed: mine.filter((r) => r.pass).length,
        runs: mine.length,
        escalated: mine.filter((r) => r.escalated).length,
        cloudUsd: round(mine.reduce((s, r) => s + (r.cloudUsd ?? 0), 0), 6),
        wallSecMedian: median(mine.map((r) => r.wallSec ?? 0)),
      };
    }
    return { task, arms: cell };
  });
  return { arms, perTask };
}

const usdText = (v) => (v === null || v === undefined ? "n/a" : `$${v.toFixed(4)}`);

/** Markdown tables for the summary. Pure. */
export function renderMarkdown(summary, meta = {}) {
  const out = ["# Local-first cascade bench (ATO-2434)", ""];
  if (meta.runId) out.push(`run ${meta.runId}${meta.agentSha ? `, agent ${meta.agentSha}` : ""}${meta.cloudModel ? `, cloud ${meta.cloudModel}` : ""}`, "");
  const arms = Object.keys(summary.arms);
  out.push("| arm | pass | escalated | escalated and passed | cloud USD total | USD per run | USD per pass | median wall s |");
  out.push("|---|---|---|---|---|---|---|---|");
  for (const arm of arms) {
    const a = summary.arms[arm];
    out.push(
      `| ${arm} | ${a.passed}/${a.runs} (${Math.round(a.passRate * 100)}%) | ${a.escalated} (${Math.round(a.escalationRate * 100)}%) | ${a.escalatedPassed} | ${usdText(a.cloudUsdTotal)} | ${usdText(a.cloudUsdPerRun)} | ${usdText(a.cloudUsdPerPass)} | ${a.wallSecMedian ?? "n/a"} |`,
    );
  }
  const reasons = arms.filter((arm) => Object.keys(summary.arms[arm].escalationReasons).length > 0);
  if (reasons.length) {
    out.push("", "Why turns left the local model:", "");
    for (const arm of reasons) {
      const parts = Object.entries(summary.arms[arm].escalationReasons).map(([k, v]) => `${k} ${v}`);
      out.push(`- ${arm}: ${parts.join(", ")}`);
    }
  }
  const unpriced = arms.filter((arm) => summary.arms[arm].unpricedCloudCalls > 0);
  for (const arm of unpriced) {
    out.push("", `Note: ${arm} made ${summary.arms[arm].unpricedCloudCalls} cloud calls with no known price; its USD is a lower bound.`);
  }
  out.push("", "| task | " + arms.join(" | ") + " |", "|---|" + arms.map(() => "---|").join(""));
  for (const t of summary.perTask) {
    const cells = arms.map((arm) => {
      const c = t.arms[arm];
      if (!c || c.runs === 0) return "";
      const esc = c.escalated > 0 ? `, esc ${c.escalated}` : "";
      return `${c.passed}/${c.runs}${esc}, ${usdText(c.cloudUsd)}, ${c.wallSecMedian ?? "?"}s`;
    });
    out.push(`| ${t.task} | ${cells.join(" | ")} |`);
  }
  return `${out.join("\n")}\n`;
}

function main() {
  const args = process.argv.slice(2);
  const path = args.find((a) => !a.startsWith("--"));
  if (!path) throw new Error("usage: summary.mjs <results.jsonl> [--out <dir>]");
  const outIdx = args.indexOf("--out");
  const outDir = resolve(outIdx >= 0 ? args[outIdx + 1] : dirname(path));
  const rows = parseJsonl(readFileSync(path, "utf8"));
  let meta = {};
  try {
    meta = JSON.parse(readFileSync(join(dirname(path), "environment.json"), "utf8"));
  } catch {
    /* summary without the environment line */
  }
  const summary = summarize(rows);
  writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const md = renderMarkdown(summary, meta);
  writeFileSync(join(outDir, "summary.md"), md);
  process.stdout.write(md);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`cascade summary: ${err.message}\n`);
    process.exit(2);
  }
}
