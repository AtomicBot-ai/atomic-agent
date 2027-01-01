import type { TaskTrace } from "./review-trace.js";
import { readObligations } from "./read-plan.js";
import { createHash } from "node:crypto";
import { maskSecrets, knownSecretsFromEnv } from "../../error-reporting/secret-detector.js";

export function requireEvidence(value: unknown, code: string): asserts value {
  if (!value) throw new Error("Evidence: " + code);
}
export const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const digestPattern = /^[0-9a-f]{64}$/;
export function label(s: unknown): s is string {
  return typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9_:.+-]{0,127}$/.test(s);
}
export function plain(s: unknown, limit: number): s is string {
  return typeof s === "string" && !!s.trim() && s.length <= limit && !/[\u0000\uD800-\uDFFF]/u.test(s);
}
export function shape(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  requireEvidence(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => keys.includes(k)),
    "unexpected object or fields",
  );
}
export function safeTechnicalText(text: string) {
  requireEvidence(
    !/\bbearer[ \t]+[A-Za-z0-9._~+/-]{16,}/i.test(text) &&
      maskSecrets(text, knownSecretsFromEnv(process.env)) === text,
    "sensitive input, supply an authorised redacted derivative",
  );
  return text;
}

// JSON.parse alone loses duplicate keys and maps 1.0 to 1. Preserve the
// lexical number at each pointer, including nested receipt fields.
export function readJson(text: string) {
  let i = 0;
  const tokens = new Map<string, string>();
  function space() {
    while (/[ \r\n\t]/.test(text.charAt(i))) i++;
  }
  function take(s: string) {
    space();
    if (text[i] === s) {
      i++;
      return true;
    }
    return false;
  }
  function string() {
    space();
    const start = i;
    requireEvidence(text[i++] === '"', "string expected");
    while (i < text.length) {
      if (text[i] === "\\") {
        i += 2;
        continue;
      }
      if (text[i++] === '"') return JSON.parse(text.slice(start, i)) as string;
    }
    throw new Error("Evidence: unterminated string");
  }
  function scan(path: string, depth: number): void {
    requireEvidence(depth < 80, "too deeply nested");
    if (take("{")) {
      const seen = new Set<string>();
      if (take("}")) return;
      do {
        const k = string();
        requireEvidence(!seen.has(k) && take(":"), "duplicate or invalid key");
        seen.add(k);
        scan(path + "/" + k.replaceAll("~", "~0").replaceAll("/", "~1"), depth + 1);
      } while (take(","));
      requireEvidence(take("}"), "unterminated object");
      return;
    }
    if (take("[")) {
      if (take("]")) return;
      let j = 0;
      do {
        scan(path + "/" + j++, depth + 1);
      } while (take(","));
      requireEvidence(take("]"), "unterminated list");
      return;
    }
    space();
    if (text[i] === '"') {
      string();
      return;
    }
    const start = i;
    while (i < text.length && !/[ \r\n\t,\]}]/.test(text.charAt(i))) i++;
    const token = text.slice(start, i);
    if (!["true", "false", "null"].includes(token)) {
      requireEvidence(token.length && Number.isFinite(Number(token)), "invalid number");
      tokens.set(path, token);
    }
  }
  scan("", 0);
  space();
  requireEvidence(i === text.length, "trailing data");
  return { value: JSON.parse(text) as unknown, tokens };
}

export type Grade = "PASS" | "RISERVA" | "FAIL";
export type Identity = { kind: "patch" | "archiveAB" | "snapshot"; sha256: string; incrementSha256: string };
export type Criterion = { id: string; requirement: string; reads: string[] };
export type Attachment = { name: string; offset: number; bytes: number; sha256: string };
export type ResponseCheck =
  | { kind: "axis" | "gap" | "pitch"; file: string }
  | { kind: "number"; file: string; path: string[] }
  | { kind: "equal"; file: string; other: string }
  | { kind: "receiptFields" | "transcription"; file: string; case: string; features: number };

import { verifyContract, type PythonContract } from "./review-python.js";
import type { Measure } from "./review-obligations.js";
import type { AdapterCheck } from "./review-adapter.js";
import type { Batch } from "./review-batch.js";
export type Fact =
  | AdapterCheck
  | Measure
  | { kind: "axis"; file: string }
  | { kind: "gap"; file: string }
  | { kind: "receipt"; file: string; case: string; features: number }
  | { kind: "suite"; file: string; expected: string }
  | { kind: "series"; file: string; expected: string }
  | { kind: "fields"; file: string; expected: string };

export type Plan = {
  trace?: TaskTrace;
  python?: PythonContract;
  batch?: Batch;
  assurance?: "measured";
  cycleId: string;
  scope: "offline" | "native";
  subject: Identity;
  parentId?: string;
  mode: "full" | "assisted";
  mandate: string;
  /** Optional private output instructions. Shared acceptance criteria stay in criteria. */
  instructions?: Partial<Record<"Worker" | "Judge" | "Review", string>>;
  criteria: Criterion[];
  files: Attachment[];
  session?: string;
  role?: "review" | "explore" | "build" | "utility" | "plan";
  provider?: string;
  reviewers?: Record<"Judge" | "Review", { provider: string; model: string }>;
  model?: string;
  operations?: string[];
  checks?: Fact[];
  responseCheck?: ResponseCheck;
  outputReference?: string;
  originalInventory?: string;
  findings?: { id: string; criterion: string; file: string }[];
  close?: string[];
  source: "archive" | "runtime";
};
export type Snapshot = { plan: Plan; data: string; inventorySha256: string; dossierSha256: string };
export type Review = {
  schemaVersion: "fusion.review-c/1";
  source: Plan["source"];
  cycleId: string;
  scope: Plan["scope"];
  subject: Identity;
  inventorySha256: string;
  reportSha256: string;
  criteria: { id: string; grade: Grade; reasonRef: string; evidenceRefs: string[]; findingRefs: string[] }[];
  overall: Grade;
};
function safeName(name: string) {
  return (
    plain(name, 400) &&
    !/[\\:<>|?*"\r\n]/.test(name) &&
    name.split("/").every((p) => !!p && p !== "." && p !== ".." && !/[ .]$/.test(p))
  );
}
// Only supplied documents can be selected. A name in a result/write clause is
// not permission to read a filesystem path. The parser is deliberately narrow.
export function citedInputs(text: string) {
  const names = new Set<string>();
  const pattern =
    /(?:^|[\s(])(?:riportat[iaeoi] in|indicat[ioae] in|contenuti in|secondo|come da|da allegato|according to|reported in|as shown in|provided in|from attachment)\s+["\x60']?([\p{L}\d_./-]+\.[a-z][\w-]*)(?=$|[\s"',.)\x60])/giu;
  for (const m of text.matchAll(pattern)) {
    const prefix = text.slice(Math.max(0, m.index - 80), m.index);
    requireEvidence(
      !/\b(?:non|senza|escludi|ignore|without|not|never)\b/i.test(prefix),
      "ambiguous attachment reference",
    );
    names.add(m[1]!);
  }
  return [...names];
}
// Instructions may impose additional reads, even when only one role sees the text.
function mandateTexts(plan: Pick<Plan, "mandate" | "instructions" | "source">) {
  const values = [plan.mandate];
  if (plan.instructions !== undefined) {
    requireEvidence(plan.source === "runtime", "runtime instructions only");
    shape(plan.instructions, ["Worker", "Judge", "Review"]);
    for (const instruction of Object.values(plan.instructions)) {
      requireEvidence(plain(instruction, 4096), "invalid role instruction");
      values.push(safeTechnicalText(instruction));
    }
  }
  return values;
}
// Runtime convenience form. There is deliberately no filesystem resolver.
// Every byte comes from the operator, including the contents of the checklist.
export function assembleDossier(
  plan: Omit<Plan, "files" | "subject"> & { subject?: Identity },
  documents: unknown,
) {
  requireEvidence(
    plan.source === "runtime" &&
      !Object.hasOwn(plan, "files") &&
      Array.isArray(documents) &&
      documents.length > 0 &&
      documents.length <= 1024,
    "invalid documents",
  );
  const parts: string[] = [],
    files: Attachment[] = [];
  let offset = 0;
  for (const doc of documents) {
    shape(doc, ["name", "text"]);
    requireEvidence(
      typeof doc.name === "string" && safeName(doc.name) && plain(doc.text, 4194304),
      "invalid document",
    );
    const header = JSON.stringify(doc.name) + "\n";
    offset += Buffer.byteLength(header);
    parts.push(header, doc.text, "\n");
    const bytes = Buffer.byteLength(doc.text);
    files.push({ name: doc.name, offset, bytes, sha256: sha(doc.text) });
    offset += bytes + 1;
    requireEvidence(offset <= 4194304, "dossier too large");
  }
  const data = parts.join("");
  const digest = sha(data);
  const subject: Identity = plan.subject ?? { kind: "snapshot", sha256: digest, incrementSha256: digest };
  const mandate = mandateTexts(plan).join("\n");
  const criteria = plan.criteria.map((c) => {
    const refs = readObligations(mandate + "\n" + c.requirement);
    requireEvidence(refs, "unresolved mandatory reads");
    requireEvidence(
      c.reads === undefined || (Array.isArray(c.reads) && new Set(c.reads).size === c.reads.length),
      "invalid read list",
    );
    const reads = [
      ...new Set([
        ...(c.reads ?? []),
        ...refs.map((r) => r.path),
        ...citedInputs(mandate + "\n" + c.requirement),
      ]),
    ];
    return { ...c, reads };
  });
  return { plan: { ...plan, subject, files, criteria }, data };
}

export function inventoryDigest(plan: Plan, data: string) {
  const manifest = plan.originalInventory;
  if (manifest === undefined) return sha(JSON.stringify(plan.files));
  requireEvidence(
    plan.source === "archive" && plan.mode === "full" && plain(manifest, 1048576),
    "unexpected archived inventory",
  );
  const { value } = readJson(manifest);
  shape(value, ["files", "markers", "cumulative_sha256", "incremental_sha256", "dossier_sha256", "bytes"]);
  requireEvidence(
    value.bytes === Buffer.byteLength(data) &&
      value.dossier_sha256 === sha(data) &&
      value.cumulative_sha256 === plan.subject.sha256 &&
      value.incremental_sha256 === plan.subject.incrementSha256,
    "wrong original revision",
  );
  requireEvidence(
    Array.isArray(value.markers) &&
      value.markers.length === 4 &&
      new Set(value.markers).size === 4 &&
      value.markers.every((m) => label(m) && data.indexOf(m) >= 0),
    "missing dossier marker",
  );
  const files = value.files;
  shape(
    files,
    plan.files.map((f) => f.name),
  );
  for (const entry of plan.files) {
    const src = files[entry.name];
    shape(src, ["offset", "bytes", "sha256", "redacted"]);
    requireEvidence(
      entry.offset === src.offset && entry.bytes === src.bytes && entry.sha256 === src.sha256,
      "original range mismatch",
    );
  }
  return sha(manifest);
}

export function freezePlan(plan: Plan, data: string): Snapshot {
  shape(plan, [
    "trace",
    "python",
    "batch",
    "assurance",
    "cycleId",
    "scope",
    "subject",
    "parentId",
    "mode",
    "mandate",
    "instructions",
    "criteria",
    "files",
    "session",
    "role",
    "provider",
    "model",
    "operations",
    "checks",
    "originalInventory",
    "reviewers",
    "responseCheck",
    "outputReference",
    "findings",
    "close",
    "source",
  ]);
  const texts = mandateTexts(plan);
  const mandate = texts.join("\n");
  if (plan.trace !== undefined) {
    shape(plan.trace, ["taskId", "purpose"]);
    requireEvidence(label(plan.trace.taskId) && label(plan.trace.purpose), "invalid job identity");
  }
  requireEvidence(
    plan.assurance === undefined || (plan.source === "runtime" && plan.assurance === "measured"),
    "invalid assurance",
  );
  if (plan.python !== undefined) {
    requireEvidence(
      plan.source === "runtime" && !plan.responseCheck && !plan.outputReference && plan.role === "build",
      "Python build contract required",
    );
    verifyContract(plan.python);
  }
  shape(plan.subject, ["kind", "sha256", "incrementSha256"]);
  requireEvidence(
    label(plan.cycleId) &&
      ["offline", "native"].includes(plan.scope) &&
      ["archive", "runtime"].includes(plan.source) &&
      ["full", "assisted"].includes(plan.mode) &&
      ["patch", "archiveAB", "snapshot"].includes(plan.subject.kind) &&
      digestPattern.test(plan.subject.sha256) &&
      digestPattern.test(plan.subject.incrementSha256) &&
      plain(plan.mandate, 32000) &&
      plain(data, 4_194_304),
    "invalid mandate",
  );
  if (plan.reviewers !== undefined) {
    shape(plan.reviewers, ["Judge", "Review"]);
    requireEvidence(
      plan.source === "runtime" && plan.session && plan.provider && plan.model,
      "explicit worker required",
    );
    for (const phase of ["Judge", "Review"] as const) {
      const target = plan.reviewers[phase];
      shape(target, ["provider", "model"]);
      requireEvidence(label(target.provider) && plain(target.model, 256), "invalid reviewer");
    }
  }
  for (const field of [plan.parentId, plan.provider, plan.session])
    requireEvidence(field === undefined || label(field), "invalid binding");
  requireEvidence(plan.model === undefined || plain(plan.model, 256), "invalid model");
  requireEvidence(
    !plan.role || ["review", "explore", "build", "utility", "plan"].includes(plan.role),
    "invalid role",
  );
  for (const ids of [plan.close, plan.operations])
    if (ids !== undefined) {
      requireEvidence(
        Array.isArray(ids) && ids.length <= 128 && ids.every(label) && new Set(ids).size === ids.length,
        "invalid references",
      );
    }
  requireEvidence(!plan.close?.length || plan.parentId, "orphan closure");
  requireEvidence(plan.operations?.every((x) => digestPattern.test(x)) ?? true, "operation identifier");
  requireEvidence(
    Array.isArray(plan.files) &&
      plan.files.length > 0 &&
      plan.files.length <= 1024 &&
      Array.isArray(plan.criteria) &&
      plan.criteria.length > 0 &&
      plan.criteria.length <= 128,
    "missing inventory or criteria",
  );
  const raw = Buffer.from(data);
  const files = new Set<string>(),
    names = new Set<string>(),
    keys = new Set<string>();
  let end = 0;
  for (const f of plan.files) {
    shape(f, ["name", "offset", "bytes", "sha256"]);
    requireEvidence(
      safeName(f.name) &&
        !names.has(f.name.toLowerCase()) &&
        Number.isSafeInteger(f.offset) &&
        Number.isSafeInteger(f.bytes) &&
        f.bytes > 0 &&
        f.offset >= end &&
        f.offset + f.bytes <= raw.length &&
        digestPattern.test(f.sha256),
      "invalid range or duplicate file",
    );
    end = f.offset + f.bytes;
    const bytes = raw.subarray(f.offset, end);
    requireEvidence(
      sha(bytes) === f.sha256 && Buffer.from(bytes.toString("utf8")).equals(bytes),
      "source modified or split UTF-8",
    );
    files.add(f.name);
    names.add(f.name.toLowerCase());
  }
  if (plan.responseCheck !== undefined) {
    const rule = plan.responseCheck;
    const required = plan.criteria.flatMap((c) => c.reads);
    requireEvidence(
      plan.source === "runtime" &&
        !plan.outputReference &&
        required.includes(rule.file) &&
        (rule.kind !== "equal" || required.includes(rule.other)),
      "unbound response verifier",
    );
  }
  if (plan.batch !== undefined) {
    requireEvidence(
      plan.source === "runtime" && !plan.python && !plan.outputReference && !plan.responseCheck,
      "incompatible batch",
    );
    shape(plan.batch, ["ids", "codes", "order", "unit", "privateKey", "derived"]);
    const hidden = plan.batch.privateKey;
    if (hidden !== undefined)
      requireEvidence(
        plan.mode === "assisted" &&
          files.has(hidden) &&
          !plan.criteria.some((c) => c.reads.includes(hidden)) &&
          !plan.checks?.some((x) => x.file === hidden),
        "expected batch must remain private",
      );
  }
  if (plan.outputReference !== undefined) {
    requireEvidence(
      plan.source === "runtime" &&
        plan.mode === "assisted" &&
        files.has(plan.outputReference) &&
        !plan.criteria.some((c) => c.reads.includes(plan.outputReference!)),
      "expected output must remain private",
    );
  }
  for (const c of plan.criteria) {
    shape(c, ["id", "requirement", "reads"]);
    requireEvidence(
      label(c.id) &&
        !keys.has(c.id) &&
        plain(c.requirement, 4000) &&
        Array.isArray(c.reads) &&
        c.reads.length > 0 &&
        new Set(c.reads).size === c.reads.length &&
        c.reads.every((p) => files.has(p)),
      "incomplete criterion",
    );
    if (plan.source === "runtime" && plan.mode === "assisted")
      requireEvidence(
        citedInputs(mandate + "\n" + c.requirement).every((n) => c.reads.includes(n)),
        "uncovered cited input",
      );
    keys.add(c.id);
  }
  // No inference can reduce an explicit full mandate. For an assisted
  // request, resolve every named read against the authorised inventory.
  if (plan.mode === "assisted") {
    for (const text of [...texts, ...plan.criteria.map((c) => c.requirement)]) {
      requireEvidence(
        !/\b(?:do not read|without reading|non leggere|senza leggere|integralmente|intero dossier|full dossier)\b/i.test(
          text,
        ),
        "ambiguous reading mandate",
      );
      const required = readObligations(text);
      requireEvidence(
        required && required.every((x) => plan.criteria.some((c) => c.reads.includes(x.path))),
        "uncovered mandatory read",
      );
    }
  }
  if (plan.findings !== undefined) {
    const unique = new Set<string>();
    requireEvidence(Array.isArray(plan.findings), "invalid finding list");
    for (const f of plan.findings) {
      shape(f, ["id", "criterion", "file"]);
      requireEvidence(
        label(f.id) &&
          !unique.has(f.id) &&
          plan.criteria.some((c) => c.id === f.criterion && c.reads.includes(f.file)) &&
          plan.checks?.some((c) => c.file === f.file),
        "finding without evidence",
      );
      unique.add(f.id);
    }
  }
  const inventorySha256 = inventoryDigest(plan, data);
  return { plan, data, inventorySha256, dossierSha256: sha(raw) };
}

export function evidenceView(snapshot: Snapshot, extra: string[] = []) {
  const { plan, data } = snapshot;
  requireEvidence(!plan.outputReference || !extra.includes(plan.outputReference), "private output reference");
  requireEvidence(
    !plan.batch?.privateKey || !extra.includes(plan.batch.privateKey),
    "private batch reference",
  );
  const wanted = new Set([...plan.criteria.flatMap((c) => c.reads), ...extra]);
  const raw = Buffer.from(data);
  requireEvidence(
    sha(raw) === snapshot.dossierSha256 && inventoryDigest(plan, data) === snapshot.inventorySha256,
    "changed snapshot",
  );
  const files = plan.files.filter((f) => plan.mode === "full" || wanted.has(f.name));
  const parts = files.map((f) => {
    const bytes = raw.subarray(f.offset, f.offset + f.bytes);
    requireEvidence(sha(bytes) === f.sha256, "evidence mismatch");
    wanted.delete(f.name);
    return JSON.stringify(f.name) + "\n" + bytes.toString("utf8");
  });
  requireEvidence(!wanted.size, "unread source");
  return { files, content: plan.mode === "full" ? data : parts.join("\n\n") };
}
/** Operator-only index for a separate, explicitly authorised multi-part reading.
 * Never dispatch from this index or turn it into a coverage or review receipt. */
export function dossierParts(snapshot: Snapshot, maxBytes: number) {
  requireEvidence(snapshot.plan.mode === "full", "full dossier required");
  requireEvidence(Number.isSafeInteger(maxBytes) && maxBytes > 0, "positive byte limit required");
  const { files, content } = evidenceView(snapshot);
  const bytes = Buffer.from(content);
  const parts: { offset: number; bytes: number; sha256: string; files: string[] }[] = [];
  let start = 0;
  let names: string[] = [];
  function commit(end: number) {
    const data = bytes.subarray(start, end);
    requireEvidence(names.length > 0 && data.length <= maxBytes, "attachment exceeds part size");
    parts.push({ offset: start, bytes: data.length, sha256: sha(data), files: names });
    start = end;
    names = [];
  }
  for (const [i, file] of files.entries()) {
    // All boundaries are validated UTF-8 offsets. Keep gaps, headers and the
    // tail exactly once so concatenation restores the original byte sequence.
    const end = files[i + 1]?.offset ?? bytes.length;
    if (end - start > maxBytes && names.length) commit(file.offset);
    requireEvidence(end - start <= maxBytes, "attachment exceeds part size");
    names.push(file.name);
  }
  commit(bytes.length);
  return { dossierSha256: snapshot.dossierSha256, bytes: bytes.length, parts };
}

export function overall(rows: Review["criteria"]): Grade {
  return rows.some((t) => t.grade === "FAIL")
    ? "FAIL"
    : rows.some((t) => t.grade === "RISERVA")
      ? "RISERVA"
      : "PASS";
}
export function checkReview(s: Snapshot, r: Review, report: string) {
  const p = s.plan;
  shape(r, [
    "schemaVersion",
    "source",
    "cycleId",
    "scope",
    "subject",
    "inventorySha256",
    "reportSha256",
    "criteria",
    "overall",
  ]);
  shape(r.subject, ["kind", "sha256", "incrementSha256"]);
  requireEvidence(
    r.schemaVersion === "fusion.review-c/1" &&
      r.source === p.source &&
      r.cycleId === p.cycleId &&
      r.scope === p.scope &&
      r.subject.kind === p.subject.kind &&
      r.subject.sha256 === p.subject.sha256 &&
      r.subject.incrementSha256 === p.subject.incrementSha256 &&
      r.inventorySha256 === s.inventorySha256 &&
      r.reportSha256 === sha(report) &&
      plain(report, 1_048_576),
    "invalid review binding",
  );
  if (p.originalInventory !== undefined) {
    const markers = JSON.parse(p.originalInventory).markers as string[];
    requireEvidence(
      [...markers, p.subject.sha256, p.subject.incrementSha256].every((m) => report.includes(m)),
      "missing response anchor",
    );
  }
  const allowed = new Map(p.criteria.map((c) => [c.id, c]));
  requireEvidence(Array.isArray(r.criteria) && r.criteria.length === allowed.size, "missing votes");
  const seen = new Set<string>();
  for (const t of r.criteria) {
    shape(t, ["id", "grade", "reasonRef", "evidenceRefs", "findingRefs"]);
    const c = allowed.get(t.id);
    requireEvidence(
      c &&
        ["PASS", "RISERVA", "FAIL"].includes(t.grade) &&
        t.reasonRef === "sha256:" + r.reportSha256 &&
        Array.isArray(t.findingRefs) &&
        Array.isArray(t.evidenceRefs) &&
        new Set(t.evidenceRefs).size === t.evidenceRefs.length &&
        (t.grade === "PASS" ? t.findingRefs.length === 0 : t.findingRefs.length > 0),
      "invalid vote",
    );
    for (const id of t.findingRefs) {
      requireEvidence(label(id) && !seen.has(id), "invalid finding");
      seen.add(id);
    }
    if (p.source === "runtime")
      requireEvidence(
        c.reads.length === t.evidenceRefs.length && c.reads.every((f) => t.evidenceRefs.includes(f)),
        "uncovered vote",
      );
    allowed.delete(t.id);
  }
  requireEvidence(!allowed.size && r.overall === overall(r.criteria), "inconsistent verdict");
}
