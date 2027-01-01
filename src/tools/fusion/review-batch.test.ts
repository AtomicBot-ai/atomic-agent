import { it, expect } from "vitest";
import { alignRows, validateBatch, type Batch } from "./review-batch.js";
import { checkAdapter } from "./review-adapter.js";
import { assembleDossier, freezePlan, sha, evidenceView } from "./review-contract.js";
import { adjudicate, question } from "./review-phases.js";
const p: Batch = {
  ids: ["04", "01"],
  order: "by-id",
  codes: ["H", "D"],
  unit: "mm",
  derived: [{ rule: "pitch", id: "04", code: "H", index: 0, a: -30, b: 2 }],
};
const a = { id: "04", codice: "H", quote: [-15] },
  b = { id: "01", codice: "D", quote: [20] };
const msg = (...rows: unknown[]) => JSON.stringify({ rows });
it.each([
  msg(a),
  msg(a, a),
  msg(a, { ...b, id: "02" }),
  msg(a, { ...b, id: 1 }),
  msg(a, { ...b, quote: ["20"] }),
  msg(a, { ...b, extra: 1 }),
  msg(a, b).replace('"id":', '"id":1,"id":'),
])("reject malformed rows %s", (raw) => expect(() => alignRows(raw, p)).toThrow());
it("keeps the original order visible and only reorders when authorised", () => {
  const reverse = msg(b, a);
  expect(() => alignRows(reverse, { ...p, order: "exact" })).toThrow();
  expect(validateBatch(reverse, p)).toEqual({ ordered: false, aligned: [a, b], differences: [] });
  expect(() => validateBatch(msg({ ...a, quote: [15] }, b), p)).toThrow();
});
it("checks private keys without exposing them", () => {
  const { plan, data } = assembleDossier(
    {
      cycleId: "R1",
      scope: "offline",
      mode: "assisted",
      source: "runtime",
      mandate: "convert",
      batch: { ...p, privateKey: "key.json" },
      criteria: [{ id: "A", reads: ["req.txt"], requirement: "convert all" }],
    },
    [
      { name: "req.txt", text: "input" },
      { name: "key.json", text: msg(a, b) },
    ],
  );
  const s = freezePlan(plan, data);
  expect(question(s, "Worker", undefined).prompt).not.toContain("-15");
  expect(() => evidenceView(s, ["key.json"])).toThrow();
  expect(adjudicate(s, "Worker", msg(b, a)).approved).toBe(true);
  expect(() => adjudicate(s, "Worker", msg(a, { ...b, quote: [21] }))).toThrow();
});
it.each([6, 8, 10, "6", null])("qualifies without interpolation %s", (value) => {
  const fields = { tool: "L2", revision: "G38", parameter: "d", unit: "mm" as const };
  expect(
    checkAdapter(
      { kind: "capability", file: "req", ...fields, allowed: [6, 10] },
      JSON.stringify({ ...fields, value }),
    ).ok,
  ).toBe(value === 6 || value === 10);
});
it("requires a solid rebuild and independently bound exports", () => {
  const artifacts = { step: sha("a"), sldprt: sha("b") };
  const build = {
    source_sha256: sha("input"),
    mode: "STRICT",
    status: "ok",
    cad_verified: true,
    features: [{ id: "s" }],
    bodies: 1,
    bbox: { min: [0, 0, 0], max: [1, 1, 1] },
    volume_mm3: 1,
  };
  const run = (delta: object, files = artifacts) =>
    checkAdapter(
      { kind: "nativePart", file: "part", sourceSha256: sha("input"), features: 1, bodies: 1, artifacts },
      JSON.stringify({
        schema: "fusion.solid/1",
        unit: "mm",
        build: { ...build, ...delta },
        artifacts: files,
      }),
    );
  expect(run({}).ok).toBe(true);
  for (const x of [
    { bodies: 0 },
    { mode: "relaxed" },
    { features: [] },
    { cad_verified: false },
    { source_sha256: sha("bad") },
    { volume_mm3: -1 },
    { bbox: null },
  ])
    expect(run(x).ok).toBe(false);
  expect(run({}, { ...artifacts, step: sha("other") }).ok).toBe(false);
});
