import { DatabaseSync } from "node:sqlite";
import { mkdirSync, realpathSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  checkReview,
  inventoryDigest,
  freezePlan,
  requireEvidence as check,
  safeTechnicalText,
  sha,
  label,
} from "./review-contract.js";
import type { Plan, Review, Snapshot } from "./review-contract.js";
import { technical } from "./review-facts.js";
import { OperationJournal } from "../operation-journal.js";

// Accept bounded operator measurements only. No raw test output, exception or
// arbitrary diagnostic text may flow back into a provider prompt.
function failedMeasurements(value: unknown, failed: string[]) {
  if (value === undefined) return;
  check(value && typeof value === "object" && !Array.isArray(value), "invalid measurements");
  const rows = Object.entries(value);
  check(rows.length > 0 && rows.length <= 32, "invalid measurements");
  return Object.fromEntries(
    rows.map(([id, m]) => {
      check(
        failed.includes(id) &&
          m &&
          typeof m === "object" &&
          !Array.isArray(m) &&
          Object.keys(m).every((key) => ["expected", "observed", "tolerance", "unit"].includes(key)) &&
          Object.hasOwn(m, "expected") &&
          Object.hasOwn(m, "observed") &&
          Number.isFinite(m.expected) &&
          Number.isFinite(m.observed) &&
          (m.tolerance === undefined || (Number.isFinite(m.tolerance) && m.tolerance >= 0)) &&
          (m.unit === undefined ||
            (typeof m.unit === "string" &&
              ["mm", "mm2", "mm3", "g", "kg", "deg", "rad", "count", "1"].includes(m.unit))) &&
          Math.abs(m.expected - m.observed) > (m.tolerance ?? 0),
        "invalid measurements",
      );
      return [
        id,
        {
          expected: m.expected as number,
          observed: m.observed as number,
          tolerance: m.tolerance as number | undefined,
          unit: m.unit as string | undefined,
        },
      ];
    }),
  );
}

export type Phase = "Worker" | "Judge" | "Review";
export type State =
  | Phase
  | "archive"
  | "blocked"
  | "testing"
  | "accepted"
  | "held"
  | "cancelled"
  | "uncertain"
  | "revoked";
export type Entry = {
  diagnostic?: string;
  originalOrder?: boolean;
  artifactSha256?: string;
  prefixSha256?: string;
  sourceRun?: string;
  sourceAttempt?: string;
  runId?: string;
  parentAttemptId?: string;
  taskId?: string;
  purpose?: string;
  path?: "direct" | "mandate";
  location?: "loopback" | "unknown";
  promptSha256?: string;
  answerSha256?: string;
  id: string;
  role: string;
  phase: string;
  provider: string;
  requested: string;
  actual?: string;
  stop?: string;
  at: number;
  ms?: number;
  queueMs?: number;
  configSha256?: string;
  transport: string;
  quality: string;
  countedInput?: number;
  reservedTokens?: number;
  contextCapacity?: number;
  input?: number;
  output?: number;
  cache?: number;
  costUsd?: number;
  server?: string;
};
type Ticket = { run: string; id: string; phase: Phase; version: number };
type Row = {
  id: string;
  workspace: string;
  body: string;
  digest: string;
  state: State;
  version: number;
  last: string | null;
  active: string | null;
  open: string;
  parent: string | null;
  lineage: string;
};
export type Outcome = {
  entry: Entry;
  fragment?: string;
  response?: string;
  review?: Review;
  result: "ok" | "retry" | "invalid" | "rejected" | "cancelled" | "unknown";
};
function workspaceKey(dir: string) {
  const path = realpathSync.native(dir);
  return sha(process.platform === "win32" ? path.toLowerCase() : path);
}
function validEntry(e: Entry) {
  check(
    label(e.id) && label(e.role) && label(e.phase) && Number.isSafeInteger(e.at) && e.at >= 0,
    "attempt identity",
  );
  for (const n of [
    e.input,
    e.output,
    e.cache,
    e.ms,
    e.queueMs,
    e.countedInput,
    e.reservedTokens,
    e.contextCapacity,
  ])
    check(n === undefined || n === null || (Number.isSafeInteger(n) && n >= 0), "invalid usage");
  check(e.costUsd == null || (Number.isFinite(e.costUsd) && e.costUsd >= 0), "invalid cost");
  safeTechnicalText(JSON.stringify(e));
}
function storeMeter(db: DatabaseSync, run: string, e: Entry) {
  validEntry(e);
  const bytes = JSON.stringify(e, Object.keys(e).sort());
  const inserted = db.prepare("INSERT OR IGNORE INTO usage VALUES(?,?,?)").run(run, e.id, bytes).changes;
  if (!inserted) {
    const row = db.prepare("SELECT body FROM usage WHERE run=? AND id=?").get(run, e.id);
    check(row?.body === bytes, "different usage for the same attempt");
  }
  return !!inserted;
}
function bodyOf(r: Row): Snapshot {
  check(sha(r.body) === r.digest, "snapshot corrupt");
  const s = JSON.parse(r.body) as Snapshot;
  check(
    s.dossierSha256 === sha(s.data) && s.inventorySha256 === inventoryDigest(s.plan, s.data),
    "snapshot inconsistent",
  );
  return s;
}
function reportOf(db: DatabaseSync, id: string, phase: Phase | "failed-Worker") {
  const x = db.prepare("SELECT payload,digest FROM reports WHERE run=? AND phase=?").get(id, phase);
  if (!x) return undefined;
  check(typeof x.payload === "string" && x.digest === sha(x.payload), "report corrupt");
  return JSON.parse(x.payload) as { response: string; review?: Review };
}
function writeReport(db: DatabaseSync, id: string, phase: Phase, response: string, review?: Review) {
  check(response.trim() && response.length <= 1_048_576, "missing or oversized result");
  const text = safeTechnicalText(JSON.stringify({ response: safeTechnicalText(response), review }));
  db.prepare("INSERT INTO reports VALUES(?,?,?,?)").run(id, phase, text, sha(text));
}
export function subtotal(rows: Entry[]) {
  const sum = (k: "input" | "output" | "cache" | "costUsd") => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
  const total = (k: "input" | "output" | "cache" | "costUsd") =>
    rows.some((r) => r[k] == null) ? null : sum(k);
  return {
    calls: rows.length,
    input: total("input"),
    output: total("output"),
    cache: total("cache"),
    costUsd: total("costUsd"),
    knownInput: sum("input"),
    knownOutput: sum("output"),
    knownCostUsd: sum("costUsd"),
    missing: rows.filter((r) => r.input == null || r.output == null).length,
  };
}

// SQLite owns the compare-and-set. No network request or tool invocation in a transaction.
export class ReviewStore {
  readonly workspace: string;
  constructor(
    readonly root: string,
    readonly workingDir: string,
  ) {
    this.workspace = workspaceKey(workingDir);
  }
  private tx<T>(fn: (db: DatabaseSync) => T) {
    const dir = join(this.root, "qualification");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    check(!lstatSync(dir).isSymbolicLink(), "redirected ledger");
    const path = join(dir, "v1.sqlite");
    try {
      const st = lstatSync(path);
      check(st.isFile() && st.nlink === 1, "invalid ledger");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      check(version === 0 || version === 1, "unsupported ledger version");
      if (!version)
        db.exec(`
        CREATE TABLE runs(id TEXT PRIMARY KEY,workspace TEXT,body TEXT,digest TEXT,state TEXT,
          version INTEGER,last TEXT,active TEXT,open TEXT,parent TEXT,lineage TEXT);
        CREATE TABLE attempts(id TEXT PRIMARY KEY,run TEXT,phase TEXT,version INTEGER,start TEXT,finish TEXT);
        CREATE TABLE reports(run TEXT,phase TEXT,payload TEXT,digest TEXT,PRIMARY KEY(run,phase));
        CREATE TABLE usage(run TEXT,id TEXT,body TEXT,PRIMARY KEY(run,id));
        CREATE TABLE history(seq INTEGER PRIMARY KEY,run TEXT,event TEXT,detail TEXT,stamp INTEGER);
        CREATE TABLE leases(resource TEXT PRIMARY KEY,owner TEXT,pid INTEGER);
        PRAGMA user_version=1;
      `);
      db.exec(
        "CREATE TABLE IF NOT EXISTS fragments(run TEXT,attempt TEXT PRIMARY KEY,body TEXT,digest TEXT)",
      );
      const out = fn(db);
      db.exec("COMMIT");
      return out;
    } finally {
      db.close();
    }
  }
  private read(db: DatabaseSync, id: string) {
    const row = db.prepare("SELECT * FROM runs WHERE id=? AND workspace=?").get(id, this.workspace) as
      | Row
      | undefined;
    check(row, "unknown plan for this workspace");
    return row;
  }
  private log(db: DatabaseSync, id: string, event: string, detail: string) {
    db.prepare("INSERT INTO history(run,event,detail,stamp) VALUES(?,?,?,?)").run(
      id,
      event,
      detail,
      Date.now(),
    );
  }
  create(plan: Plan, data: string, archive?: { review: Review; response: string }) {
    check((plan.source === "archive") === !!archive, "archive/runtime mismatch");
    const snap = freezePlan(plan, safeTechnicalText(data));
    const facts = technical(snap);
    const text = safeTechnicalText(JSON.stringify(snap));
    if (archive) checkReview(snap, archive.review, archive.response);
    return this.tx((db) => {
      const id = randomUUID();
      const p = plan.parentId ? this.read(db, plan.parentId) : undefined;
      const open: string[] = p ? JSON.parse(p.open) : [];
      if (p) {
        const prev = bodyOf(p).plan;
        check(
          !p.active &&
            ["accepted", "blocked"].includes(p.state) &&
            prev.source === plan.source &&
            prev.subject.sha256 !== plan.subject.sha256 &&
            p.state !== "archive",
          "invalid predecessor",
        );
        check(!db.prepare("SELECT 1 FROM runs WHERE parent=?").get(p.id), "superseded predecessor");
        check(!open.length || prev.scope === plan.scope, "cannot change scope to close findings");
        check(
          (plan.close ?? []).every((k) => open.includes(k)),
          "unknown finding",
        );
        if (plan.close?.length) {
          const ancestors = db
            .prepare("SELECT * FROM runs WHERE lineage=? AND workspace=? ORDER BY rowid DESC")
            .all(p.lineage, this.workspace);
          const prior = ancestors.flatMap(
            (a) => reportOf(db, String(a.id), "Review")?.review?.criteria ?? [],
          );
          for (const k of plan.close) {
            const item = prior.find((c) => c.findingRefs.includes(k));
            const issue = ancestors
              .map((a) => bodyOf(a as Row).plan)
              .find((p) => p.findings?.some((f) => f.id === k));
            const defect = issue?.findings?.find((f) => f.id === k);
            const criterion = plan.criteria.find((c) => c.id === (item?.id ?? defect?.criterion));
            check(criterion, "missing closure criterion");
            if (defect) {
              const verifier = issue?.checks?.find((spec) => spec.file === defect.file);
              check(
                verifier &&
                  plan.checks?.some(
                    (spec) => spec.kind === verifier.kind && criterion.reads.includes(spec.file),
                  ),
                "required verifier missing on closure",
              );
            }
          }
        }
      }
      for (const finding of plan.findings ?? []) {
        if (facts.some((f) => f.file === finding.file && !f.ok) && !open.includes(finding.id))
          open.push(finding.id);
      }
      db.prepare("INSERT INTO runs VALUES(?,?,?,?,?,0,NULL,NULL,?,?,?)").run(
        id,
        this.workspace,
        text,
        sha(text),
        archive ? "archive" : facts.some((f) => !f.ok) ? "blocked" : "Worker",
        JSON.stringify(open),
        p?.id ?? null,
        p?.lineage ?? id,
      );
      if (archive)
        db.prepare("UPDATE runs SET open=? WHERE id=?").run(
          JSON.stringify(archive.review.criteria.flatMap((c) => c.findingRefs)),
          id,
        );
      if (archive) writeReport(db, id, "Review", archive.response, archive.review);
      this.log(db, id, archive ? "archived" : "created", sha(text));
      return id;
    });
  }
  revoke(id: string) {
    this.tx((db) => {
      const row = this.read(db, id);
      db.prepare("UPDATE runs SET state='revoked',version=version+1,active=NULL WHERE id=?").run(id);
      if (row.active) {
        const a = db.prepare("SELECT start,phase FROM attempts WHERE id=?").get(row.active);
        check(a, "missing attempt");
        const meta = JSON.parse(String(a.start));
        storeMeter(db, id, {
          id: row.active,
          role: String(a.phase),
          phase: String(a.phase),
          at: meta.at,
          provider: meta.provider,
          requested: meta.model,
          transport: "unknown",
          quality: "revoked",
        });
        db.prepare("UPDATE attempts SET finish='revoked' WHERE id=?").run(row.active);
        db.prepare("DELETE FROM leases WHERE owner=?").run(row.active);
      }
      this.log(db, id, "revoked", id);
    });
  }
  attest(id: string, value: unknown) {
    return this.recordTests(id, value, false);
  }
  failTests(id: string, value: unknown) {
    return this.recordTests(id, value, true);
  }
  private recordTests(id: string, value: unknown, failure: boolean) {
    return this.tx((db) => {
      const row = this.read(db, id);
      const tests = bodyOf(row).plan.python?.tests;
      const code = reportOf(db, id, "Worker")?.response;
      check(row.state === "testing" && tests && code, "no pending tests");
      check(value && typeof value === "object", "missing test evidence");
      const { sha256, results } = value as { sha256: string; results: Record<string, string> };
      check(
        sha256 === sha(code) &&
          results &&
          typeof results === "object" &&
          !Array.isArray(results) &&
          Object.keys(results).length === tests.length &&
          tests.every(
            (t) => Object.hasOwn(results, t) && (results[t] === "ok" || (failure && results[t] === "failed")),
          ),
        "test evidence mismatch",
      );
      const measurements = (value as { measurements?: unknown }).measurements;
      check(failure || measurements === undefined, "unexpected measurements");
      if (failure) {
        const failed = tests.filter((t) => results[t] === "failed");
        check(failed.length, "missing failed test");
        const checked = failedMeasurements(measurements, failed);
        const spent =
          db.prepare("SELECT 1 FROM attempts WHERE run=? AND phase='Worker' AND finish='invalid'").get(id) ||
          reportOf(db, id, "failed-Worker");
        // Preserve the original reports for audit, but never let them approve a replacement.
        if (!spent) db.prepare("UPDATE reports SET phase='failed-' || phase WHERE run=?").run(id);
        db.prepare("UPDATE runs SET state=?,last='test-failure',version=version+1 WHERE id=?").run(
          spent ? "held" : "Worker",
          id,
        );
        this.log(db, id, "operator-failed", JSON.stringify({ sha256, failed, measurements: checked }));
        return sha256;
      }
      db.prepare("UPDATE runs SET state='accepted',version=version+1 WHERE id=?").run(id);
      this.log(db, id, "operator-attested", JSON.stringify({ sha256, tests }));
      return sha256;
    });
  }
  exportPython(id: string) {
    const view = this.view(id);
    const p = this.snapshot(id).plan.python,
      code = view.reports.Worker?.response;
    check(
      p &&
        view.state === "accepted" &&
        code &&
        view.usage.entries.some((x) => x.role === "Worker" && x.artifactSha256 === sha(code)),
      "unapproved Python module",
    );
    return { file: p.file, sha256: sha(code), code };
  }
  acknowledge(id: string, eventId: string) {
    return this.tx((db) => {
      const row = this.read(db, id);
      check(
        row.state === "accepted" && eventId === sha(id + "/" + row.version + "/" + row.digest),
        "wrong delivery",
      );
      const seen = db.prepare("SELECT seq FROM history WHERE run=? AND event='delivered'").get(id);
      if (!seen) this.log(db, id, "delivered", eventId);
      return !seen;
    });
  }
  failedModule(id: string) {
    return this.tx((db) => {
      const row = this.read(db, id);
      if (row.state !== "Worker" || row.last !== "test-failure") return;
      const event = db
        .prepare(
          "SELECT detail FROM history WHERE run=? AND event='operator-failed' ORDER BY seq DESC LIMIT 1",
        )
        .get(id);
      const code = reportOf(db, id, "failed-Worker")?.response;
      const tests = bodyOf(row).plan.python?.tests;
      check(event && tests && code, "missing failed module");
      const { sha256, failed, measurements } = JSON.parse(String(event.detail));
      check(
        sha256 === sha(code) &&
          Array.isArray(failed) &&
          failed.length &&
          failed.length <= tests.length &&
          failed.every((t: unknown) => typeof t === "string" && tests.includes(t)),
        "test history corrupt",
      );
      return { code, failed: failed as string[], measurements: failedMeasurements(measurements, failed) };
    });
  }
  fragment(id: string) {
    return this.tx((db) => {
      const r = this.read(db, id);
      if (r.state !== "Worker" || r.last !== "invalid") return;
      const row = db
        .prepare(
          "SELECT body,digest FROM fragments WHERE run=? AND attempt=(SELECT id FROM attempts WHERE run=? AND phase='Worker' AND finish='invalid' ORDER BY rowid DESC LIMIT 1)",
        )
        .get(id, id);
      if (!row) return;
      check(typeof row.body === "string" && sha(row.body) === row.digest, "fragment corrupt");
      return row.body;
    });
  }
  snapshot(id: string) {
    return this.tx((db) => bodyOf(this.read(db, id)));
  }
  list() {
    return this.tx((db) =>
      db
        .prepare("SELECT id,state,version,active,last,parent FROM runs WHERE workspace=? ORDER BY rowid DESC")
        .all(this.workspace),
    );
  }
  statistics() {
    return this.tx((db) => {
      const rows = db
        .prepare(
          "SELECT runs.id,runs.state,usage.body FROM runs LEFT JOIN usage ON runs.id=usage.run WHERE runs.workspace=? ORDER BY runs.rowid,usage.rowid",
        )
        .all(this.workspace);
      const runs = new Map<string, CostRun>();
      for (const row of rows) {
        const id = String(row.id);
        if (!runs.has(id)) runs.set(id, { state: String(row.state), entries: [] });
        if (typeof row.body === "string") runs.get(id)!.entries.push(JSON.parse(row.body) as Entry);
      }
      return costReport([...runs.values()]);
    });
  }
  view(id: string) {
    return this.tx((db) => {
      const row = this.read(db, id),
        snap = bodyOf(row);
      const entries = db
        .prepare("SELECT body FROM usage WHERE run=? ORDER BY rowid")
        .all(id)
        .map((q) => JSON.parse(String(q.body)) as Entry);
      const reports = {
        Worker: reportOf(db, id, "Worker"),
        Judge: reportOf(db, id, "Judge"),
        Review: reportOf(db, id, "Review"),
      };
      if (reports.Review?.review) checkReview(snap, reports.Review.review, reports.Review.response);
      if (row.state === "accepted")
        check(
          reports.Worker && reports.Judge && reports.Review?.review?.overall === "PASS",
          "missing approval proof",
        );
      const history = db
        .prepare("SELECT seq,event,detail,stamp FROM history WHERE run=? ORDER BY seq")
        .all(id);
      const attempts = db
        .prepare("SELECT id,phase,version,start,finish FROM attempts WHERE run=? ORDER BY rowid")
        .all(id);
      const roles = [...new Set(entries.map((r) => r.role))].map((role) => ({
        role,
        ...subtotal(entries.filter((r) => r.role === role)),
      }));
      return {
        id,
        trace: {
          runId: id,
          workspace: this.workspace,
          taskId: snap.plan.trace?.taskId ?? snap.plan.cycleId,
          purpose: snap.plan.trace?.purpose ?? snap.plan.role ?? "evaluation",
        },
        delivery:
          row.state === "accepted"
            ? {
                eventId: sha(id + "/" + row.version + "/" + row.digest),
                delivered: history.some((h) => h.event === "delivered"),
              }
            : undefined,
        facts: technical(snap),
        state: row.state,
        active: row.active,
        last: row.last,
        version: row.version,
        parent: row.parent,
        scope: snap.plan.scope,
        open: JSON.parse(row.open) as string[],
        digest: row.digest,
        history,
        attempts,
        reports,
        usage: { entries, roles, total: subtotal(entries) },
      };
    });
  }
  meter(id: string, entries: Entry[]) {
    return this.tx((db) => {
      this.read(db, id);
      return entries.filter((e) => storeMeter(db, id, e)).length;
    });
  }
  begin(
    run: string,
    phase: Phase,
    version: number,
    meta: {
      provider: string;
      model: string;
      resource?: string;
      promptSha256?: string;
      files?: string[];
      repair?: boolean;
    },
  ): Ticket {
    const plan = this.snapshot(run).plan;
    const binding = phase === "Worker" ? plan : (plan.reviewers?.[phase] ?? plan);
    check(
      (!binding.provider || binding.provider === meta.provider) &&
        (!binding.model || binding.model === meta.model),
      "provider binding",
    );
    for (const op of plan.operations ?? [])
      check(
        plan.session && new OperationJournal(this.root).settled(op, plan.session, this.workingDir),
        "unresolved operation",
      );
    const id = randomUUID();
    return this.tx((db) => {
      const row = this.read(db, run);
      check(row.version === version && !row.active && row.state === phase, "stale or occupied phase");
      if (phase !== "Worker") check(reportOf(db, run, "Worker"), "worker missing");
      if (phase === "Review") check(reportOf(db, run, "Judge"), "judge missing");
      check(
        technical(bodyOf(row)).every((f) => f.ok),
        "technical block",
      );
      if (meta.resource) {
        check(label(meta.resource), "invalid resource");
        const got = db
          .prepare("INSERT OR IGNORE INTO leases VALUES(?,?,?)")
          .run(meta.resource, id, process.pid);
        check(got.changes, "resource busy");
      }
      const start = safeTechnicalText(
        JSON.stringify({
          provider: meta.provider,
          model: meta.model,
          resource: meta.resource,
          promptSha256: meta.promptSha256,
          files: meta.files,
          repair: meta.repair,
          at: Date.now(),
          pid: process.pid,
        }),
      );
      db.prepare("INSERT INTO attempts VALUES(?,?,?,?,?,NULL)").run(id, run, phase, version, start);
      db.prepare("UPDATE runs SET active=? WHERE id=?").run(id, run);
      this.log(db, run, "reserved", id);
      return { run, id, phase, version };
    });
  }
  finish(t: Ticket, out: Outcome) {
    const { entry, review, response, result } = out;
    return this.tx((db) => {
      const row = this.read(db, t.run);
      check(
        row.active === t.id &&
          row.version === t.version &&
          row.state === t.phase &&
          entry.id === t.id &&
          entry.role === t.phase,
        "stale attempt",
      );
      const snap = bodyOf(row);
      const attempt = db.prepare("SELECT start FROM attempts WHERE id=? AND run=?").get(t.id, t.run);
      check(attempt, "missing attempt");
      const meta = JSON.parse(String(attempt.start));
      check(entry.provider === meta.provider && entry.requested === meta.model, "attempt/model mismatch");
      let next: State = t.phase;
      let open: string[] = JSON.parse(row.open);
      if (result === "ok") {
        for (const op of snap.plan.operations ?? [])
          check(
            snap.plan.session &&
              new OperationJournal(this.root).settled(op, snap.plan.session, this.workingDir),
            "unresolved operation",
          );
        check(response && entry.transport === "ok" && entry.quality === "valid", "invalid completion");
        if (t.phase === "Worker" && (snap.plan.python || snap.plan.batch))
          check(entry.artifactSha256 === sha(response), "missing Python verification");
        if (t.phase === "Review") {
          check(review, "missing review");
          checkReview(snap, review, response);
          if (review.overall === "PASS") open = open.filter((x) => !snap.plan.close?.includes(x));
          const findings = review.criteria.flatMap((x) => x.findingRefs);
          open = [...new Set([...open, ...findings])];
          next =
            review.overall === "PASS" && !open.length
              ? snap.plan.python?.tests
                ? "testing"
                : "accepted"
              : "blocked";
        } else {
          check(!review, "wrong contract");
          next = t.phase === "Worker" ? "Judge" : "Review";
        }
        writeReport(db, t.run, t.phase, response, review);
      } else if (result === "rejected") {
        next = "blocked";
        if (response) writeReport(db, t.run, t.phase, response);
      } else if (result === "cancelled") next = "cancelled";
      else if (result === "unknown") next = "uncertain";
      else if (result === "invalid") {
        if (out.fragment && snap.plan.python && t.phase === "Worker" && entry.quality === "truncated") {
          check(sha(out.fragment) === entry.answerSha256, "invalid fragment");
          db.prepare("INSERT INTO fragments VALUES(?,?,?,?)").run(
            t.run,
            t.id,
            safeTechnicalText(out.fragment),
            entry.answerSha256,
          );
        }
        const tries = db
          .prepare("SELECT COUNT(*) n FROM attempts WHERE run=? AND phase=? AND finish='invalid'")
          .get(t.run, t.phase);
        if (Number(tries?.n) > 0 || (t.phase === "Worker" && row.last === "test-failure")) next = "held";
      }
      storeMeter(db, t.run, entry);
      db.prepare("UPDATE attempts SET finish=? WHERE id=?").run(result, t.id);
      db.prepare("DELETE FROM leases WHERE owner=?").run(t.id);
      db.prepare("UPDATE runs SET state=?,active=NULL,last=?,version=version+1,open=? WHERE id=?").run(
        next,
        result === "retry" && (row.last === "invalid" || row.last === "test-failure") ? row.last : result,
        JSON.stringify(open),
        t.run,
      );
      this.log(db, t.run, result, t.id);
      return next;
    });
  }
  // Operator-only recovery. Unknown costs stay unknown, no implicit replay.
  interrupt(run: string, id: string) {
    return this.tx((db) => {
      const row = this.read(db, run);
      check(row.active === id, "stale attempt");
      const a = db.prepare("SELECT * FROM attempts WHERE id=? AND run=?").get(id, run);
      check(a && !a.finish, "already finished");
      const meta = JSON.parse(String(a.start));
      try {
        process.kill(meta.pid, 0);
        throw new Error("active owner");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
      }
      storeMeter(db, run, {
        id,
        role: String(a.phase),
        phase: String(a.phase),
        at: meta.at,
        provider: meta.provider,
        requested: meta.model,
        transport: "unknown",
        quality: "unknown",
      });
      db.prepare("UPDATE attempts SET finish='unknown' WHERE id=?").run(id);
      db.prepare("DELETE FROM leases WHERE owner=?").run(id);
      db.prepare(
        "UPDATE runs SET state='uncertain',active=NULL,last='unknown',version=version+1 WHERE id=?",
      ).run(run);
      this.log(db, run, "interrupted", id);
    });
  }
  rearm(run: string, id: string) {
    this.tx((db) => {
      const r = this.read(db, run);
      check(["held", "cancelled", "uncertain"].includes(r.state) && !r.active, "not suspended");
      const a = db.prepare("SELECT id,phase FROM attempts WHERE run=? ORDER BY rowid DESC LIMIT 1").get(run);
      check(a && a.id === id, "wrong attempt");
      db.prepare("UPDATE runs SET state=?,last=NULL,version=version+1 WHERE id=?").run(String(a.phase), run);
      this.log(db, run, "operator-verified", id);
    });
  }
}

type CostRun = { state: string; entries: Entry[] };
export function costReport(runs: CostRun[]) {
  const buckets = (rows: Entry[], key: (e: Entry) => string) => {
    const grouped = new Map<string, Entry[]>();
    for (const e of rows) {
      const k = key(e);
      if (!grouped.has(k)) grouped.set(k, []);
      grouped.get(k)!.push(e);
    }
    return Array.from(grouped, ([name, items]) => ({
      name,
      ...subtotal(items),
      knownServiceMs: items.reduce((s, x) => s + (x.ms ?? 0), 0),
      missingService: items.filter((x) => x.ms == null).length,
      knownQueueMs: items.reduce((s, x) => s + (x.queueMs ?? 0), 0),
      missingQueue: items.filter((x) => x.queueMs == null).length,
    }));
  };
  const submitted = runs.flatMap((r) => r.entries);
  const rows = submitted.filter((x) => x.path === "mandate");
  const direct = submitted.filter((x) => x.path === "direct");
  const legacy = submitted.filter((x) => !x.path);
  const total = subtotal(rows);
  const accepted = runs.filter(
    (r) => r.state === "accepted" && r.entries.some((x) => x.path === "mandate"),
  ).length;
  const entriesByState = runs.map((x) => x.state);
  const byState = Array.from(new Set(entriesByState), (state) => ({
    state,
    runs: runs.filter((x) => x.state === state).length,
    ...subtotal(
      runs.filter((x) => x.state === state).flatMap((r) => r.entries.filter((e) => e.path === "mandate")),
    ),
  }));
  const separate = (items: Entry[]) => ({
    total: subtotal(items),
    roles: buckets(items, (e) => e.role),
    purposes: buckets(items, (e) => e.purpose ?? "unknown"),
  });
  return {
    runs: runs.length,
    accepted,
    byState,
    mandates: {
      ...separate(rows),
      tokensPerAcceptance:
        accepted && total.input !== null && total.output !== null
          ? (total.input + total.output) / accepted
          : null,
      costUsdPerAcceptance: accepted && total.costUsd !== null ? total.costUsd / accepted : null,
    },
    direct: separate(direct),
    legacy: separate(legacy),
  };
}
