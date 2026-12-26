import { describe, expect, it } from "vitest";
import type { Item, Step } from "./model";
import { finishedRuns, nativeRun, nextCommands, runFiles } from "./run";

const step = (tool: string, r: unknown, status: Step["status"] = "ok"): Step => ({ id: tool + Math.random(), tool: `mcp.b.${tool}`, line: tool, status, summary: typeof r === "string" ? r : JSON.stringify(r), durationMs: 1000 });
const aio = (scenario: string, status: string, tick: number, id = scenario) => step("factorio_aio", { status, phase: "journey", scenario: `demo/${scenario}`, version: "Version: 2.1.25 (build 1)", mods: [{ name: "demo", version: "0.15.0" }], cases: { [id]: { status, observations: [{ tick: 1 }, { tick }] } } });

describe("finished runs", () => {
  it("native results come from the bridge, latest per case, and a failed run is never a pass", () => {
    const r = nativeRun([aio("lift-cs", "FAIL", 12, "lift_cs"), aio("lift-cs", "PASS", 300, "lift_cs"), aio("r65-up", "PASS", 538)])!;
    expect(r.rows).toEqual([{ name: "Lift cs", pass: true, tick: 300 }, { name: "R65 up", pass: true, tick: 538 }]);
    expect([r.passed, r.engine, r.mods[0].version]).toEqual([2, "2.1.25", "0.15.0"]);
    const crashed = step("factorio_aio", { status: "FAIL", scenario: "d/a", cases: { a: { status: "PASS", observations: [{ tick: 3 }] } } });
    expect(nativeRun([crashed])!.passed).toBe(0);
    expect(nativeRun([step("factorio_aio", "timed out", "error"), step("factorio_lua_tests", { status: "PASS", cases: { a: {} } })])).toBeNull();
  });

  it("lists the records this run wrote", () => {
    const files = runFiles([
      step("factorio_mod_build", { ok: true, absolute_path: "/w/Factorio-Mods/Builds/aa/m_1.0.0.zip", handoff: { path: "Factorio-Mods/Builds/aa/FORGEWORKS-PROJECT-STATE.md" } }),
      step("factorio_checkpoint", { sha256: "x", continuation: { written: true, absolute_path: "/w/kit/FOI-CONTINUATION-RECOVERY52.md" } }),
      step("factorio_checkpoint", { sha256: "x", continuation: { written: false, reason: "x" } }),
    ]);
    expect(files.map((f) => f.path)).toEqual(["/w/kit/FOI-CONTINUATION-RECOVERY52.md", "/w/Factorio-Mods/Builds/aa/FORGEWORKS-PROJECT-STATE.md"]);
    expect(runFiles([step("factorio_checkpoint", { sha256: "x" })])).toEqual([]);
  });

  it("offers one next command per mod, from the bridge first", () => {
    const b = (t: string) => step("factorio_mod_build", { ok: true, handoff: { next_command: `cont ${t}` } });
    expect(nextCommands([], "Done.\n\n`cont Forgeworks: Orbital Industry`")).toEqual({ commands: ["cont Forgeworks: Orbital Industry"], text: "Done." });
    expect(nextCommands([b("A Mod"), b("B: Mod"), b("A Mod")], "Done.\n\ncont A")).toEqual({ commands: ["cont A Mod", "cont B: Mod"], text: "Done." });
    for (const t of ["Shall I continue?", "cont with the rest of the work.", "Done."]) expect(nextCommands([], t)).toEqual({ commands: [], text: t });
  });

  it("folds only runs that ended with an answer", () => {
    const u = (id: string, steered = false): Item => ({ kind: "user", id, text: id, steered });
    const a = (id: string, note = false): Item => ({ kind: "assistant", id, text: id, note });
    const act = (id: string): Item => ({ kind: "activity", id, steps: [step("x", "")] });
    const bad: Item = { kind: "notice", id: "n", text: "failed", tone: "error" };
    const items = [u("1"), act("a"), a("note", true), u("s", true), act("b"), a("done"), u("2"), a("plain"), u("3"), act("c"), bad, u("4"), act("d"), a("so far")];
    expect(finishedRuns(items, false).map((r) => [r.from, r.answer, r.count])).toEqual([[1, 5, 2], [12, 13, 1]]);
    expect(finishedRuns(items, true).map((r) => r.from)).toEqual([1]);
  });
});
