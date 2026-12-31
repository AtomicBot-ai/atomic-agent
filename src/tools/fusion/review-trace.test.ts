import { it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assembleDossier } from "./review-contract.js";
import { ReviewStore } from "./review-store.js";
import { importReceipts } from "./review-trace.js";
import { step } from "./review-phases.js";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "evidence-"));
  const store = new ReviewStore(dir, dir);
  const job = {
    source: "runtime",
    mode: "full",
    scope: "offline",
    cycleId: "x",
    mandate: "check",
    criteria: [{ id: "A", reads: ["input.txt"], requirement: "check" }],
  } as const;
  const { plan, data } = assembleDossier(
    {
      ...job,
      criteria: [{ id: "A", reads: ["input.txt"], requirement: "check" }],
      trace: { taskId: "c45qwen2", purpose: "code" },
    },
    [{ name: "input.txt", text: "hello" }],
  );
  const id = store.create(plan, data);
  return { id, store, clean: () => rmSync(dir, { recursive: true, force: true }) };
}
const row = {
  runId: "G36",
  taskId: "c45qwen2",
  attemptId: "a",
  role: "explore",
  purpose: "code",
  provider: "strata",
  requested: "qwen",
  server: "127.0.0.1:9933",
  at: 1,
  transport: "ok",
  quality: "valid",
  input: 10,
  output: 12,
};
it("separates direct receipts by source run and leaves the decision untouched", () => {
  const { store, id, clean } = fixture();
  try {
    const batch = importReceipts([row, { ...row, runId: "G38", purpose: "review" }]);
    expect(store.meter(id, batch)).toBe(2);
    expect(store.meter(id, batch)).toBe(0);
    expect(() => store.meter(id, importReceipts([{ ...row, output: 14 }]))).toThrow(/different usage/);
    expect(store.view(id)).toMatchObject({ state: "Worker", usage: { total: { output: 24, cache: null } } });
    expect(store.view(id).usage.entries[0]).toMatchObject({
      location: "loopback",
      purpose: "code",
      role: "explore",
      path: "direct",
    });
  } finally {
    clean();
  }
});
it("links repairs across reopened attempts", async () => {
  const { store, id, clean } = fixture();
  try {
    const ch = {
      model: "qwen",
      provider: "strata",
      server: row.server,
      send: async () => ({ content: "no", stop: "length" }),
    };
    for (let i = 0; i < 2; i++) await step(store, id, ch, new AbortController().signal);
    const [first, second] = store.view(id).usage.entries;
    expect(second).toMatchObject({
      runId: id,
      taskId: row.taskId,
      purpose: "code",
      path: "mandate",
      parentAttemptId: first!.id,
      location: "loopback",
    });
  } finally {
    clean();
  }
});
it("rejects extra fields and non-host server values", () => {
  for (const bad of [
    { header: "x" },
    { server: "https://a/" },
    { attemptId: "" },
    { input: -1 },
    { at: undefined },
  ])
    expect(() => importReceipts([{ ...row, ...bad }])).toThrow();
});
