import { it, expect } from "vitest";
import { costReport, type Entry } from "./review-store.js";
const e: Entry = {
  id: "e",
  role: "Worker",
  phase: "build",
  provider: "local",
  requested: "m",
  transport: "ok",
  quality: "ok",
  at: 1,
  path: "mandate",
  input: 10,
  output: 2,
  queueMs: 4,
  ms: 14,
};
it("charges attempts to accepted outcomes while keeping imports and unknowns distinct", () => {
  const report = costReport([
    { state: "accepted", entries: [e, { ...e, role: "Judge" }, { ...e, path: "direct" }] },
    { state: "blocked", entries: [e] },
    { state: "archive", entries: [{ ...e, path: undefined }] },
  ]);
  expect(report.mandates.tokensPerAcceptance).toBe(36);
  expect(report.mandates.roles[0]?.knownQueueMs).toBe(8);
  expect(report.mandates.costUsdPerAcceptance).toBeNull();
  expect(report.direct.total.calls).toBe(1);
  expect(report.legacy.total.calls).toBe(1);
  expect(
    costReport([{ state: "accepted", entries: [e, { ...e, output: undefined }] }]).mandates
      .tokensPerAcceptance,
  ).toBeNull();
  expect(costReport([{ state: "uncertain", entries: [e] }]).mandates.tokensPerAcceptance).toBeNull();
});
