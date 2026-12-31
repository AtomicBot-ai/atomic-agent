import type { Plan, Snapshot } from "./review-contract.js";
import { requireEvidence as check, label, plain, readJson, shape } from "./review-contract.js";

export type Measure = {
  kind: "measure";
  criterion: string;
  property: "dimension" | "volume" | "local" | "dependency" | "value";
  file: string;
  path: string[];
  unit: "mm" | "mm3" | "count" | "boolean" | "scalar";
  expected: number | boolean;
  tolerance: number;
};

const sensitive = [
  [
    "local",
    /\b(?:scarto locale|differenza simmetrica|symmetric difference|posizion[ei] (?:dei |del )?for[oi]|hole (?:position|location)s?)\b/i,
  ],
  [
    "dependency",
    /\b(?:quota (?:deve (?:essere|restare) )?(?:collegata|pilotata)|dipendenza parametrica|driving dimension|parametric dependency)\b/i,
  ],
] as const;
export type Finding = {
  kind: string;
  file: string;
  ok: boolean;
  differences: string[];
  criterion?: string;
  actual?: number | boolean;
  expected?: number | boolean;
  unit?: string;
  tolerance?: number;
};
export function missingProofs(plan: Plan, exactLocal = new Set<string>()): Finding[] {
  if (plan.source !== "runtime") return [];
  const gaps: Finding[] = [];
  for (const c of plan.criteria) {
    const rules = (plan.checks ?? []).filter(
      (s): s is Measure => s.kind === "measure" && s.criterion === c.id,
    );
    const missing = (name: string) =>
      gaps.push({
        kind: "missing-proof",
        file: c.reads[0]!,
        ok: false,
        criterion: c.id,
        differences: [name],
      });
    if (
      plan.role === "build" &&
      !plan.python &&
      /\bpython\b|\.py\b/i.test(plan.mandate + " " + c.requirement)
    )
      missing("Python contract");
    if (plan.assurance === "measured" && !rules.length) missing("measurement");
    for (const [property, exp] of sensitive) {
      const required =
        exp.test(c.requirement) ||
        (exp.test(plan.mandate) && !plan.criteria.some((t) => exp.test(t.requirement)));
      if (property === "local" && plan.assurance !== "measured" && c.reads.some((f) => exactLocal.has(f)))
        continue;
      if (required && !rules.some((t) => t.property === property)) missing(property);
    }
  }
  return gaps;
}
export function measure(s: Snapshot, spec: Measure, text: string): Finding {
  shape(spec, ["kind", "criterion", "property", "file", "path", "unit", "expected", "tolerance"]);
  check(
    label(spec.criterion) &&
      s.plan.criteria.some((c) => c.id === spec.criterion && c.reads.includes(spec.file)),
    "measurement must be read by its criterion",
  );
  check(
    ["dimension", "volume", "local", "dependency", "value"].includes(spec.property) &&
      ["mm", "mm3", "count", "boolean", "scalar"].includes(spec.unit),
    "invalid measurement type",
  );
  check(
    Array.isArray(spec.path) &&
      spec.path.length > 0 &&
      spec.path.length <= 24 &&
      spec.path.every((x) => plain(x, 128)),
    "invalid measurement path",
  );
  const bool = spec.unit === "boolean";
  const tol = spec.tolerance,
    expected = spec.expected;
  check(
    Number.isFinite(tol) &&
      tol >= 0 &&
      (bool ? typeof expected === "boolean" && tol === 0 : Number.isFinite(expected)),
    "invalid measurement target",
  );
  if (spec.property === "volume") check(spec.unit === "mm3", "volume unit");
  if (spec.property === "dimension") check(spec.unit === "mm", "length unit");
  if (spec.property === "dependency")
    check(bool && expected === true, "dependency evidence must be positive");
  if (spec.property === "local")
    check((spec.unit === "mm" || spec.unit === "mm3") && expected === 0, "expected zero local error");
  if (spec.unit === "count")
    check(Number.isSafeInteger(expected) && Number(expected) >= 0 && tol === 0, "invalid count");
  let x: unknown = readJson(text).value;
  for (const key of spec.path) {
    if (
      !x ||
      typeof x !== "object" ||
      !Object.hasOwn(x, key) ||
      (Array.isArray(x) && !/^(0|[1-9]\d*)$/.test(key))
    ) {
      x = undefined;
      break;
    }
    x = (x as Record<string, unknown>)[key];
  }
  const field = spec.path.at(-1)!;
  const unit = field.endsWith("_mm3") ? "mm3" : field.endsWith("_mm") ? "mm" : undefined;
  check(!unit || unit === spec.unit, "unit conflict");
  // A boolean volume summary or a scalar cannot stand in for local evidence.
  if (spec.property === "local")
    check(
      /(?:local|symmetr|simmetric|hole|for[oi]|distance|scarto|position|peak|deviation)/i.test(field) &&
        unit !== undefined,
      "local measurement required",
    );
  const ok = bool
    ? x === expected
    : typeof x === "number" &&
      Number.isFinite(x) &&
      (spec.property !== "local" || x >= 0) &&
      Math.abs(x - Number(expected)) <= tol;
  return {
    kind: spec.kind,
    criterion: spec.criterion,
    file: spec.file,
    ok,
    unit: spec.unit,
    expected,
    tolerance: tol,
    actual: typeof x === "number" || typeof x === "boolean" ? x : undefined,
    differences: ok ? [] : [spec.path.join(".") + (x === undefined ? ":missing" : ":mismatch")],
  };
}
