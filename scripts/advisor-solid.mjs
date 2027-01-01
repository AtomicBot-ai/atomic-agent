// Engineering-CAD 0.4.5 expresses feature lists in four different ways.
// The adapter projects the declared count to labelled positions when no
// identities exist. Never infer CAD operation IDs from those positions.
// The caller supplies digests measured independently on authorised files.
export function solidReceipt(source, artifacts) {
  const { files, report_path, ...build } = source;
  const f = build.features;
  if (Number.isSafeInteger(f) && f > 0 && f <= 65536) {
    build.features = Array.from({ length: f }, (_, i) => ({ id: "ordinal-" + (i + 1), ordinalOnly: true }));
  } else if (Array.isArray(f)) {
    build.features = f.map((row) => {
      if (typeof row === "string") return { id: row };
      if (row && Number.isSafeInteger(row.id)) return { ...row, id: String(row.id) };
      return row;
    });
  } else throw Error("Missing feature list");
  if (Array.isArray(source.bbox)) {
    if (source.bbox.length !== 6) throw Error("Invalid bounding box");
    build.bbox = { min: source.bbox.slice(0, 3), max: source.bbox.slice(3) };
  }
  return { schema: "fusion.solid/1", unit: "mm", build, artifacts };
}
