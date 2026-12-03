import { describe, expect, it } from "vitest";

import { compressToolResult } from "../../compressor/result-compressor.js";
import { createEmptySessionState } from "../../session/session-state.js";
import { CANVAS_DETAIL } from "../../tools/canvas/canvas-render.js";
import { UI_DETAIL } from "../../tools/ui/ui-render.js";
import { appendBatchedTurns } from "./step-commit.js";

/**
 * ATO-3036: the stored tool_result rows of canvas.render and ui.render keep
 * the page and the component, so a host reopening the chat draws them again.
 */
describe("appendBatchedTurns display fields", () => {
  const page = { path: "/tmp/sales.html", title: "Sales", kind: "html", bytes: 900 };
  const spec = { kind: "decision", title: "Pick", options: [{ label: "A" }, { label: "B" }] };
  const results = [
    compressToolResult({ tool: "canvas.render", status: "ok", output: "wrote Sales", details: { [CANVAS_DETAIL]: page } }),
    compressToolResult({ tool: "ui.render", status: "ok", output: "showed Pick", details: { [UI_DETAIL]: spec } }),
  ];
  const calls = [{ tool: "canvas.render", args: {} }, { tool: "ui.render", args: {} }];

  it("records canvas and ui on an ordinary step's rows", () => {
    const state = appendBatchedTurns({
      state: createEmptySessionState({ id: "display-fields", workingDir: "/fixture" }),
      calls, results, reasoning: "", terminal: null, modelMode: "cloud",
    });
    const rows = state.turns.filter((t) => t.kind === "tool_result");
    expect(rows[0]).toMatchObject({ tool: "canvas.render", canvas: page });
    expect(rows[1]).toMatchObject({ tool: "ui.render", ui: spec });
  });

  it("records them before a tail reply too", () => {
    const state = appendBatchedTurns({
      state: createEmptySessionState({ id: "display-fields-reply", workingDir: "/fixture" }),
      calls: [...calls, { tool: "reply", args: { text: "Here it is." } }],
      results: [...results, compressToolResult({ tool: "reply", status: "ok", output: "Here it is." })],
      reasoning: "", terminal: "turn", modelMode: "cloud",
    });
    const rows = state.turns.filter((t) => t.kind === "tool_result");
    expect(rows[0]).toMatchObject({ canvas: page });
    expect(rows[1]).toMatchObject({ ui: spec });
  });
});
