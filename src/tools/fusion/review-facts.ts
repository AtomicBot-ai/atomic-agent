import { readJson, requireEvidence as check, shape, plain } from "./review-contract.js";
import type { Snapshot } from "./review-contract.js";

const scale = 1n << 1074n;
function scaled(v: unknown) {
  check(typeof v === "number" && Number.isFinite(v), "binary64 required");
  const buffer = Buffer.alloc(8);
  buffer.writeDoubleBE(Math.abs(v));
  const bits = buffer.readBigUInt64BE();
  const fraction = bits & ((1n << 52n) - 1n);
  const exp = bits >> 52n;
  return exp === 0n ? fraction : ((1n << 52n) | fraction) << (exp - 1n);
}
export function axisStatus(axis: unknown) {
  check(Array.isArray(axis) && axis.length === 3, "three components required");
  const norm = axis.map(scaled).reduce((n, x) => n + x * x, 0n);
  const eps = scaled(1e-9);
  return norm >= (scale - eps) ** 2n && norm <= (scale + eps) ** 2n
    ? { status: "resolved", paths: [] }
    : { status: "invalid", paths: ["/frames/0/rotation/axis"] };
}
export function receipt(text: string, name: string, features: number) {
  const { tokens, value } = readJson(text);
  check(value && typeof value === "object" && !Array.isArray(value), "receipt required");
  const v = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(features) &&
    features > 0 &&
    v.case === name &&
    v.cad_verified === true &&
    tokens.get("/features") === String(features) &&
    tokens.get("/bodies") === "0" &&
    tokens.get("/docs_after") === "0"
  );
}
function map(v: unknown): Record<string, unknown> {
  check(v && typeof v === "object" && !Array.isArray(v), "object expected");
  return v as Record<string, unknown>;
}
function equal(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function matchResponse(text: string, reference: string) {
  const { value: a, tokens: ta } = readJson(text),
    { value: b, tokens: tb } = readJson(reference);
  const fields = Object.keys(map(b)),
    actual = map(a);
  check(fields.length > 0 && Object.keys(actual).length === fields.length, "wrong output fields");
  return (
    fields.every((key) => Object.hasOwn(actual, key) && equal(actual[key], map(b)[key])) &&
    ta.size === tb.size &&
    [...tb].every(([key, v]) => ta.get(key) === v)
  );
}

export function technical(s: Snapshot) {
  const raw = Buffer.from(s.data);
  function source(name: string) {
    const f = s.plan.files.find((x) => x.name === name);
    check(f, "missing technical source");
    return raw.subarray(f.offset, f.offset + f.bytes).toString("utf8");
  }
  if (s.plan.outputReference) {
    const ref = source(s.plan.outputReference);
    check(matchResponse(ref, ref), "malformed output reference");
  }
  const specs = s.plan.checks ?? [];
  check(Array.isArray(specs) && specs.length <= 1024, "invalid check list");
  if (s.plan.scope === "native" && s.plan.source === "runtime") {
    check(
      specs.some((f) => f.kind === "receipt") && specs.some((f) => f.kind === "suite"),
      "native receipt and test suite required",
    );
  }
  return specs.map((spec) => {
    const v = source(spec.file);
    let ok = false;
    const differences: string[] = [];
    switch (spec.kind) {
      case "axis":
      case "gap": {
        shape(spec, ["file", "kind"]);
        const rows = readJson(v).value;
        check(Array.isArray(rows) && rows.length > 0, "empty samples");
        const seen = new Set<string>();
        for (const row of rows) {
          check(
            (plain(row.id, 128) || Number.isSafeInteger(row.id)) && !seen.has(String(row.id)),
            "duplicate sample",
          );
          seen.add(String(row.id));
          const obs = map(row.observed);
          if (spec.kind === "axis") {
            const exp = axisStatus(row.inputs.axis);
            if (exp.status !== obs.status || !equal(exp.paths, obs.paths)) differences.push(String(row.id));
          } else if (scaled(row.inputs.shift) <= scaled(1e-8) !== obs.G0) differences.push(String(row.id));
        }
        ok = !differences.length;
        break;
      }
      case "receipt":
        shape(spec, ["file", "kind", "case", "features"]);
        check(plain(spec.case, 128), "missing expected case");
        ok = receipt(v, spec.case, spec.features);
        break;
      case "series": {
        shape(spec, ["file", "kind", "expected"]);
        const reference = source(spec.expected);
        check(spec.file !== spec.expected && reference !== v, "independent series required");
        const rows = readJson(v).value,
          targets = readJson(reference).value;
        check(Array.isArray(rows) && Array.isArray(targets) && targets.length > 0, "invalid series");
        const indexed = new Map<string, Record<string, unknown>>();
        for (const row of rows) {
          check(
            (plain(row.id, 128) || Number.isSafeInteger(row.id)) && !indexed.has(String(row.id)),
            "duplicate sample",
          );
          indexed.set(String(row.id), map(row.observed));
        }
        const checked = new Set<string>();
        for (const target of targets) {
          const id = String(target.id);
          check(
            (plain(target.id, 128) || Number.isSafeInteger(target.id)) && !checked.has(id),
            "invalid reference id",
          );
          checked.add(id);
          const expected = Object.entries(map(target.expected)),
            actual = indexed.get(id);
          check(expected.length > 0, "missing independent measurement");
          if (!actual || expected.some(([k, v]) => !Object.hasOwn(actual, k) || !equal(v, actual[k])))
            differences.push(id);
          indexed.delete(id);
        }
        differences.push(...indexed.keys());
        ok = !differences.length;
        break;
      }
      case "suite":
      case "fields": {
        shape(spec, ["file", "kind", "expected"]);
        check(
          spec.file !== spec.expected && v !== source(spec.expected),
          "expected input must be independent",
        );
        const actual = readJson(v),
          expected = readJson(source(spec.expected));
        const obs = map(actual.value),
          ref = map(expected.value);
        if (spec.kind === "suite") {
          shape(obs, ["rows", "tests", "flags"]);
          const ids = map(obs.rows),
            want = map(ref.rows);
          check(
            Object.keys(want).length > 0 &&
              Array.isArray(ref.flags) &&
              (s.plan.scope === "offline" || ref.flags.length > 0) &&
              ref.flags.every((f) => plain(f, 128)) &&
              new Set(ref.flags).size === ref.flags.length,
            "invalid expected suite",
          );
          const allowed = s.plan.scope === "native" ? ["ok"] : ["ok", "skipped"];
          check(
            Object.values(want).every((t) => allowed.includes(String(t)) && typeof t === "string"),
            "invalid expected statuses",
          );
          for (const k of new Set([...Object.keys(want), ...Object.keys(ids)])) {
            if (!Object.hasOwn(want, k) || !Object.hasOwn(ids, k) || want[k] !== ids[k]) differences.push(k);
          }
          ok =
            !differences.length &&
            actual.tokens.get("/tests") === String(Object.keys(want).length) &&
            Array.isArray(obs.flags) &&
            equal([...obs.flags].sort(), [...ref.flags].sort());
        } else {
          check(Object.keys(ref).length > 0, "empty expected data");
          for (const [k, val] of Object.entries(ref)) {
            const key = "/" + k.replaceAll("~", "~0").replaceAll("/", "~1");
            if (
              !Object.hasOwn(obs, k) ||
              !equal(obs[k], val) ||
              actual.tokens.get(key) !== expected.tokens.get(key)
            )
              differences.push(k);
          }
          ok = !differences.length;
        }
        break;
      }
      default:
        throw new Error("Evidence: unsupported verifier");
    }
    return { kind: spec.kind, file: spec.file, ok, differences };
  });
}
