import { it, expect, describe, vi, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adjudicate, question, runReview, step, TransportFailure, type Channel } from "./review-phases.js";
import { assembleDossier, freezePlan, sha } from "./review-contract.js";
import { inspectPython, splitFragment, instruction } from "./review-python.js";
import { ReviewStore } from "./review-store.js";

const draft = {
  source: "runtime",
  cycleId: "N",
  scope: "offline",
  mode: "assisted",
  role: "build",
  mandate: "Verifica le quote.",
  instructions: { Worker: "produce-only", Judge: "assess-only", Review: "certify-only" },
  criteria: [
    { id: "A", reads: ["a.txt", "b.txt"], requirement: "complete" },
    { id: "B", reads: ["b.txt"], requirement: "confirmed" },
  ],
} as const;
function fixture() {
  const plan = { ...draft, criteria: draft.criteria.map((x) => ({ ...x, reads: [...x.reads] })) };
  return assembleDossier(plan, [
    { name: "a.txt", text: "diametro 24" },
    { name: "b.txt", text: "altezza 45" },
  ]);
}
const a = { file: "a.txt", quote: "diametro" },
  b = { file: "b.txt", quote: "altezza" };
const verdict = (quotes = [a, b]) =>
  JSON.stringify({
    items: [
      { id: "A", grade: "PASS", reason: "matched", quotes },
      { id: "B", grade: "PASS", reason: "ok", quotes: [b] },
    ],
  });
const { plan, data } = fixture();
const snap = freezePlan(plan, data);
it.each(["Worker", "Judge", "Review"] as const)("isolates %s instructions", (phase) => {
  const q = question(snap, phase, "opaque-answer", true);
  for (const [role, text] of Object.entries(draft.instructions))
    expect(q.prompt.includes(text)).toBe(role === phase);
  expect(q.prompt.includes("opaque-answer")).toBe(phase === "Judge");
  expect(q.prompt.includes("citazioni")).toBe(phase !== "Worker");
});
it("accounts for documents referenced only by a reviewer", () => {
  const instructions = { Judge: "secondo private.txt" };
  const x = assembleDossier(
    { ...draft, instructions, criteria: [{ id: "Q", reads: ["a.txt"], requirement: "review" }] },
    [{ name: "a.txt", text: "only" }],
  );
  expect(x.plan.criteria[0]!.reads).toContain("private.txt");
  expect(() => freezePlan(x.plan, x.data)).toThrow();
  expect(() => freezePlan({ ...plan, instructions }, data)).toThrow();
  expect(() => freezePlan({ ...plan, instructions: { Judge: " " } }, data)).toThrow();
  expect(() =>
    freezePlan(
      { ...plan, instructions: { ...instructions, channel: "escape" } as typeof instructions },
      data,
    ),
  ).toThrow();
});
it.each(["Judge", "Review"] as const)("binds %s schema and rechecks independent evidence", (role) => {
  const q = question(snap, role, "answer");
  expect(q.schema).toMatchObject({
    properties: {
      items: {
        minItems: 2,
        maxItems: 2,
        prefixItems: [
          {
            properties: {
              id: { enum: ["A"] },
              quotes: {
                minItems: 2,
                maxItems: 2,
                prefixItems: [
                  { properties: { file: { enum: ["a.txt"] } } },
                  { properties: { file: { enum: ["b.txt"] } } },
                ],
              },
            },
          },
          {
            properties: {
              id: { enum: ["B"] },
              quotes: { minItems: 1, maxItems: 1, items: { properties: { file: { enum: ["b.txt"] } } } },
            },
          },
        ],
      },
    },
  });
  expect(adjudicate(snap, role, verdict()).approved).toBe(true);
  for (const bad of [[a], [b, b], [a, b, b], [a, { ...b, quote: a.quote }], [a, { ...b, file: "x" }]])
    expect(() => adjudicate(snap, role, verdict(bad))).toThrow();
});
const win = process.platform === "win32";
const exe = spawnSync(win ? "where.exe" : "which", [win ? "python.exe" : "python3"], {
  encoding: "utf8",
}).stdout?.split(/\r?\n/)[0];
const p = {
  file: "case.py",
  functions: { v: ["x"], area: ["r"] },
  imports: [],
  maxLines: 6,
  tests: ["nominal", "offset"],
};
const code = "def v(x): return x\n\ndef area(r): return r*r\n";
const rootPaths: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of rootPaths.splice(0)) rmSync(root, { recursive: true, force: true });
});
function setup() {
  vi.stubEnv("ATOMIC_ADVISOR_PYTHON", exe);
  const root = mkdtempSync(join(tmpdir(), "review-"));
  rootPaths.push(root);
  const store = new ReviewStore(root, root);
  const id = store.create({ ...plan, python: p }, data);
  const signal = new AbortController().signal;
  const prompts: string[] = [];
  const channel = (src: string, stop = "stop"): Channel => ({
    provider: "fixture",
    model: "m",
    send: async (q) => {
      prompts.push(q.prompt);
      return { content: q.phase === "Worker" ? src : verdict(), stop };
    },
  });
  return { store, id, signal, channel, prompts };
}
describe.skipIf(!exe)("repair contracts", () => {
  it("counts blank lines and discards an exhausted prefix", () => {
    vi.stubEnv("ATOMIC_ADVISOR_PYTHON", exe);
    const raw = "def v(x): return x\r\n\r\n";
    const cut = splitFragment(raw + "def area(r): return (", p);
    expect(cut).toMatchObject({ remaining: 4, used: 2, first: "area" });
    expect(instruction(p, cut)).toContain("Remaining lines: 4");
    expect(splitFragment(raw + "\n".repeat(4) + "def area(r):", p)).toBeUndefined();
    expect(() => inspectPython(code.replaceAll("\n", "\r") + "\r".repeat(8) + "#", p)).toThrow(/line limit/);
  });
  it.each([
    ["def area(r): return (", "line 1"],
    ["import os\n" + code, "Import outside"],
    [code.replace("(r)", "(b)"), "wrong signature"],
    [code + "#\n".repeat(4), "8 lines, maximum 6"],
  ])("diagnoses %s without propagating snippets", async (broken, reason) => {
    const { store, id, signal, channel, prompts } = setup();
    await step(store, id, channel(broken + " #private-do-not-repeat"), signal);
    const end = await runReview(store, id, channel(code), signal);
    expect(end.state).toBe("testing");
    expect(prompts[1]).toContain(reason);
    expect(prompts[1]).not.toContain("private-do-not-repeat");
    expect(prompts[2]).not.toContain(reason);
  });
  it("keeps a continuation intact across a rate limit", async () => {
    const { store, id, signal, channel, prompts } = setup();
    await step(store, id, channel("def v(x): return x\n\ndef area(r): return (", "length"), signal);
    await step(
      store,
      id,
      {
        ...channel(""),
        send: async () => {
          throw new TransportFailure(429, "busy");
        },
      },
      signal,
    );
    const result = await runReview(store, id, channel("def area(r): return r*r\n"), signal);
    expect(prompts[1]).toContain("Remaining lines: 4");
    expect(result.state).toBe("testing");
    expect(store.view(id).reports.Worker?.response).toBe(code);
  });
  it.each(["fixed", "identical", "second failure"])("rechecks a failed module (%s)", async (mode) => {
    const { store, id, signal, channel, prompts } = setup();
    await runReview(store, id, channel(code), signal);
    const results = { nominal: "ok", offset: "failed" };
    const evidence = { results, sha256: sha(code) };
    expect(() => store.failTests(id, { ...evidence, sha256: sha("other") })).toThrow();
    expect(() => store.failTests(id, { ...evidence, results: { offset: "failed" } })).toThrow();
    expect(() => store.failTests(id, { ...evidence, results: { ...results, offset: "ok" } })).toThrow();
    store.failTests(id, evidence);
    expect(store.view(id).reports.Judge).toBeUndefined();
    expect(() => store.exportPython(id)).toThrow();
    const changed = mode === "identical" ? code : code.replace("r*r", "3.14*r*r");
    const end = await runReview(store, id, channel(changed), signal);
    expect(prompts[3]).toContain('Failed tests: ["offset"]');
    expect(end.state).toBe(mode === "identical" ? "held" : "testing");
    if (mode !== "identical") {
      expect(end.usage.entries).toHaveLength(6);
      expect(() => store.attest(id, { sha256: sha(code), results: { ...results, offset: "ok" } })).toThrow();
      if (mode === "fixed") {
        store.attest(id, { sha256: sha(changed), results: { ...results, offset: "ok" } });
        expect(store.exportPython(id).code).toBe(changed);
        return;
      }
      store.failTests(id, { ...evidence, sha256: sha(changed) });
    }
    expect(store.view(id).state).toBe("held");
    expect(() => store.exportPython(id)).toThrow();
  });
});
