import type { ModelDownloadResult, ModelDownloadTrigger, TerminalProductEvent } from "../../analytics/index.js";
import type { LocalModelDef } from "../../local-llm/index.js";
import {
  adoptedModelDownloadReport,
  beginModelDownloadReport,
  type FinishedJob,
  type ModelDownloadReport,
} from "./model-download-report.js";

/**
 * The chat-model downloads this process is reporting (ATO-4754), keyed by
 * download job id, so one job sends one `model_download_started` and one
 * `model_download_finished` however often it is watched:
 *
 *  - a pause, a detached watch (another pull of the same kind, the TUI
 *    closing) leave the job open; resuming or re-watching it reuses the
 *    open report and sends no second `started`;
 *  - a job adopted from an earlier launch, or found finished, gets a
 *    finish-only report (no `started`, `ms` from its record);
 *  - a finish is sent once per job run (`id` plus the record's
 *    `startedAt`), so a held landing that is adopted again does not
 *    send it twice.
 */
export class ModelDownloadReports {
  private readonly open = new Map<string, ModelDownloadReport>();
  private readonly finished = new Set<string>();

  constructor(private readonly send: (event: TerminalProductEvent) => void) {}

  /** A pull the operator asked for: the job's open report, else a new one (sends `started`). */
  begin(
    jobId: string,
    def: LocalModelDef,
    options: { trigger: ModelDownloadTrigger; projectorOnly: boolean },
  ): void {
    if (this.open.has(jobId)) return;
    this.open.set(jobId, beginModelDownloadReport(def, { ...options, send: this.send }));
  }

  /** A job this process did not start: the open report, else a finish-only one. */
  adopt(jobId: string, def: LocalModelDef, projectorOnly: boolean): void {
    if (this.open.has(jobId)) return;
    this.open.set(jobId, adoptedModelDownloadReport(def, { trigger: "other", projectorOnly, send: this.send }));
  }

  /** Whether a report is open for the job. */
  isOpen(jobId: string): boolean {
    return this.open.has(jobId);
  }

  /** Send the job's finish, once per job run; a job with no open report sends nothing. */
  finish(jobId: string, result: ModelDownloadResult, job?: FinishedJob | null): void {
    const report = this.open.get(jobId);
    if (!report) return;
    this.open.delete(jobId);
    const key = job?.startedAt ? `${jobId}@${job.startedAt}` : null;
    if (key !== null) {
      if (this.finished.has(key)) return;
      this.finished.add(key);
    }
    report.finish(result, job);
  }
}
