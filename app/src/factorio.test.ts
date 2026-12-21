import { describe, expect, it } from "vitest";
import { acceptanceCandidates, bridgeHealth, stillOpen } from "./factorio";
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
