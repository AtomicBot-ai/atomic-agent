import { useEffect } from "react";

import type { ApprovalCategory } from "../../approval/approval-level.js";
import { armApprovalNotification, type ApprovalNotifyDeps } from "../approval-notify.js";

/**
 * The TUI's hook for ATO-4568: while an approval prompt waits, keep one
 * note scheduled (`approval-notify.ts`); when the prompt is answered or
 * replaced, the effect's cleanup cancels it. Keyed by the approval id, so
 * a re-render of the same prompt never re-arms the timer.
 */
export function useApprovalNotification(params: {
  approval: { approvalId: string; tool: string; category?: ApprovalCategory | undefined } | null;
  notify: { enabled: boolean; minDurationMs: number };
  workingDir: string;
  isTTY?: boolean;
  deps?: ApprovalNotifyDeps;
}): void {
  const approvalId = params.approval?.approvalId ?? null;
  const tool = params.approval?.tool ?? null;
  const category = params.approval?.category;
  const isTTY = params.isTTY ?? Boolean(process.stderr.isTTY);
  const { notify, workingDir, deps } = params;
  useEffect(() => {
    if (approvalId === null || tool === null) return;
    return armApprovalNotification(
      { approval: { tool, category }, notify, isTTY, workingDir },
      deps,
    );
  }, [approvalId, tool, category, notify, isTTY, workingDir, deps]);
}
