import { describe, expect, it } from "vitest";
import type { TerminalProductEvent } from "../../analytics/index.js";
import { getLocalModelDef } from "../../local-llm/index.js";
import { recordMs } from "./model-download-report.js";
import { ModelDownloadReports } from "./model-download-reports.js";

const def = getLocalModelDef("qwen-3.5-4b");
const job = (startedAt: string, finishedAt: string | null = null) => ({
  percent: 40,
  mmprojError: null,
  startedAt,
  finishedAt,
});

describe("model download reports per job (ATO-4754)", () => {
  it("sends one started for a job however often it is begun (pause, resume, re-watch)", () => {
    const sent: TerminalProductEvent[] = [];
    const reports = new ModelDownloadReports((e) => sent.push(e));
    reports.begin("chat-a", def, { trigger: "settings", projectorOnly: false });
    reports.begin("chat-a", def, { trigger: "settings", projectorOnly: false });
    expect(sent.map((e) => e.name)).toEqual(["model_download_started"]);
    reports.finish("chat-a", "ok", job("2026-12-07T10:00:00.000Z"));
    expect(sent.map((e) => e.name)).toEqual(["model_download_started", "model_download_finished"]);
  });

  it("an adopted job sends only its finish, with ms from its record", () => {
    const sent: TerminalProductEvent[] = [];
    const reports = new ModelDownloadReports((e) => sent.push(e));
    reports.adopt("chat-a", def, false);
    reports.finish("chat-a", "ok", job("2026-12-07T10:00:00.000Z", "2026-12-07T10:01:00.000Z"));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ name: "model_download_finished", trigger: "other", ms: 60_000, result: "ok" });
  });

  it("adopting a job this process already reports keeps its started and its trigger", () => {
    const sent: TerminalProductEvent[] = [];
    const reports = new ModelDownloadReports((e) => sent.push(e));
    reports.begin("chat-a", def, { trigger: "onboarding", projectorOnly: false });
    reports.adopt("chat-a", def, false);
    reports.finish("chat-a", "failed", job("2026-12-07T10:00:00.000Z"));
    expect(sent.map((e) => e.name)).toEqual(["model_download_started", "model_download_finished"]);
    expect(sent[1]).toMatchObject({ trigger: "onboarding", result: "failed", percentReached: 40 });
  });

  it("never sends a second finish for the same job run", () => {
    const sent: TerminalProductEvent[] = [];
    const reports = new ModelDownloadReports((e) => sent.push(e));
    const record = job("2026-12-07T10:00:00.000Z", "2026-12-07T10:01:00.000Z");
    reports.adopt("chat-a", def, false);
    reports.finish("chat-a", "ok", record);
    reports.adopt("chat-a", def, false);
    reports.finish("chat-a", "ok", record);
    expect(sent).toHaveLength(1);
  });

  it("a finish with no open report sends nothing", () => {
    const sent: TerminalProductEvent[] = [];
    new ModelDownloadReports((e) => sent.push(e)).finish("chat-a", "cancelled");
    expect(sent).toEqual([]);
  });

  it("reads ms only from real record times", () => {
    expect(recordMs({ startedAt: "2026-12-07T10:00:00.000Z", finishedAt: "2026-12-07T10:00:05.000Z" })).toBe(5_000);
    expect(recordMs({ startedAt: "2026-12-07T10:00:00.000Z", finishedAt: null })).toBeUndefined();
    expect(recordMs({ startedAt: "garbage", finishedAt: "2026-12-07T10:00:05.000Z" })).toBeUndefined();
    expect(recordMs(null)).toBeUndefined();
  });
});
