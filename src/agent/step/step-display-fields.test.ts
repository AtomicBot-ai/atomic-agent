import { describe, expect, it } from "vitest";
import { displayTurnFields } from "./step-display-fields.js";
import { CANVAS_DETAIL, CANVAS_RENDER_TOOL } from "../../tools/canvas/canvas-render.js";
import { UI_DETAIL, UI_RENDER_TOOL } from "../../tools/ui/ui-render.js";

// ATO-3036: the stored tool_result row carries what a reopened chat needs to redraw.
describe("displayTurnFields", () => {
  const record = { path: "/tmp/p.html", title: "Page", kind: "html", bytes: 10 };
  const spec = { kind: "decision", title: "Pick", options: [{ label: "A" }, { label: "B" }] };

  it("takes the canvas of an ok canvas.render", () => {
    const out = displayTurnFields({ tool: CANVAS_RENDER_TOOL, status: "ok", summary: "s", details: { [CANVAS_DETAIL]: record } } as never);
    expect(out).toEqual({ canvas: record });
  });

  it("takes the spec of an ok ui.render", () => {
    const out = displayTurnFields({ tool: UI_RENDER_TOOL, status: "ok", summary: "s", details: { [UI_DETAIL]: spec } } as never);
    expect(out).toEqual({ ui: spec });
  });

  it("is empty for a failed call and for any other tool", () => {
    expect(displayTurnFields({ tool: CANVAS_RENDER_TOOL, status: "error", summary: "s", details: { [CANVAS_DETAIL]: record } } as never)).toEqual({});
    expect(displayTurnFields({ tool: "os.fs.read", status: "ok", summary: "s", details: { [UI_DETAIL]: spec } } as never)).toEqual({});
  });
});
