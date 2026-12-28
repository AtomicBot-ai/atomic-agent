import { WorkerGate, workerWidth } from "./global-workers.js";

/** Offline CLI smoke test. Both simulated roles draw from the same pool. */
export async function testWorkerGate() {
  const cases = [];
  for (const [requested, limit] of [[1, 4], [2, 4], [4, 4], [4, 2]] as const) {
    const routes = Array.from({ length: 16 }, () => ({ pool: "cloud", limit }));
    const effective = workerWidth(requested, routes);
    const gate = new WorkerGate(effective);
    let active = 0, peak = 0, completed = 0;
    const began = performance.now();
    await Promise.all(routes.map(async (route) => {
      const permit = await gate.enter(route);
      try {
        permit.start();
        peak = Math.max(peak, ++active);
        await new Promise<void>(resolve => setTimeout(resolve, 3));
        completed++;
      } finally {
        active--;
        permit.release();
      }
    }));
    const expected = Math.min(requested, limit);
    cases.push({
      requested, limit, effective, peak, completed,
      wallMs: Math.ceil(performance.now() - began),
      passed: effective === expected && gate.peakWorkers === peak &&
        peak === expected && completed === 16 && active === 0,
    });
  }
  return { cases, passed: cases.every(c => c.passed) };
}
