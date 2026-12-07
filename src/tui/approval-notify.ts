import type { ApprovalCategory } from "../approval/approval-level.js";
import { formatApprovalCategory } from "../approval/approval-level.js";
import {
  emitTerminalNotification,
  raiseDesktopNotification,
  sanitizeNotificationText,
  type TurnNotification,
} from "./terminal-notify.js";

/**
 * Tell the operator the agent is waiting for their OK (ATO-4568).
 *
 * Until this the terminal only spoke at the end of a turn
 * (`terminal-notify.ts`), so a turn that stopped on an approval prompt
 * sat there while the operator worked in another window, waiting for an
 * answer nobody knew was being asked. The desktop raises the same note
 * since ATO-2755 ("Atomic Agent needs your OK"), on the same switch,
 * `tui.notify.enabled`.
 *
 * It goes out through the turn-end channels: OSC 9 + BEL on stderr and
 * the OS notifier. The desktop skips it while its window shows the chat;
 * a terminal cannot tell whether anyone is looking, so it waits the same
 * grace a finished turn needs (`tui.notify.minDurationMs`) and is
 * cancelled when the prompt is answered first, as the phone ping for an
 * approval already is (ATO-1129, `phone-push.ts`). An operator at the
 * keyboard answers before it fires and hears nothing.
 */

export const APPROVAL_NOTIFICATION_TITLE = "atomic-agent: needs your OK";

/** One line: what kind of action waits, which tool, which folder. */
export function formatApprovalNotification(params: {
  tool: string;
  category: ApprovalCategory | undefined;
  workingDirName?: string | undefined;
}): TurnNotification {
  const kind = params.category ? `${formatApprovalCategory(params.category)} · ` : "";
  const where = params.workingDirName ? ` · ${params.workingDirName}` : "";
  return {
    title: APPROVAL_NOTIFICATION_TITLE,
    body: sanitizeNotificationText(`${kind}${params.tool}${where}`),
  };
}

export interface ApprovalNotifyDeps {
  write: (chunk: string) => void;
  raise: (note: TurnNotification) => void;
}

const defaultDeps: ApprovalNotifyDeps = {
  write: (chunk) => {
    process.stderr.write(chunk);
  },
  raise: (note) => raiseDesktopNotification(note),
};

/**
 * Raise `note` after `delayMs` unless the returned cancel runs first
 * (the prompt was answered, or another one replaced it). The timer is
 * unref'd: a pending note never keeps the process alive.
 */
export function scheduleApprovalNotification(
  note: TurnNotification,
  delayMs: number,
  deps: ApprovalNotifyDeps = defaultDeps,
): () => void {
  const timer = setTimeout(() => {
    emitTerminalNotification(deps.write, note);
    deps.raise(note);
  }, Math.max(0, delayMs));
  timer.unref?.();
  return () => clearTimeout(timer);
}

/**
 * The whole decision for one waiting prompt: nothing when notifications
 * are off or stderr is not a terminal (a piped run would get a bell in
 * its log, the same gate the turn-end note has), else the scheduled note.
 * Returns its cancel, or undefined when nothing was scheduled.
 */
export function armApprovalNotification(
  params: {
    approval: { tool: string; category?: ApprovalCategory | undefined } | null;
    notify: { enabled: boolean; minDurationMs: number };
    isTTY: boolean;
    workingDir: string;
  },
  deps: ApprovalNotifyDeps = defaultDeps,
): (() => void) | undefined {
  if (!params.approval || !params.notify.enabled || !params.isTTY) return undefined;
  const note = formatApprovalNotification({
    tool: params.approval.tool,
    category: params.approval.category,
    workingDirName: params.workingDir.split("/").filter(Boolean).pop(),
  });
  return scheduleApprovalNotification(note, params.notify.minDurationMs, deps);
}
