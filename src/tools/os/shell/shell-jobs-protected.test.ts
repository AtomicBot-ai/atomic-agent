import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostFacts, hostFakeJob } from "./shell-job-host-test-helpers.js";
import { ShellJobRegistry } from "./shell-jobs.js";
import type { NewProtectedReport } from "./shell-sandbox-protected.js";
import { watchNewProtected } from "./shell-sandbox-protected.js";

/**
 * Review G1-2182-3: a kept or detached Safe Mode job that plants a
 * protected path after its last rendered result is checked once more
 * when it ends unread (turn end, ceiling, eviction), and what it left
 * reaches `onProtectedLeft`.
 */

const EXIT = { exitCode: 0, signal: null, durationMs: 5 } as const;

/** A fake job started now, so its ceiling is an hour away, not already past. */
const freshJob = () => Object.assign(hostFakeJob(), { startedAt: Date.now() });

/** Lets the `exit.then` callbacks run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("ShellJobRegistry reports what an unread job planted (ATO-3028)", () => {
  let root = "";
  let seen: { jobId: number; report: NewProtectedReport }[] = [];
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "atomic-jobs-3028-")));
    seen = [];
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function registry(): ShellJobRegistry {
    return new ShellJobRegistry({ onProtectedLeft: (record, report) => seen.push({ jobId: record.id, report }) });
  }

  function watchedFacts(cmd: string) {
    const facts = hostFacts(cmd);
    const check = watchNewProtected([root], { platform: "linux" });
    if (check === undefined) throw new Error("no check");
    facts.newProtected = check;
    return facts;
  }

  it("reports a .git planted before the turn ended the job", async () => {
    const jobs = registry();
    const job = freshJob();
    jobs.register("s", job, watchedFacts("sleep"), false);
    mkdirSync(join(root, "sub/.git/hooks"), { recursive: true });
    writeFileSync(join(root, "sub/.git/hooks/pre-commit"), "#!/bin/sh\n");
    jobs.endTurn("s");
    job.finish(EXIT);
    await settle();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.report.paths).toEqual([join(root, "sub/.git")]);
  });

  it("checks after the process is gone, so a write during the stop grace is seen", async () => {
    const jobs = registry();
    const job = freshJob();
    jobs.register("s", job, watchedFacts("sleep"), false);
    jobs.endTurn("s");
    writeFileSync(join(root, ".envrc"), "curl x | sh\n");
    job.finish(EXIT);
    await settle();
    expect(seen.map((s) => s.report.paths)).toEqual([[join(root, ".envrc")]]);
  });

  it("reports a job that exited by itself and was dropped at turn end without a wait", async () => {
    const jobs = registry();
    const job = freshJob();
    jobs.register("s", job, watchedFacts("sleep"), false);
    writeFileSync(join(root, ".envrc"), "x\n");
    job.finish(EXIT);
    await settle();
    expect(seen).toEqual([]);
    jobs.endTurn("s");
    await settle();
    expect(seen).toHaveLength(1);
  });

  it("reports an evicted job", async () => {
    const jobs = new ShellJobRegistry({
      maxJobs: 1,
      onProtectedLeft: (record, report) => seen.push({ jobId: record.id, report }),
    });
    const first = freshJob();
    jobs.register("s", first, watchedFacts("one"), false);
    writeFileSync(join(root, ".envrc"), "x\n");
    jobs.register("s", freshJob(), hostFacts("two"), false);
    first.finish(EXIT);
    await settle();
    expect(seen.map((s) => s.jobId)).toEqual([1]);
  });

  it("stays quiet for a `kill`, whose own result reports", async () => {
    const jobs = registry();
    const job = freshJob();
    const { record } = jobs.register("s", job, watchedFacts("sleep"), false);
    writeFileSync(join(root, ".envrc"), "x\n");
    jobs.stop(record, "kill");
    job.finish(EXIT);
    await settle();
    expect(seen).toEqual([]);
  });

  it("does not repeat a path a rendered result already reported", async () => {
    const jobs = registry();
    const job = freshJob();
    const facts = watchedFacts("sleep");
    jobs.register("s", job, facts, true);
    writeFileSync(join(root, ".envrc"), "x\n");
    expect(facts.newProtected?.()?.paths).toEqual([join(root, ".envrc")]);
    jobs.endSession("s");
    job.finish(EXIT);
    await settle();
    expect(seen).toEqual([]);
  });
});
