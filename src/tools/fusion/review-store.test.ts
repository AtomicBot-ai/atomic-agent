import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { identifyOperation, OperationJournal } from "../operation-journal.js";
import { assembleDossier, freezePlan, sha, readJson, evidenceView, dossierParts } from "./review-contract.js";
import type { Plan, Review } from "./review-contract.js";
import { technical, receipt, axisStatus } from "./review-facts.js";
import { adjudicate, question, runReview, step, ContextLimit, TransportFailure } from "./review-phases.js";
import type { Channel } from "./review-phases.js";
import { ReviewStore } from "./review-store.js";

const signal = new AbortController().signal;
const meta = { provider: "test", model: "model" };
let root: string, store: ReviewStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qual-"));
  store = new ReviewStore(root, root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function setup(extra: Partial<Plan> = {}, data = "A2 richiede un asse unitario") {
  const plan: Plan = {
    source: "runtime",
    cycleId: "R12",
    mode: "full",
    scope: "offline",
    subject: { kind: "patch", sha256: sha("R12"), incrementSha256: sha("patch") },
    mandate: "Valuta A2",
    session: "s",
    role: "review",
    criteria: [{ id: "A2", reads: ["req.txt"], requirement: "asse" }],
    files: [{ name: "req.txt", offset: 0, bytes: Buffer.byteLength(data), sha256: sha(data) }],
    ...extra,
  };
  return { plan, data };
}
function create(extra: Partial<Plan> = {}) {
  const s = setup(extra);
  return store.create(s.plan, s.data);
}
const item = {
  id: "A2",
  grade: "PASS",
  reason: "Verificato",
  quotes: [{ file: "req.txt", quote: "asse unitario" }],
};
const pass = JSON.stringify({ items: [item] });
const reserve = pass.replace("PASS", "RISERVA");
const channel = (responses: (string | Error)[], roles: string[] = []): Channel => ({
  ...meta,
  async send(r) {
    roles.push(r.phase);
    const x = responses.shift();
    if (x instanceof Error) throw x;
    return { content: x ?? "", model: "model", input: 10, output: 1 };
  },
});
function alter(sql: string) {
  const db = new DatabaseSync(join(root, "qualification", "v1.sqlite"));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}
describe("evidence lifecycle", () => {
  it("persists one Worker across a 429, with isolated C and idempotent delivery", async () => {
    const id = create(),
      roles: string[] = [];
    const c = channel(["worker-private", new TransportFailure(429, "busy"), pass, pass], roles);
    const first = await runReview(store, id, c, signal);
    expect(first.state).toBe("Judge");
    const fresh = new ReviewStore(root, root);
    expect((await runReview(fresh, id, c, signal)).state).toBe("accepted");
    expect(roles).toEqual(["Worker", "Judge", "Judge", "Review"]);
    const r = fresh.view(id);
    expect(r.usage.total).toMatchObject({ input: null, knownInput: 30, missing: 1 });
    expect(question(fresh.snapshot(id), "Review", "worker-private").prompt).not.toContain("worker-private");
    const event = r.delivery!.eventId;
    expect(fresh.acknowledge(id, event)).toBe(true);
    expect(store.acknowledge(id, event)).toBe(false);
    expect(() => store.acknowledge(id, "wrong")).toThrow();
    await runReview(store, id, c, signal);
    expect(roles).toHaveLength(4);
  });
  it.each(["", "{", new TransportFailure(502, "structured_output_failed")])(
    "repairs once with no tools or Worker replay (case %#)",
    async (invalid) => {
      const id = create(),
        roles: string[] = [];
      const r = await runReview(store, id, channel(["worker", invalid, invalid], roles), signal);
      expect(r.state).toBe("held");
      expect(roles).toEqual(["Worker", "Judge", "Judge"]);
      expect(store.view(id).reports.Judge).toBeUndefined();
    },
  );
  it.each([
    ["refusal", "cancelled"],
    ["length", "Judge"],
  ])("distinguishes %s", async (stop, next) => {
    const id = create();
    await step(store, id, channel(["text"]), signal);
    expect(
      (await step(store, id, { ...meta, send: async () => ({ content: pass, stop }) }, signal)).next,
    ).toBe(next);
  });
  it("blocks an oversized request before generation and preserves the measured budget", async () => {
    const id = create();
    const roles: string[] = [];
    const ch = channel([new ContextLimit(204000, 2560, 204800)], roles);
    const v = await runReview(store, id, ch, signal);
    expect(v.state).toBe("blocked");
    expect(v.usage.entries[0]).toMatchObject({
      transport: "not-sent", quality: "context-limit", countedInput: 204000,
      reservedTokens: 2560, contextCapacity: 204800, input: 0, output: 0,
    });
    expect((await runReview(store, id, ch, signal)).steps).toHaveLength(0);
    expect(roles).toEqual(["Worker"]);
    expect(store.view(id).reports.Worker).toBeUndefined();
  });

  it("indexes intact UTF-8 attachments with every byte between them exactly once", () => {
    const { plan } = setup();
    const data = "à|αβ\n|123\n|🚀!";
    plan.files = ["αβ", "123", "🚀"].map((s, i) => ({
      name: ["req.txt", "two.txt", "three.txt"][i]!,
      offset: Buffer.from(data).indexOf(s), bytes: Buffer.byteLength(s), sha256: sha(s),
    }));
    const snap = freezePlan(plan, data);
    const r = dossierParts(snap, 10);
    expect(r.parts.map((p) => p.files)).toEqual([["req.txt"], ["two.txt", "three.txt"]]);
    const chunks = r.parts.map((part) => {
      const buf = Buffer.from(data).subarray(part.offset, part.offset + part.bytes);
      expect(sha(buf)).toBe(part.sha256);
      return buf;
    });
    expect(sha(Buffer.concat(chunks))).toBe(snap.dossierSha256);
    expect(() => dossierParts(snap, 5)).toThrow();
    expect(() => dossierParts(snap, 1.5)).toThrow();
    expect(() => dossierParts({ ...snap, data: data + "." }, 10)).toThrow();
    expect(() => dossierParts(freezePlan({ ...plan, mode: "assisted" }, data), 10)).toThrow();
  });

  it("stops on cancellation and rejects a different provider", async () => {
    const id = create(meta),
      aborted = AbortSignal.abort();
    expect((await runReview(store, id, channel([]), aborted)).steps).toHaveLength(0);
    expect(() => store.begin(id, "Worker", 0, { ...meta, provider: "cloud" })).toThrow();
    const r = await runReview(
      store,
      id,
      { ...meta, send: async () => ({ content: "ok", model: "other" }) },
      signal,
    );
    expect(r.state).toBe("uncertain");
    expect(() => store.rearm(id, "wrong")).toThrow();
    store.rearm(id, r.steps[0]!.attemptId);
    expect(store.view(id).state).toBe("Worker");
  });
  it("preserves a finding through an intermediate rejection and requires scoped closure", async () => {
    const id = create();
    const first = await runReview(store, id, channel(["w", pass, reserve]), signal);
    expect(first.state).toBe("blocked");
    expect(first.open).toHaveLength(1);
    const rev = { parentId: id, close: first.open, subject: { ...setup().plan.subject, sha256: sha("13") } };
    expect(() => create({ ...rev, scope: "native" })).toThrow();
    expect(() => create({ ...rev, close: ["wrong"] })).toThrow();
    const child = create(rev);
    expect(() => create(rev)).toThrow();
    expect((await runReview(store, child, channel(["w", pass.replace("PASS", "FAIL")]), signal)).state).toBe(
      "blocked",
    );
    const final = create({ ...rev, parentId: child, subject: { ...rev.subject, sha256: sha("14") } });
    expect((await runReview(store, final, channel(["w", pass, pass]), signal)).state).toBe("accepted");
    expect(store.view(id).open).toEqual(first.open);
    const reopened = create({ parentId: final, subject: { ...rev.subject, sha256: sha("15") } });
    expect((await runReview(store, reopened, channel(["w", pass, reserve]), signal)).state).toBe("blocked");
  });
  it("stores archived text but will never dispatch it", async () => {
    const a = setup({ source: "archive" }),
      snap = freezePlan(a.plan, a.data);
    const review: Review = {
      schemaVersion: "fusion.review-c/1",
      scope: "offline",
      cycleId: "R12",
      source: "archive",
      subject: a.plan.subject,
      inventorySha256: snap.inventorySha256,
      reportSha256: sha("riserva"),
      overall: "RISERVA",
      criteria: [
        {
          id: "A2",
          grade: "RISERVA",
          reasonRef: "sha256:" + sha("riserva"),
          evidenceRefs: [],
          findingRefs: ["C12-01"],
        },
      ],
    };
    const id = store.create(a.plan, a.data, { response: "riserva", review });
    expect(store.view(id).open).toEqual(["C12-01"]);
    expect(() => store.begin(id, "Worker", 0, meta)).toThrow();
    expect(() =>
      store.create(a.plan, a.data, { response: "riserva", review: { ...review, overall: "PASS" } }),
    ).toThrow();
    expect(() => store.create(a.plan, a.data, { response: "riserva!", review })).toThrow();
  });
  it("compares versions, owners, leases and revocation before accepting late completions", () => {
    const id = create(),
      other = create();
    const ch = { ...meta, resource: "cad" };
    const t = store.begin(id, "Worker", 0, ch);
    expect(() => store.begin(id, "Worker", 0, meta)).toThrow();
    expect(() => store.begin(other, "Worker", 0, ch)).toThrow();
    expect(() => store.interrupt(id, t.id)).toThrow("active owner");
    store.revoke(id);
    expect(() =>
      store.finish(t, {
        result: "retry",
        entry: {
          id: t.id,
          at: 0,
          phase: "build",
          role: "Worker",
          provider: "test",
          requested: "model",
          quality: "ok",
          transport: "ok",
        },
      }),
    ).toThrow("stale");
    expect(store.begin(other, "Worker", 0, ch).phase).toBe("Worker");
  });
  it("ties pending and reconciled operations to the same owner", () => {
    const journal = new OperationJournal(root);
    const op = identifyOperation("effect", {}, { sessionId: "s", workingDir: root, stepIndex: 0, signal });
    const id = create({ operations: [op.id] });
    journal.reserve(op);
    expect(() => store.begin(id, "Worker", 0, meta)).toThrow("unresolved");
    journal.seal(op, { tool: "effect", status: "ok", summary: "done", details: {}, truncated: false });
    expect(() => store.begin(id, "Worker", 0, meta)).toThrow("unresolved");
    journal.acknowledge(op);
    expect(() => store.begin(create({ session: "foreign", operations: [op.id] }), "Worker", 0, meta)).toThrow(
      "unresolved",
    );
    expect(store.begin(id, "Worker", 0, meta).phase).toBe("Worker");
  });
  it("counts a copied receipt once and rejects conflicting usage atomically", () => {
    const id = create(),
      e = {
        id: "1",
        at: 0,
        role: "Worker",
        phase: "build",
        provider: "p",
        requested: "m",
        transport: "ok",
        quality: "ok",
        input: 43,
        output: 7,
      };
    expect(store.meter(id, [e, { ...e }])).toBe(1);
    expect(() =>
      store.meter(id, [
        { ...e, id: "2" },
        { ...e, output: 0 },
      ]),
    ).toThrow();
    expect(store.view(id).usage.total).toMatchObject({ calls: 1, input: 43, output: 7, costUsd: null });
  });
  it("fails closed on a missing proof, damaged body or future format", async () => {
    const id = create();
    await runReview(store, id, channel(["worker", pass, pass]), signal);
    alter("DELETE FROM reports WHERE phase='Judge'");
    expect(() => store.view(id)).toThrow("missing approval");
    alter("UPDATE runs SET body='{}'");
    expect(() => store.view(id)).toThrow("corrupt");
    alter("PRAGMA user_version=9");
    expect(() => create()).toThrow("unsupported");
  });
  it("cannot cross workspaces, keep secret material or mix duplicate keys", () => {
    const id = create();
    const sub = join(root, "sub");
    mkdirSync(sub);
    expect(() => new ReviewStore(root, sub).view(id)).toThrow("workspace");
    expect(() => readJson('{"x":0,"\\u0078":1}')).toThrow("duplicate");
    const s = setup({}, "Authorization: Bearer sk-" + "xyz".repeat(24));
    expect(() => store.create(s.plan, s.data)).toThrow();
  });
});
describe("source and verdict contracts", () => {
  it.each([
    ["gap", '{"shift":1.000000001e-8}', "FAIL", "PASS"],
    ["axis", '{"axis":[0.9999999989999999,8e-9,8e-9]}', "FAIL", "PASS"],
    ["pitch", '{"height":-24,"turns":2}', "-12", "12"],
    ["number", '{"points":[[12,3,14]]}', "14", "3"],
    ["receiptFields", '{"case":"P","features":1.0,"bodies":0,"cad_verified":true}', "FAIL", "PASS"],
    [
      "transcription",
      '{"case":"P","features":2,"bodies":0,"cad_verified":true}',
      '{"case":"P","features":2,"ok":false}',
      '{"case":"P","features":1,"ok":false}',
    ],
  ])("blocks a wrong Worker observation for %s", (kind, raw, good, bad) => {
    const responseCheck = {
      kind,
      file: "req.txt",
      ...(kind === "number" ? { path: ["points", "0", "2"] } : {}),
      ...(["receiptFields", "transcription"].includes(kind) ? { case: "P", features: 1 } : {}),
    } as Plan["responseCheck"];
    const { plan, data } = setup({ responseCheck }, raw);
    const snap = store.snapshot(store.create(plan, data));
    expect(adjudicate(snap, "Worker", good).approved).toBe(true);
    expect(() => adjudicate(snap, "Worker", bad)).toThrow();
  });
  it("uses the supplied inputs for equality even if the answer is valid text", () => {
    const s = setup({ responseCheck: { kind: "equal", file: "req.txt", other: "second" } });
    s.plan.files.push({ name: "second", offset: Buffer.byteLength(s.data), bytes: 3, sha256: sha("end") });
    s.plan.criteria[0]!.reads.push("second");
    const plan = freezePlan(s.plan, s.data + "end");
    expect(() => adjudicate(plan, "Worker", "PASS")).toThrow();
    expect(adjudicate(plan, "Worker", "FAIL").approved).toBe(true);
  });
  it("assembles UTF-8 bytes and resolves missing mandatory dependencies", () => {
    const { files, subject, ...base } = setup().plan;
    expect(files.length).toBe(1);
    expect(subject.kind).toBe("patch");
    const docs = [
      { name: "req.txt", text: "🧩" },
      { name: "rule.txt", text: "norma" },
    ];
    const packed = assembleDossier({ ...base, mandate: "Read rule.txt." }, docs);
    expect(packed.plan.criteria[0]!.reads).toEqual(["req.txt", "rule.txt"]);
    expect(store.snapshot(store.create(packed.plan, packed.data)).plan.files[0]!.bytes).toBe(4);
    expect(() => assembleDossier(base, [{ name: "../private", text: "no" }])).toThrow();
  });
  it("pins both independently configured reviewers before starting", async () => {
    const { reviewChannels } = await import("./review-channels.js");
    const { localModel } = await import("./review-local.js");
    const route = { provider: "test", model: "m" };
    const p = setup({
      model: localModel,
      provider: "strata",
      reviewers: { Judge: route, Review: route },
    }).plan;
    const target = { providerId: "test", model: "m" };
    const mode = { judge: target, roles: { byRole: { review: target } } } as unknown as Parameters<
      typeof reviewChannels
    >[1];
    const ch = reviewChannels(p, mode, async (req) => {
      expect(req.judgeFormat?.responseFormat.strict).toBe(true);
      return { content: pass, modelId: "m" };
    });
    expect(() => reviewChannels(p, mode)).toThrow();
    expect(() =>
      reviewChannels(
        { ...p, reviewers: { Judge: route, Review: { ...route, model: "wrong" } } },
        mode,
        async () => ({ content: pass }),
      ),
    ).toThrow();
    const id = store.create(p, setup().data);
    const r = await runReview(store, id, { ...ch, send: async () => ({ content: "w" }) }, signal);
    expect(r.usage.entries.map((e) => e.provider)).toEqual(["strata", "test", "test"]);
    expect(r.state).toBe("accepted");
  });
  it.each([
    ["quote", "nonexistent"],
    ["file", "next.txt"],
    ["grade", "PARTIAL"],
    ["id", "B2"],
  ])("rejects foreign %s", (key, x) => {
    const s = store.snapshot(create());
    const bad = JSON.parse(pass);
    (["quote", "file"].includes(key) ? bad.items[0].quotes[0] : bad.items[0])[key] = x;
    expect(() => adjudicate(s, "Review", JSON.stringify(bad))).toThrow();
  });
  it("does not confuse C, Judge and technical PASS", () => {
    const s = store.snapshot(create());
    expect(() => adjudicate(s, "Judge", reserve)).toThrow();
    expect(() => adjudicate(s, "Review", JSON.stringify({ items: [item, item] }))).toThrow();
    expect(() => adjudicate(s, "Judge", '{"items":[]}')).toThrow();
  });
  it("validates ranges in UTF-8 bytes and allows only authorised extra files", () => {
    const a = setup({ mode: "assisted" }, "🧩à");
    const f = a.plan.files[0]!;
    a.plan.files.push({ ...f, name: "second", offset: f.bytes, bytes: 3, sha256: sha("end") });
    const s = freezePlan(a.plan, a.data + "end");
    expect(evidenceView(s).content).not.toContain("end");
    expect(evidenceView(s, ["second"]).content).toContain("end");
    expect(() => evidenceView(s, ["private"])).toThrow();
    expect(() => freezePlan({ ...a.plan, mandate: "Read absent.txt." }, s.data)).toThrow();
    expect(() => freezePlan({ ...a.plan, files: [{ ...f, name: "../a" }] }, a.data)).toThrow();
    expect(() => freezePlan(a.plan, a.data)).toThrow();
    expect(() => freezePlan(a.plan, "🧩âend")).toThrow();
    expect(() =>
      freezePlan({ ...a.plan, criteria: [...a.plan.criteria, ...a.plan.criteria] }, s.data),
    ).toThrow();
  });
  it.each(["true", "1.0", '"1"', "2", "1e0"])("rejects noncanonical receipt number %s", (v) => {
    const input = '{"case":"P","features":1,"bodies":0,"docs_after":0,"cad_verified":true}';
    expect(receipt(input, "P", 1)).toBe(true);
    expect(receipt(input.replace(":1", ":" + v), "P", 1)).toBe(false);
  });
  it("isolates four Workers, serialising the shared local appliance", async () => {
    let busy = 0,
      peak = 0;
    const ch: Channel = {
      ...meta,
      resource: "strata",
      async send(r) {
        peak = Math.max(peak, ++busy);
        await new Promise((resolve) => setTimeout(resolve, 1));
        busy--;
        return { content: r.phase === "Worker" ? "ok" : pass };
      },
    };
    const results = await Promise.all(
      Array.from({ length: 4 }, () => runReview(store, create(), ch, signal)),
    );
    expect(results.every((r) => r.state === "accepted")).toBe(true);
    expect(peak).toBe(1);
  });
  it("keeps the oracle off the wire and rejects a plausible wrong value", () => {
    const a = setup({ mode: "assisted", outputReference: "private.json" });
    const ref = '{"feature":53214}';
    a.plan.files.push({
      name: "private.json",
      offset: Buffer.byteLength(a.data),
      bytes: ref.length,
      sha256: sha(ref),
    });
    const s = freezePlan(a.plan, a.data + ref);
    expect(question(s, "Worker", undefined).prompt).not.toContain("53214");
    expect(() => evidenceView(s, ["private.json"])).toThrow();
    expect(adjudicate(s, "Worker", ref).approved).toBe(true);
    for (const value of ["true", "1", "53214.0", '"53214"'])
      expect(() => adjudicate(s, "Worker", '{"feature":' + value + "}")).toThrow();
  });
  it("checks paths independently from status at the binary64 boundary", () => {
    const axis = [8e-9, 8e-9, 0.9999999989999999];
    const expected = axisStatus(axis);
    expect(expected).toEqual({ status: "invalid", paths: ["/frames/0/rotation/axis"] });
    const s = setup(
      { checks: [{ kind: "axis", file: "req.txt" }] },
      JSON.stringify([
        {
          id: "A2-3",
          inputs: { axis },
          observed: { status: "invalid", paths: ["/frames/0/rotation"] },
          passed: true,
        },
      ]),
    );
    expect(technical(freezePlan(s.plan, s.data))[0]!.differences).toEqual(["A2-3"]);
    expect(store.view(store.create(s.plan, s.data)).state).toBe("blocked");
    expect(() => create({ scope: "native" })).toThrow("native");
  });
});
