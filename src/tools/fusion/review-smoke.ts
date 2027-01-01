import { assembleDossier } from "./review-contract.js";
import { runReview, TransportFailure, type Channel } from "./review-phases.js";
import { ReviewStore } from "./review-store.js";

// Uses the advisor test fixture directory, never the active user's profile.
export async function testEvidenceRecovery(dir: string) {
  const { plan, data } = assembleDossier(
    {
      source: "runtime",
      cycleId: "fixture",
      scope: "offline",
      mode: "full",
      mandate: "Check the two inputs",
      criteria: [{ id: "A", requirement: "Equal inputs", reads: ["a", "b"] }],
      responseCheck: { kind: "equal", file: "a", other: "b" },
    },
    [
      { name: "a", text: "14 mm" },
      { name: "b", text: "14 mm" },
    ],
  );
  const store = new ReviewStore(dir, dir);
  const id = store.create(plan, data);
  const calls: string[] = [];
  const ch: Channel = {
    provider: "fixture",
    model: "offline",
    async send({ phase }) {
      calls.push(phase);
      if (calls.length === 2) throw new TransportFailure(429, "busy");
      if (phase === "Worker") return { content: "PASS" };
      return {
        content: JSON.stringify({
          items: [
            {
              id: "A",
              grade: "PASS",
              reason: "equal",
              quotes: ["a", "b"].map((file) => ({ file, quote: "14 mm" })),
            },
          ],
        }),
      };
    },
  };
  const signal = new AbortController().signal;
  const before = await runReview(store, id, ch, signal);
  const after = await runReview(new ReviewStore(dir, dir), id, ch, signal);
  return {
    calls,
    paused: before.state,
    resumed: after.state,
    passed:
      before.state === "Judge" &&
      after.state === "accepted" &&
      calls.join(",") === "Worker,Judge,Judge,Review",
  };
}
