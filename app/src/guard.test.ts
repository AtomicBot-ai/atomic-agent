// The Guard's observer must warn, steer and stop exactly where Forgeworks AI's does.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { guidance as ourGuidance, label as ourLabel, observe } from "./guard-desktop";
import { guardStep, type GuardTurn } from "./guard";

const desktop = createRequire(import.meta.url)("../../desktop/main/guard.cjs");

type Ev = [string, Record<string, unknown>];
function call(id: number, tool: string, status: string, summary = "", label = "{}"): Ev[] {
  return [["tool_progress", { call_id: `c${id}`, tool, label }], ["tool_result", { call_id: `c${id}`, tool, status, summary, line: tool }]];
}

const SEQUENCES: Record<string, Ev[]> = {
  "the same failing test over and over": Array.from({ length: 30 }, (_, i) => call(i, "mcp.local.factorio_lua_tests", "error", "1 failed")).flat(),
  "two reads in turn": Array.from({ length: 30 }, (_, i) => call(i, i % 2 ? "os.fs.read" : "os.fs.list", "ok", "same", `{"p":${i % 2}}`)).flat(),
  "failing campaign calls": Array.from({ length: 6 }, (_, i) => call(i, "mcp.local.factorio_campaign", "error", `try ${i}`)).flat(),
  "edits between reads reset the window": Array.from({ length: 40 }, (_, i) => call(i, i % 5 === 4 ? "mcp.local.factorio_edit" : "os.fs.read", "ok", "x")).flat(),
  "different reads every time": Array.from({ length: 30 }, (_, i) => call(i, "os.fs.read", "ok", `file ${i}`, `{"path":"f${i}"}`)).flat(),
  "graphics refused twice (rules §9)": Array.from({ length: 2 }, (_, i) => call(i, "mcp.local.blender_render", "error", "render_probe refused: bridge graphics are off (owner policy file). Forgeworks rules §9")).flat(),
  "grouped read-only status calls keep the window": Array.from({ length: 30 }, (_, i) => call(i, "mcp.local.forgeworks_status", "error", "same")).flat(),
  "mixed failures across three tools": Array.from({ length: 30 }, (_, i) => call(i, ["os.fs.read", "mcp.local.factorio_find", "os.fs.grep"][i % 3], i % 4 ? "error" : "ok", `r${i}`)).flat(),
};

describe("Guard parity with guard.cjs", () => {
  for (const [name, events] of Object.entries(SEQUENCES)) {
    it(name, () => {
      const a: any = {}, b: any = {};
      const ours: unknown[] = [], theirs: unknown[] = [];
      for (const [kind, p] of events) {
        ours.push(observe(a, kind, p) ?? null);
        theirs.push(desktop(b, kind, p) ?? null);
      }
      expect(ours).toEqual(theirs);
      expect(a.loopWatch.calls).toBe(b.loopWatch.calls);
    });
  }

  it("sends the same recovery guidance and label", () => {
    expect(guardStep({ turnId: "t", sessionId: "s", project: "p" }, "x", null)).toEqual([]);
    const { guidance, label } = desktop;
    expect(ourLabel).toBe(label);
    expect(ourGuidance(true)).toBe(guidance(true));
    expect(ourGuidance(false)).toBe(guidance(false));
  });
});

describe("guardStep", () => {
  it("in plan mode keeps no records and does not steer, but still stops", () => {
    const rec: GuardTurn = { turnId: "t", sessionId: "s", project: "p1", local: false };
    const kinds = SEQUENCES["the same failing test over and over"].flatMap(([k, p]) => guardStep(rec, k, p)).map((a) => a.kind);
    expect(kinds.filter((k) => k === "record" || k === "steer" || k === "memo")).toEqual([]);
    expect(kinds).toContain("cancel");
  });

  it("records results, steers once, then warns and stops a cycle", () => {
    const rec: GuardTurn = { turnId: "t", sessionId: "s", project: "p1" };
    const actions = SEQUENCES["the same failing test over and over"].flatMap(([k, p]) => guardStep(rec, k, p));
    const kinds = actions.map((a) => a.kind);
    expect(kinds.filter((k) => k === "record")).toHaveLength(30);
    expect(kinds.filter((k) => k === "steer")).toHaveLength(1);
    const steer = actions.find((a) => a.kind === "steer")!;
    expect(steer).toMatchObject({ text: expect.stringContaining("Run existing kit tests with factorio_lua_tests") });
    const memo = actions.find((a) => a.kind === "memo");
    expect(memo).toMatchObject({ kind: "memo", factorio: true });
    const cancel = kinds.indexOf("cancel");
    expect(cancel).toBeGreaterThan(0);
    expect(kinds.slice(cancel + 1).every((k) => k === "record")).toBe(true);
    expect(actions.find((a) => a.kind === "note" && a.stop)).toMatchObject({ text: expect.stringMatching(/^Guard 9 TEST requested a stop after \d+ tool results/) });
    // Stopped: nothing more is observed, only recorded.
    expect(guardStep(rec, ...call(99, "os.fs.read", "ok")[1]).map((a) => a.kind)).toEqual(["record"]);
  });
});

describe("Bridge 3 graphics switch (rules §9)", () => {
  it("notes the first refusal and stops on the second", () => {
    const g: any = {};
    const refused = { tool: "mcp.local.blender_render", status: "error", summary: "render_probe refused: bridge graphics are off (owner policy file)" };
    observe(g, "tool_progress", { call_id: "a", tool: refused.tool, label: "{}" });
    const first: any = observe(g, "tool_result", { call_id: "a", ...refused });
    expect(first?.stop).toBe(false);
    expect(first?.text).toMatch(/rules §9/);
    observe(g, "tool_progress", { call_id: "b", tool: refused.tool, label: "{}" });
    const second: any = observe(g, "tool_result", { call_id: "b", ...refused });
    expect(second?.stop).toBe(true);
  });
});
