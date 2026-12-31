import { requireEvidence as check, shape, readJson, label } from "./review-contract.js";
type Capability = {
  kind: "capability";
  file: string;
  tool: string;
  revision: string;
  parameter: string;
  unit: "mm";
  allowed: number[];
};
type NativePart = {
  kind: "nativePart";
  file: string;
  sourceSha256: string;
  features: number;
  bodies: 1;
  artifacts: { step: string; sldprt: string };
};
export type AdapterCheck = Capability | NativePart;
const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export function checkAdapter(spec: AdapterCheck, raw: string) {
  const row = readJson(raw).value;
  const differences: string[] = [];
  if (spec.kind === "capability") {
    shape(spec, ["kind", "file", "tool", "revision", "parameter", "unit", "allowed"]);
    check(
      [spec.tool, spec.revision, spec.parameter].every((x) => label(x)) &&
        spec.unit === "mm" &&
        Array.isArray(spec.allowed) &&
        spec.allowed.length > 0 &&
        spec.allowed.length <= 4096 &&
        spec.allowed.every(Number.isFinite) &&
        new Set(spec.allowed).size === spec.allowed.length,
      "invalid qualified catalogue",
    );
    shape(row, ["tool", "revision", "parameter", "unit", "value"]);
    for (const key of ["tool", "revision", "parameter", "unit"] as const)
      if (row[key] !== spec[key]) differences.push(key);
    if (typeof row.value !== "number" || !Number.isFinite(row.value)) differences.push("missing-value");
    else if (!spec.allowed.includes(row.value)) differences.push("unsupported-value");
  } else {
    shape(spec, ["kind", "file", "sourceSha256", "features", "bodies", "artifacts"]);
    shape(spec.artifacts, ["step", "sldprt"]);
    check(
      spec.bodies === 1 &&
        Number.isSafeInteger(spec.features) &&
        spec.features > 0 &&
        digest(spec.sourceSha256) &&
        digest(spec.artifacts.step) &&
        digest(spec.artifacts.sldprt) &&
        spec.artifacts.step !== spec.artifacts.sldprt,
      "invalid solid contract",
    );
    shape(row, ["schema", "build", "artifacts", "unit"]);
    check(
      row.schema === "fusion.solid/1" &&
        row.unit === "mm" &&
        row.build &&
        typeof row.build === "object" &&
        !Array.isArray(row.build),
      "invalid solid evidence",
    );
    const b = row.build as Record<string, unknown>;
    if (b.status !== "ok" || b.cad_verified !== true || b.mode !== "STRICT") differences.push("rebuild");
    if (b.source_sha256 !== spec.sourceSha256) differences.push("source");
    if (
      !Array.isArray(b.features) ||
      b.features.length !== spec.features ||
      b.features.some((f) => !f || typeof f.id !== "string" || !f.id) ||
      new Set(b.features.map((f) => f.id)).size !== spec.features
    )
      differences.push("features");
    if (b.bodies !== 1) differences.push("bodies");
    if (typeof b.volume_mm3 !== "number" || !Number.isFinite(b.volume_mm3) || b.volume_mm3 <= 0)
      differences.push("volume");
    const bounds = b.bbox as { min: number[]; max: number[] } | undefined;
    if (
      !bounds ||
      ![bounds.min, bounds.max].every(
        (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite),
      ) ||
      !bounds.min.every((x, i) => x < bounds.max[i]!)
    )
      differences.push("bbox");
    const proofs = row.artifacts as Record<string, string> | undefined;
    for (const k of ["step", "sldprt"] as const) if (proofs?.[k] !== spec.artifacts[k]) differences.push(k);
  }
  return { kind: spec.kind, file: spec.file, ok: !differences.length, differences };
}
