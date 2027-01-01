// Exact arithmetic on bounded, plain decimal inputs. Unsupported formats
// fail closed instead of silently rounding a dimension or guessing a unit.
export type TechnicalKind = "column" | "field" | "tolerance" | "identical";
type TechnicalRule = { kind: TechnicalKind; paths: string[]; output: string; field?: string };

export function technicalRule(text: string): TechnicalRule | undefined {
  const column = /^(?:read all of|leggi integralmente) ([\w./-]+\.(?:csv|md)) (?:and write the sum of column|e scrivi la somma della colonna) ([a-z_]\w*) (?:to|in) ([\w./-]+)\. (?:reply with that number|rispondi con quel numero)\.?$/i.exec(text);
  if (column) return {kind:"column", paths:[column[1]!], field:column[2]!, output:column[3]!};
  const field = /^(?:read all of|leggi integralmente) ([\w./-]+\.json) (?:and write the numeric value of|e scrivi il valore numerico di) ([a-z_]\w*) (?:to|in) ([\w./-]+)\. (?:reply with that number|rispondi con quel numero)\.?$/i.exec(text);
  if (field) return {kind:"field", paths:[field[1]!], field:field[2]!, output:field[3]!};
  // Bind an unconditional whole-file comparison only. Normalised JSON,
  // approximate equality and partial ranges are different operations.
  const identical=/^(?:read all of|leggi integralmente) ([\w./-]+) (?:and|e) ([\w./-]+) (?:and write PASS if (?:their contents match exactly character for character|the files are identical), otherwise FAIL, to|e scrivi PASS se i file sono identici, altrimenti FAIL, in) ([\w./-]+)\. (?:reply with the same result|rispondi con lo stesso risultato)\.?$/i.exec(text);
  if(identical && new Set(identical.slice(1).map(s=>s.toLowerCase())).size===3&&
      text.includes(" PASS ")&&text.includes(" FAIL, ")){
    return {kind:"identical",paths:[identical[1]!,identical[2]!],output:identical[3]!};
  }
  const tolerance = /^(?:read all of|leggi integralmente) ([\w./-]+\.json) (?:and|e) ([\w./-]+\.json) (?:and write PASS if actual_mm differs from nominal_mm by at most tolerance_mm, otherwise FAIL, to|e scrivi PASS se actual_mm differisce da nominal_mm di al massimo tolerance_mm, altrimenti FAIL, in) ([\w./-]+)\. (?:reply with the same result|rispondi con lo stesso risultato)\.?$/i.exec(text);
  if (tolerance && tolerance[1] !== tolerance[2] && text.includes(" PASS ") && text.includes(" FAIL, ")) {
    return {kind:"tolerance", paths:[tolerance[1]!, tolerance[2]!], output:tolerance[3]!};
  }
  return;
}

const scale = 1_000_000_000n;
function decimal(s: string): bigint | undefined {
  const m = /^(-?)(\d{1,32})(?:\.(\d{1,9}))?$/.exec(s);
  if (!m) return;
  const n = BigInt(m[2]!) * scale + BigInt((m[3] ?? "").padEnd(9, "0"));
  return m[1] ? -n : n;
}
function render(n: bigint): string {
  const abs = n < 0n ? -n : n;
  const tail = String(abs % scale).padStart(9, "0").replace(/0+$/, "");
  return (n < 0n ? "-" : "") + String(abs / scale) + (tail ? "." + tail : "");
}

// Restricted flat numeric JSON. Do not lose duplicate keys or coerce via Number.
function object(text: string) {
  const body = /^[ \t\r\n]*\{([^{}]+)\}[ \t\r\n]*$/.exec(text);
  if (!body) return;
  const values = new Map<string,bigint>();
  for (const pair of body[1]!.split(",")) {
    const m = /^[ \t\r\n]*"([A-Za-z_]\w*)"[ \t\r\n]*:[ \t\r\n]*(-?(?:0|[1-9]\d*)(?:\.\d+)?)[ \t\r\n]*$/.exec(pair);
    if (!m || values.has(m[1]!)) return;
    const value = decimal(m[2]!);
    if (value === undefined) return;
    values.set(m[1]!,value);
  }
  return values;
}

export function technicalValue(kind: TechnicalKind, path: string, lines: string[], field: string | undefined, first: boolean) {
  if (kind === "identical") return; // Requires verified whole-file hashes.
  if (kind === "column") {
    const md = /\.md$/i.test(path);
    const rows = [...lines];
    if (rows.at(-1) === "") rows.pop();
    if (rows.some(s => md ? !/^\|[^\\]*\|$/.test(s) : /["\r\n]/.test(s))) return;
    const cells = rows.map(s => (md ? s.slice(1,-1).split("|") : s.split(",")).map(c=>c.trim()));
    const header = cells.shift();
    if (!header || !field || !header.includes(field) || header.some(c=>!c) ||
        header.length !== new Set(header).size || cells.some(row=>row.length !== header.length)) return;
    if (md && !cells.shift()?.every(c=>/^:?-{3,}:?$/.test(c))) return;
    if (!cells.length) return;
    let sum = 0n;
    for (const row of cells) {
      const n = decimal(row[header.indexOf(field)]!);
      if (n === undefined) return;
      sum += n;
    }
    return render(sum);
  }
  const values = object(lines.join("\n"));
  if (!values) return;
  if (kind === "field") {
    const n = values.get(field!);
    return n === undefined ? undefined : render(n);
  }
  const nominal = values.get("nominal_mm"), tolerance = values.get("tolerance_mm");
  const actual = values.get("actual_mm");
  if (first) {
    if (nominal === undefined || tolerance === undefined || tolerance < 0n || actual !== undefined) return;
    return String(nominal) + "," + String(tolerance);
  }
  if (actual === undefined || tolerance !== undefined || nominal !== undefined) return;
  return String(actual);
}

export function withinTolerance(spec: string, actual: string): string {
  const [nominal, limit] = spec.split(",").map(BigInt);
  const delta = BigInt(actual) - nominal!;
  return (delta < 0n ? -delta : delta) <= limit! ? "PASS" : "FAIL";
}
