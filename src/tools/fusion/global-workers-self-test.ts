import { LOCAL_ROUTE, WorkerGate, workerWidth } from "./global-workers.js";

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
  // Two independent calls share the engine lane, including across providers.
  const calls = [new WorkerGate(4), new WorkerGate(4)];
  let active = 0, peak = 0, completed = 0;
  await Promise.all(Array.from({ length: 16 }, async (_, i) => {
    const permit = await calls[i % 2]!.enter(LOCAL_ROUTE);
    try {
      permit.start();
      peak = Math.max(peak, ++active);
      await new Promise<void>(resolve => setTimeout(resolve, 2));
      completed++;
    } finally {
      active--;
      permit.release();
    }
  }));
  const local = { completed, peak, calls: calls.length, passed:
    peak === 1 && completed === 16 && calls.every(c => c.peakFor("local") === 1) };
  const mixedGate = new WorkerGate(4);
  const routes = [LOCAL_ROUTE, LOCAL_ROUTE, ...Array.from({ length: 3 }, () => ({ pool: "cloud", limit: 4 }))];
  await Promise.all(routes.map(async route => {
    const p = await mixedGate.enter(route);
    try {
      p.start();
      await new Promise<void>(resolve => setTimeout(resolve, 2));
    } finally { p.release(); }
  }));
  const mixed = { local: mixedGate.peakFor("local"), cloud: mixedGate.peakFor("cloud"), total: mixedGate.peakWorkers };
  return { cases, local, mixed, passed: cases.every(c => c.passed) && local.passed &&
    mixed.local === 1 && mixed.cloud === 3 && mixed.total === 4 };
}
