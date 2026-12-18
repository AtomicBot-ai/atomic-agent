import type { CompressedToolResult } from "../../compressor/result-compressor.js";
import type { CanvasRecord } from "../../tools/canvas/canvas-render.js";
import { canvasRecordOf } from "../../tools/canvas/canvas-frame.js";
import type { UiSpec } from "../../tools/ui/ui-render-spec.js";
import { uiSpecOf } from "../../tools/ui/ui-render.js";

/**
 * ATO-3036: the display-only fields of a result row. The page an ok
 * `canvas.render` wrote and the component an ok `ui.render` showed are
 * kept on the stored `tool_result` turn, so a host reopening the chat
 * draws them again (the live stream used to be the only way to them).
 * Never rendered into the prompt: the conversation renderer reads only
 * the summary. Empty for every other call and for a failed one.
 */
export function displayTurnFields(result: CompressedToolResult): { canvas?: CanvasRecord; ui?: UiSpec } {
  const canvas = canvasRecordOf(result);
  const ui = uiSpecOf(result);
  return { ...(canvas ? { canvas } : {}), ...(ui ? { ui } : {}) };
}
