import type { ContractReport } from "./contract-checks.js";
import type { WorkerTaskResult } from "./worker-result.js";

// The structured trace remains authoritative. Never infer a missing decision
// from the worker's exit code or claim that a skipped check succeeded.
type Facts = {
  runId: string | undefined;
  outcome: string;
  requested: number;
  limit: number;
  peak: number;
  cloud: number | undefined;
  local: number | undefined;
  wallMs: number;
  queueMs: number;
  slowestMs: number;
  buildChanges: number;
  reviewChanges: number;
  contract: ContractReport | undefined;
};
const unknown = "n.d.";
const name = (id: string, index: number) =>
  /^[a-zA-Z0-9._-]{1,96}$/.test(id) ? id : "task#" + (index + 1);

export function delegateReport(
  rows: readonly WorkerTaskResult[],
  facts: Facts,
  label: (row: WorkerTaskResult) => string | undefined,
  technical: (row: WorkerTaskResult) => string,
  budget: number,
) {
  const checks = facts.contract?.checks ?? [];
  const checked = checks.filter(c => c.ok).length;
  const lines = rows.map((row, i) => {
    const audit = row.advisorReport;
    const judge = row.judge;
    const op = audit?.operation;
    const own = checks.filter(c => c.task === row.id);
    const verdict = label(row) ?? unknown;
    const fields = [
      "status=" + row.status,
      "technical=" + (judge || op ? technical(row) : unknown),
      "procedure=" + (judge?.criteria?.procedure ?? unknown),
      "judge=" + (judge?.decision ?? unknown),
      "integrity=" + (audit?.integrity ?? judge?.integrity ?? unknown),
      "files=" + (audit?.fileVerdict ?? unknown),
      "scope=" + (audit?.scope?.verdict ?? unknown),
      "disk=" + (audit?.verdict ?? unknown),
      "documentation=" + (judge?.criteria?.documentation ?? unknown),
      ...(op ? ["receipt=" + op.format, "operation=" + (op.technical ?? unknown)] : []),
      ...(own.length ? ["checks=" + own.filter(c => c.ok).length + "/" + own.length] : []),
    ];
    return { id:name(row.id,i), verdict, fields:fields.join(" "), attention:verdict!=="PASS" || row.status!=="ok" };
  });
  const issues = lines.filter(r => r.attention);
  const overall = "runId=" + (facts.runId ?? unknown) + " outcome=" + facts.outcome +
    " tasks=" + rows.length + " checks=" + (facts.contract?.checksSkipped ? "SKIPPED" : checked + "/" + checks.length) +
    " peakWorkers=" + facts.peak + " peakCloudWorkers=" + (facts.cloud ?? unknown) +
    " peakLocalWorkers=" + (facts.local ?? unknown) + " wallMs=" + facts.wallMs;
  const metrics = overall + " requestedWorkers=" + facts.requested + " maxWorkers=" + facts.limit +
    " queueSumMs=" + facts.queueMs + " slowestTaskMs=" + facts.slowestMs +
    " buildSwitches=" + facts.buildChanges + " sideSwitches=" + facts.reviewChanges;
  // Group only rows identical across every displayed field. Keep differences
  // (especially a late failure) ahead of successful tasks under a small cap.
  const groups = new Map<string,string[]>();
  for (const row of [...issues, ...lines.filter(r => !r.attention)]) {
    const key = row.verdict + " [" + row.fields + "]";
    const ids = groups.get(key) ?? [];
    ids.push(row.id);
    groups.set(key,ids);
  }
  const compact = [...groups].map(([key,ids]) => ids.join(",") + " " + key);
  let text = metrics;
  for (let i=0; i<compact.length; i++) {
    if (text.length + compact[i]!.length + 64 > budget) {
      text += "\nINCOMPLETE task rows; see trace taskVerdicts.";
      break;
    }
    text += "\nAdvisor V2.29 " + compact[i]!;
  }
  const names = issues.map(r=>r.id).join(",");
  const event = overall + (issues.length ? " review=" + (names.length<=135 ? names : issues.length + " tasks") : "");
  return { text, event };
}
