/** Forgeworks repetition guard (guard.cjs): watches tool events of a local turn. */
interface LoopWatch { factorio?: boolean; calls?: number; failures?: number; [key: string]: unknown }
interface GuardRecord { loopWatch?: LoopWatch; [key: string]: unknown }
interface GuardVerdict { redirect?: boolean; stop?: boolean; text: string }
declare function observe(rec: GuardRecord, kind: unknown, payload: Record<string, unknown> | null): GuardVerdict | undefined;
declare namespace observe {
  /** Recovery note for a session that stopped on repetition in the last 24 hours, or "" (writes one when `save` is given). */
  function memo(root: string, project: string, sid: string, save?: LoopWatch): string;
  /** Steering text sent when a repetition is detected. */
  function guidance(factorio?: boolean): string;
  /** Recent tool categories for a project, or records one tool event when `event` is given. */
  function history(root: string, project: string, event?: Record<string, unknown>): string;
  /** The guard's release label, shown in its progress notes. */
  const label: string;
}
export = observe;
