import { requireEvidence as check, shape, readJson, label } from "./review-contract.js";
export type Batch = {
  ids: string[];
  order: "exact" | "by-id";
  codes: string[];
  unit: "mm";
  privateKey?: string;
  derived?: Array<{
    id: string;
    code: string;
    index: number;
    rule: "pitch" | "radius" | "half-difference";
    a: number;
    b: number;
  }>;
};
type Row = { id: string; codice: string; quote: number[] };
export function batchSchema(p: Batch) {
  shape(p, ["ids", "order", "codes", "privateKey", "unit", "derived"]);
  for (const values of [p.ids, p.codes]) {
    check(
      Array.isArray(values) &&
        values.length > 0 &&
        values.length <= 256 &&
        values.every((x) => typeof x === "string" && /^[\w.-]{1,64}$/.test(x)) &&
        new Set(values).size === values.length,
      "invalid ID or code",
    );
  }
  check(p.unit === "mm" && ["exact", "by-id"].includes(p.order), "invalid batch policy");
  check(p.privateKey === undefined || label(p.privateKey), "invalid private key file");
  if (p.derived !== undefined) {
    check(Array.isArray(p.derived) && p.derived.length <= 1024, "invalid derived list");
    const seen = new Set<string>();
    for (const spec of p.derived) {
      shape(spec, ["id", "code", "index", "rule", "a", "b"]);
      const key = spec.id + "/" + spec.index;
      check(
        !seen.has(key) &&
          p.ids.includes(spec.id) &&
          p.codes.includes(spec.code) &&
          Number.isSafeInteger(spec.index) &&
          spec.index >= 0 &&
          spec.index < 64 &&
          Number.isFinite(spec.a) &&
          Number.isFinite(spec.b) &&
          ["pitch", "radius", "half-difference"].includes(spec.rule) &&
          (spec.rule === "pitch"
            ? spec.b > 0
            : spec.rule === "radius"
              ? spec.a > 0 && spec.b === 0
              : spec.a > spec.b && spec.b >= 0),
        "invalid derivation",
      );
      seen.add(key);
    }
  }
  return {
    type: "object",
    properties: {
      rows: {
        type: "array",
        minItems: p.ids.length,
        maxItems: p.ids.length,
        items: {
          type: "object",
          properties: {
            id: { type: "string", enum: p.ids },
            codice: { type: "string", enum: p.codes },
            quote: { type: "array", maxItems: 64, items: { type: "number" } },
          },
          required: ["id", "codice", "quote"],
          additionalProperties: false,
        },
      },
    },
    required: ["rows"],
    additionalProperties: false,
  };
}
export function batchHint(p: Batch) {
  return (
    "Solo JSON {rows:[{id,codice,quote}]}. ID come stringhe, una volta ciascuno, in questo ordine: " +
    JSON.stringify(p.ids) +
    ". Quote in mm. Mantieni i segni. Il passo è il dislivello firmato diviso per il numero di giri. Il raggio è metà diametro. La semidifferenza è (maggiore - minore)/2. Non arrotondare ai valori di catalogo."
  );
}
export function alignRows(text: string, p: Batch) {
  batchSchema(p);
  const obj = readJson(text).value;
  shape(obj, ["rows"]);
  check(Array.isArray(obj.rows) && obj.rows.length === p.ids.length, "incomplete batch");
  const rows = new Map<string, Row>();
  let ordered = true;
  for (const [index, row] of obj.rows.entries()) {
    shape(row, ["id", "codice", "quote"]);
    check(
      typeof row.id === "string" && p.ids.includes(row.id) && !rows.has(row.id),
      "duplicate or unexpected ID",
    );
    check(
      typeof row.codice === "string" &&
        p.codes.includes(row.codice) &&
        Array.isArray(row.quote) &&
        row.quote.length <= 64 &&
        row.quote.every(Number.isFinite),
      "invalid typed values",
    );
    if (row.id !== p.ids[index]) ordered = false;
    rows.set(row.id, row as Row);
  }
  check(ordered || p.order === "by-id", "wrong sequence");
  const aligned = p.ids.map((id) => rows.get(id)!);
  const differences: string[] = [];
  for (const x of p.derived ?? []) {
    const expected = x.rule === "pitch" ? x.a / x.b : x.rule === "radius" ? x.a / 2 : (x.a - x.b) / 2;
    const row = rows.get(x.id)!;
    if (row.codice !== x.code || row.quote[x.index] !== expected) differences.push(x.id);
  }
  return { ordered, aligned, differences };
}
export function validateBatch(text: string, p: Batch, key?: string) {
  const out = alignRows(text, p);
  check(!out.differences.length, "derived number mismatch");
  if (p.privateKey !== undefined) {
    check(key !== undefined, "missing private reference");
    const ref = alignRows(key, { ...p, order: "by-id" });
    check(
      !ref.differences.length &&
        ref.aligned.every((r, i) => {
          const got = out.aligned[i]!;
          return (
            r.codice === got.codice &&
            r.quote.length === got.quote.length &&
            r.quote.every((q, j) => q === got.quote[j])
          );
        }),
      "batch content mismatch",
    );
  }
  return out;
}
