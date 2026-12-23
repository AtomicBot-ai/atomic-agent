import { describe, expect, it } from "vitest";
import { categoryFor, changelogEntry, historyByKit, kitOf, luaRuns, sectionBullets, acceptanceBlock, acceptanceCandidates, bridgeHealth, failureReport, stillOpen } from "./factorio";
import type { Item } from "./model";

const answer = `### Tests
| a | b |
### Still open
- Dev payload \`scripts/test_recovery53_corridor.lua\` must be stripped before STABLE.
- Native acceptance still PENDING: cs2 default-off smoke, connected preclaim, LTN dedicated up/down.
- Next objective: stage an AIO probe.
`;

describe("factorio helpers", () => {
  it("reads the Still open list", () => {
    const open = stillOpen(answer);
    expect(open).toHaveLength(3);
    expect(open[0]).toBe("Dev payload scripts/test_recovery53_corridor.lua must be stripped before STABLE.");
    expect(stillOpen("no list here")).toEqual([]);
  });
  it("splits native acceptance items", () => {
    expect(acceptanceCandidates(stillOpen(answer))).toEqual(["cs2 default-off smoke", "connected preclaim", "LTN dedicated up/down"]);
  });
  it("flags slow failures and frequent failures", () => {
    const step = (id: string, tool: string, status: "ok" | "error", ms: number, summary?: string) => ({ id, tool, line: "", status, durationMs: ms, summary });
    const items: Item[] = [{ kind: "activity", id: "a", steps: [
      step("1", "bridge.factorio_checkpoint", "error", 81_500), step("2", "bridge.factorio_checkpoint", "ok", 1500),
      step("3", "bridge.factorio_find", "error", 0), step("4", "bridge.factorio_lua_tests", "error", 0, "Skipped a duplicate Lua request."),
      step("5", "bridge.factorio_lua_tests", "ok", 100), step("6", "os.fs.read", "ok", 1),
    ] }];
    const h = bridgeHealth(items);
    expect(h[0].tool).toBe("factorio_checkpoint");
    expect(h[0].flag).toMatch(/long wait/);
    const lua = h.find((x) => x.tool === "factorio_lua_tests")!;
    expect([lua.failed, lua.skipped]).toEqual([0, 1]);
    expect(h.some((x) => x.tool === "fs.read" || x.tool === "read")).toBe(false);
  });
});

describe("failure report", () => {
  it("lists failed bridge calls with args and cleaned output", () => {
    const items: Item[] = [{ kind: "activity", id: "a", steps: [
      { id: "1", tool: "b.factorio_find", line: "", status: "error", durationMs: 100, args: '{"pattern":"x"}',
        summary: "<<<UNTRUSTED EXTERNAL CONTENT ab12>>>\nfactorio_find requires ['path'].\n<<<END UNTRUSTED EXTERNAL CONTENT ab12>>>" },
      { id: "2", tool: "b.factorio_lua_tests", line: "", status: "error", summary: "Skipped a duplicate Lua request." },
      { id: "3", tool: "b.factorio_edit", line: "", status: "ok" },
    ] }];
    const r = failureReport(items, "Cybersyn 2");
    expect(r).toContain("# Bridge failures: Cybersyn 2");
    expect(r).toContain("1 failed call");
    expect(r).toContain('{"pattern":"x"}');
    expect(r).toContain("factorio_find requires ['path'].");
    expect(r).not.toContain("UNTRUSTED");
    expect(r).not.toContain("lua_tests");
    expect(failureReport([], "x")).toBe("");
  });
});

describe("acceptance block", () => {
  it("writes each check with its status", () => {
    const b = acceptanceBlock([
      { id: "a", text: "cs2 smoke", status: "pass", note: "", version: "0.15.0", updatedAt: 1 },
      { id: "b", text: "LTN up/down", status: "fail", note: "train stuck", version: "0.15.0", updatedAt: 1 },
      { id: "c", text: "preclaim", status: "pending", note: "", version: "0.14.0", updatedAt: 1 },
    ]);
    expect(b).toContain("- PASSED (0.15.0): cs2 smoke");
    expect(b).toContain("- FAILED (0.15.0): LTN up/down — train stuck");
    expect(b).toContain("- PENDING: preclaim");
    expect(b.endsWith("\n\n")).toBe(true);
    expect(acceptanceBlock([])).toBe("");
  });
});

describe("test history", () => {
  const res = (passed: number, total: number, extra = {}) => JSON.stringify({ ok: passed === total, scope: "Lua host only", native: "NOT RUN", passed, total, source: "Factorio-Mods/Tests/FOI-recovery53/modsrc/foi_0.15.0", ...extra });
  it("reads results and finds when failing began", () => {
    const turns = [
      { kind: "assistant_tool_call", tool: "b.factorio_lua_tests", args: { path: "x" }, at: 1 },
      { kind: "tool_result", tool: "b.factorio_lua_tests", status: "ok", summary: res(2, 2), at: 2 },
      { kind: "assistant_tool_call", tool: "b.factorio_lua_tests", at: 3 },
      { kind: "tool_result", tool: "b.factorio_lua_tests", status: "error", summary: "<<<UNTRUSTED EXTERNAL CONTENT a>>>\n" + res(1, 2, { failed: "case 7e" }) + "\n<<<END UNTRUSTED EXTERNAL CONTENT a>>>", at: 4 },
      { kind: "assistant_tool_call", tool: "b.factorio_lua_tests", at: 5 },
      { kind: "tool_result", tool: "b.factorio_lua_tests", status: "error", summary: res(0, 2), at: 6 },
    ];
    const runs = luaRuns(turns, "s1", "Chat");
    expect(runs.map((r) => r.ok)).toEqual([true, false, false]);
    expect(runs[1].failedCase).toBe("case 7e");
    expect(runs[0].kit).toBe("FOI-recovery53");
    expect(runs[0].version).toBe("0.15.0");
    const h = historyByKit(runs);
    expect(h[0].failingSince?.at).toBe(4);
    expect(h[0].lastPass?.at).toBe(2);
  });
  it("kit names", () => {
    expect(kitOf("/w/Factorio-Mods/Tests/K1/modsrc/m_1.2.3")).toEqual({ kit: "K1", version: "1.2.3" });
  });
});

describe("changelog helper", () => {
  it("reads the Changes section and writes Factorio's layout", () => {
    const md = "### Changes\n- `scripts/ltn-scheduler.lua`: release_corridor now clears the fault ledger\n- Added test case 7e\n\n### Tests\n| a |";
    const b = sectionBullets(md, /^changes$/i);
    expect(b).toHaveLength(2);
    expect(categoryFor("Fixed a desync")).toBe("Bugfixes");
    expect(categoryFor("Added LTN support")).toBe("Compatibility");
    const e = changelogEntry("0.16.0", "2026-12-21", [{ category: "Bugfixes", text: "Fault ledger no longer stale" }, { category: "Changes", text: "Tidy." }]);
    expect(e.split("\n").slice(0, 7)).toEqual(["-".repeat(99), "Version: 0.16.0", "Date: 2026-12-21", "  Changes:", "    - Tidy.", "  Bugfixes:", "    - Fault ledger no longer stale."]);
  });
});

import { checkpointBlock } from "./factorio";
describe("checkpointBlock", () => {
  it("lists the newest saved objectives with their revision", () => {
    const now = 1_000_000_000;
    const b = checkpointBlock([
      { project: "Factorio-Mods/Tests/kit", objectives: ["Fix custody test", "Rebuild"], updatedAt: now - 5 * 60000, sha256: "a".repeat(64) },
      { project: "Factorio-Mods/Tests/empty", objectives: [], updatedAt: now, sha256: "b".repeat(64) },
    ], now);
    expect(b).toContain("Factorio-Mods/Tests/kit (revision " + "a".repeat(64) + ", saved 5 min ago):");
    expect(b).toContain("- Fix custody test");
    expect(b).toContain("expected_sha256");
    expect(b).not.toContain("empty");
    expect(checkpointBlock([])).toBe("");
  });
  it("cont <mod> carries only that mod's checkpoint", () => {
    const r = (project: string, mod: string, objectives = ["do " + mod]) => ({ project, objectives, updatedAt: 1, sha256: "a".repeat(64), mods: [mod] });
    const all = [r("T/ric", "Real Industrial Chemistry"), r("T/foi", "Forgeworks: Orbital Industry"), r("T/fsf", "Stellar Foundry", [])];
    const b = checkpointBlock(all, 1, "cont Forgeworks: Orbital Industry");
    expect(b).toContain("T/foi"); expect(b).not.toContain("T/ric");
    expect(checkpointBlock(all, 1, "note\ncont forgeworks orbital industry")).not.toContain("T/ric");
    expect(checkpointBlock(all, 1, "cont Stellar Foundry")).toBe("");
    expect(checkpointBlock(all, 1, "cont")).toContain("T/ric");
    expect(checkpointBlock(all, 1, "cont Something Else")).toContain('The request says "Something Else"');
  });
});
