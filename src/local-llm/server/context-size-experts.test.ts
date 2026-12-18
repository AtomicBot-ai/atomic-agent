import { describe, expect, it } from "vitest";

import {
  resolveKvBudgetMiB,
  resolveUnifiedMemoryKvRoomMiB,
} from "./context-size.js";

/**
 * ATO-2455: the window refit with experts on the CPU counts them off the
 * GPU (`modelSizeGb`), but on unified memory they still sit in RAM
 * (`systemModelSizeGb`), so the RAM side of the budget keeps them.
 */
describe("resolveKvBudgetMiB with experts kept in RAM on unified memory", () => {
  // A 32 GiB Mac whose Metal working set is ~21.3 GiB; a 22.4 GB model
  // with 20 GB of experts on the CPU leaves 2.4 GB on the GPU side.
  const input = {
    freeVramMiB: 21_845,
    modelSizeGb: 2.4,
    mmprojSizeGb: 0,
    systemMemoryMiB: 32 * 1024,
    computeReserveMiB: 1_024,
  };

  it("holds the budget to the room the whole model leaves in RAM", () => {
    const room = resolveUnifiedMemoryKvRoomMiB({
      systemMemoryMiB: 32 * 1024,
      modelSizeGb: 22.4,
      mmprojSizeGb: 0,
      computeReserveMiB: 1_024,
    });
    expect(resolveKvBudgetMiB({ ...input, systemModelSizeGb: 22.4 })).toBeCloseTo(room, 6);
    // Counting the experts as gone from RAM too would overstate it.
    expect(resolveKvBudgetMiB(input)).toBeGreaterThan(room + 10_000);
  });

  it("changes nothing on a GPU with memory of its own", () => {
    const { systemMemoryMiB: _none, ...dedicated } = input;
    expect(resolveKvBudgetMiB({ ...dedicated, systemModelSizeGb: 22.4 })).toBe(resolveKvBudgetMiB(dedicated));
  });
});
