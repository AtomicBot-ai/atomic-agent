import { describe, expect, it } from "vitest";

import { serialiseIndexWrite } from "./fs-index-write-queue.js";

describe("serialiseIndexWrite (ATO-2789)", () => {
  it("runs tasks on one file one at a time, in arrival order, whatever the path spelling", async () => {
    const log: string[] = [];
    const task = (name: string, ms: number) => async () => {
      log.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      log.push(`end ${name}`);
    };
    await Promise.all([
      serialiseIndexWrite("/tmp/aa-queue/s1/index.json", task("a", 20)),
      serialiseIndexWrite("/tmp/aa-queue/s1/../s1/index.json", task("b", 0)),
    ]);
    expect(log).toEqual(["start a", "end a", "start b", "end b"]);
  });

  it("keeps going after a failed task and returns each task's own result", async () => {
    const failed = serialiseIndexWrite("/tmp/aa-queue/s2/index.json", async () => {
      throw new Error("disk full");
    });
    const next = serialiseIndexWrite("/tmp/aa-queue/s2/index.json", async () => "written");
    await expect(failed).rejects.toThrow("disk full");
    await expect(next).resolves.toBe("written");
  });

  it("does not hold up tasks on another file", async () => {
    let otherDone = false;
    const slow = serialiseIndexWrite("/tmp/aa-queue/s3/index.json", async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return otherDone;
    });
    await serialiseIndexWrite("/tmp/aa-queue/s4/index.json", async () => {
      otherDone = true;
    });
    expect(await slow).toBe(true);
  });
});
