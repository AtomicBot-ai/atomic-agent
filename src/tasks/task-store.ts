import type Database from "better-sqlite3";
import { Database as DatabaseCtor } from "../native/load-better-sqlite3.js";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

import type { LlmFailureCategory } from "../llm/reliability/index.js";
import {
  currentTurnOwnerProbe,
  databaseIdentity,
  isTurnOwnerGone,
  parseTurnOwner,
  serializeTurnOwner,
  turnOwnerFor,
  type TurnOwnerProbe,
} from "../session/turn-owner.js";

import { applyMigrations } from "./task-schema.js";
import {
  ensureApprovalLevelColumn,
  ensureBudgetColumns,
  validateMaxCostUsd,
  validateMaxDurationMs,
  validateApprovalLevel,
} from "./task-budget.js";
import {
  parseScheduleRow,
  resolveScheduledFor,
  serializeScheduleValue,
} from "./task-schedule.js";
import { TaskRunLog, type TaskRunRecord } from "./task-run-log.js";
import { TaskBoard } from "./task-board.js";
import { TaskBoardDeps, checkDependencies } from "./task-board-deps.js";
import {
  TaskBoardComments,
  type BoardComment,
  type BoardCommentInput,
} from "./task-board-comments.js";
import {
  buildBoardCards,
  laneForCard,
  type BoardCard,
  type BoardEntry,
  type BoardPatch,
} from "./task-board-lanes.js";
import {
  TASK_LAST_ERROR_MAX_LENGTH,
  TASK_NOTIFY_TARGETS,
  TASK_USER_MESSAGE_MAX_LENGTH,
  TaskStateError,
  TaskValidationError,
  type TaskNotifyTarget,
  type TaskOrigin,
  type TaskRecord,
  type TaskSchedule,
  type TaskStatus,
  type TriggerSource,
} from "./task-types.js";

export interface TaskStoreOptions {
  dbFile: string;
  /**
   * The process and host a claim records as the run's owner, and that
   * `recoverInterrupted` judges an owner against. Defaults to this
   * process; tests pass their own.
   */
  ownerProbe?: TurnOwnerProbe;
}

/**
 * What `markInterrupted` writes into `last_error` (category `cancelled`):
 * the run was stopped before it could end — the agent quitting, or the
 * turn stopped under it — and the task was put back rather than ended.
 */
export const TASK_INTERRUPTED_ERROR =
  "interrupted: the run was stopped before it ended";

/** `last_error` of a row the boot sweep took back from a process that is gone. */
export const TASK_OWNER_GONE_ERROR = "interrupted: the agent running it stopped";

export interface TaskCreateInput {
  /**
   * Session the task will run in. `null` (or omitted) persists the row
   * with `session_id = NULL` and lets `TaskRunner.runOne` create a
   * fresh ephemeral session lazily at the first attempt.
   */
  sessionId?: string | null;
  userMessage: string;
  origin: TaskOrigin;
  maxAttempts: number;
  maxSteps?: number | null;
  /** Scheduling primitive; omit for an eager one-shot task (immediate drain). */
  schedule?: TaskSchedule | null;
  /**
   * Initial `scheduled_for` timestamp. The runner derives this from
   * `schedule` via `resolveScheduledFor`; tests may pass it directly
   * to skip the computation.
   */
  scheduledFor?: number | null;
  /** Informational trigger tag — surfaced on `session.metadata.wakeReason`. */
  triggerSource?: TriggerSource | null;
  /**
   * Terminal-outcome report channel (see `TASK_NOTIFY_TARGETS`).
   * Omit / `null` for the silent default. Anything outside the
   * allow-list is rejected with a `TaskValidationError`.
   */
  notify?: TaskNotifyTarget | null;
  /**
   * Per-task budgets (ATO-1108). Omit / `null` to leave each to
   * `agent.task.*` at run time.
   */
  maxCostUsd?: number | null;
  maxDurationMs?: number | null;
  /**
   * Run only at this approval level (ATO-1324). Omit / `null` to let
   * any process run it at its own.
   */
  approvalLevel?: number | null;
  /**
   * Create the row `paused` instead of `pending` (ATO-601): it waits for
   * the person to start it (resume or "Run now", ATO-590) and is never
   * picked by the scheduler or an eager drain until then.
   */
  startPaused?: boolean;
  /**
   * Optional explicit id. Used by tests to make assertions; production
   * callers always let the store generate one.
   */
  id?: string;
}

export interface TaskListOptions {
  sessionId?: string;
  status?: TaskStatus | TaskStatus[];
  limit?: number;
}

export interface TaskFailureInput {
  category: LlmFailureCategory;
  message: string;
}

interface TaskRow {
  id: string;
  session_id: string | null;
  user_message: string;
  max_steps: number | null;
  status: TaskStatus;
  origin: TaskOrigin;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  last_error_cat: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  completed_at: number | null;
  schedule_kind: string | null;
  schedule_value: string | null;
  scheduled_for: number | null;
  recurring: number;
  last_scheduled_at: number | null;
  trigger_source: string | null;
  notify: string | null;
  /** Budget columns (`task-budget.ts`); absent on a database without them. */
  max_cost_usd?: number | null;
  max_duration_ms?: number | null;
  spent_usd?: number | null;
  elapsed_ms?: number | null;
  stop_cause?: string | null;
  approval_level?: number | null;
}

interface RunningRow {
  id: string;
  started_at: number | null;
  run_owner: string | null;
}

const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set([
  "completed",
  "failed",
  "blocked",
  "cancelled",
]);

/**
 * Durable task queue backed by `better-sqlite3`. All methods are
 * synchronous because the volume is small (per-session double-digit
 * counts in normal use) and `better-sqlite3` is already synchronous.
 *
 * Cross-session safety relies on the same load-bearing assumption as
 * `ProfileStore` / `MemoryStore` / `SessionStore` (see
 * `ARCHITECTURE.md` §4.15): synchronous statements have no race window
 * between read and write.
 */
export class TaskStore {
  private readonly db: Database.Database;
  private readonly insertStmt: Database.Statement;
  private readonly insertIfAbsentStmt: Database.Statement;
  private readonly selectStmt: Database.Statement;
  private readonly listAllStmt: Database.Statement;
  private readonly listBySessionStmt: Database.Statement;
  private readonly listPendingStmt: Database.Statement;
  private readonly listPendingBySessionStmt: Database.Statement;
  private readonly listDueStmt: Database.Statement;
  private readonly markRunningStmt: Database.Statement;
  /** The same claim taken from a `paused` row, for "Run now" (ATO-590). */
  private readonly markRunningPausedStmt: Database.Statement;
  private readonly markCompletedStmt: Database.Statement;
  private readonly markFailedStmt: Database.Statement;
  private readonly markRetryStmt: Database.Statement;
  private readonly markBlockedStmt: Database.Statement;
  private readonly markCancelledStmt: Database.Statement;
  private readonly listRunningStmt: Database.Statement;
  private readonly recoverRunningStmt: Database.Statement;
  private readonly markInterruptedStmt: Database.Statement;
  private readonly requeueRecurringStmt: Database.Statement;
  private readonly assignSessionStmt: Database.Statement;
  private readonly recordSpendStmt: Database.Statement | null;
  private readonly recordElapsedStmt: Database.Statement | null;
  private readonly recordStopCauseStmt: Database.Statement | null;
  private readonly resetSpendStmt: Database.Statement | null;
  private readonly pauseStmt: Database.Statement;
  private readonly resumeStmt: Database.Statement;
  /** One row per run, for the schedule's history (ATO-590). */
  private readonly runLog: TaskRunLog;
  /** Lane, note and assignee of each card on the task board (ATO-2257). */
  private readonly board: TaskBoard;
  /** Each card's comment history (ATO-2497). */
  private readonly boardComments: TaskBoardComments;
  /** Which cards wait on which (ATO-2498). */
  private readonly boardDeps: TaskBoardDeps;
  /**
   * Why this database has no budget columns (see `ensureBudgetColumns`),
   * or `null`. Without them a task asking for a budget is refused.
   */
  readonly budgetsUnavailable: string | null;
  /** Why this database has no `approval_level` column, or `null` (ATO-1324). */
  readonly approvalLevelUnavailable: string | null;
  /**
   * Why this database has no `run_owner` column — the open that should
   * have added it could not (see `ensureRunOwnerColumn`) — or `null`.
   * Claims then record no owner, and the boot sweep falls back to age.
   */
  readonly runOwnersUnavailable: string | null;
  private readonly ownerProbe: TurnOwnerProbe;
  /** The database file's real path, as owners record it. */
  private readonly dbIdentity: string | undefined;

  constructor(options: TaskStoreOptions) {
    mkdirSync(dirname(options.dbFile), { recursive: true });
    this.db = new DatabaseCtor(options.dbFile);
    try {
      this.db.pragma("journal_mode = WAL");
      applyMigrations(this.db);
    } catch (error) {
      // A caller cannot close a failed constructor. On Windows this handle
      // would keep a rejected import snapshot locked until process exit.
      try { this.db.close(); } catch { /* preserve the migration failure */ }
      throw error;
    }
    this.runOwnersUnavailable = ensureRunOwnerColumn(this.db);
    const withOwners = this.runOwnersUnavailable === null;
    this.budgetsUnavailable = ensureBudgetColumns(this.db);
    const withBudgets = this.budgetsUnavailable === null;
    const budgetColumns = withBudgets
      ? ",\n         max_cost_usd, max_duration_ms, spent_usd, elapsed_ms, stop_cause"
      : "";
    const budgetValues = withBudgets
      ? ",\n         @max_cost_usd, @max_duration_ms, @spent_usd, @elapsed_ms, @stop_cause"
      : "";
    this.approvalLevelUnavailable = ensureApprovalLevelColumn(this.db);
    const withLevel = this.approvalLevelUnavailable === null;
    const levelColumn = withLevel ? ", approval_level" : "";
    const levelValue = withLevel ? ", @approval_level" : "";
    this.ownerProbe = options.ownerProbe ?? currentTurnOwnerProbe();
    this.dbIdentity = databaseIdentity(options.dbFile);
    this.runLog = new TaskRunLog(this.db);
    this.board = new TaskBoard(this.db);
    this.boardComments = new TaskBoardComments(this.db);
    this.boardDeps = new TaskBoardDeps(this.db);

    this.insertStmt = this.db.prepare(
      `INSERT INTO tasks (
         id, session_id, user_message, max_steps, status, origin,
         attempts, max_attempts, last_error, last_error_cat,
         created_at, updated_at, started_at, completed_at,
         schedule_kind, schedule_value, scheduled_for, recurring,
         last_scheduled_at, trigger_source, notify${budgetColumns}${levelColumn}
       ) VALUES (
         @id, @session_id, @user_message, @max_steps, @status, @origin,
         @attempts, @max_attempts, @last_error, @last_error_cat,
         @created_at, @updated_at, @started_at, @completed_at,
         @schedule_kind, @schedule_value, @scheduled_for, @recurring,
         @last_scheduled_at, @trigger_source, @notify${budgetValues}${levelValue}
       )`,
    );
    // Names no `run_owner`: a copied row never carries a claim.
    this.insertIfAbsentStmt = this.db.prepare(
      `INSERT OR IGNORE INTO tasks (
         id, session_id, user_message, max_steps, status, origin,
         attempts, max_attempts, last_error, last_error_cat,
         created_at, updated_at, started_at, completed_at,
         schedule_kind, schedule_value, scheduled_for, recurring,
         last_scheduled_at, trigger_source, notify${budgetColumns}${levelColumn}
       ) VALUES (
         @id, @session_id, @user_message, @max_steps, @status, @origin,
         @attempts, @max_attempts, @last_error, @last_error_cat,
         @created_at, @updated_at, @started_at, @completed_at,
         @schedule_kind, @schedule_value, @scheduled_for, @recurring,
         @last_scheduled_at, @trigger_source, @notify${budgetValues}${levelValue}
       )`,
    );
    this.selectStmt = this.db.prepare(`SELECT * FROM tasks WHERE id = ?`);
    this.listAllStmt = this.db.prepare(
      `SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?`,
    );
    this.listBySessionStmt = this.db.prepare(
      `SELECT * FROM tasks WHERE session_id = ? ORDER BY created_at DESC LIMIT ?`,
    );
    this.listPendingStmt = this.db.prepare(
      `SELECT * FROM tasks WHERE status = 'pending' ORDER BY created_at ASC LIMIT ? OFFSET ?`,
    );
    this.listPendingBySessionStmt = this.db.prepare(
      `SELECT * FROM tasks
         WHERE status = 'pending' AND session_id = ?
         ORDER BY created_at ASC LIMIT ? OFFSET ?`,
    );
    this.listDueStmt = this.db.prepare(
      `SELECT * FROM tasks
         WHERE status = 'pending'
           AND (scheduled_for IS NULL OR scheduled_for <= ?)
         ORDER BY scheduled_for ASC, created_at ASC
         LIMIT ? OFFSET ?`,
    );
    const claimOwner = withOwners ? ",\n              run_owner = @owner" : "";
    // The claim names its owner in the same write, with the claim's own
    // time as the owner's `at`: a row's owner speaks for the run only
    // while `at` equals `started_at`. An older binary sharing the file
    // claims without touching `run_owner`, so an owner left from an
    // earlier claim never matches that run's `started_at`.
    const claimSql = (from: "pending" | "paused"): string =>
      `UPDATE tasks
          SET status = 'running',
              attempts = attempts + 1,
              started_at = @now,
              updated_at = @now,
              last_error = NULL,
              last_error_cat = NULL${claimOwner}
        WHERE id = @id AND status = '${from}'`;
    this.markRunningStmt = this.db.prepare(claimSql("pending"));
    this.markRunningPausedStmt = this.db.prepare(claimSql("paused"));
    this.markCompletedStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'completed',
              completed_at = @now,
              updated_at = @now,
              last_error = NULL,
              last_error_cat = NULL
        WHERE id = @id AND status = 'running'`,
    );
    this.markFailedStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'failed',
              completed_at = @now,
              updated_at = @now,
              last_error = @last_error,
              last_error_cat = @last_error_cat
        WHERE id = @id AND status = 'running'`,
    );
    this.markRetryStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'pending',
              updated_at = @now,
              started_at = NULL,
              last_error = @last_error,
              last_error_cat = @last_error_cat
        WHERE id = @id AND status = 'running'`,
    );
    this.markBlockedStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'blocked',
              completed_at = @now,
              updated_at = @now,
              last_error = @last_error,
              last_error_cat = @last_error_cat
        WHERE id = @id AND status IN ('running', 'pending', 'paused')`,
    );
    this.markCancelledStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'cancelled',
              completed_at = @now,
              updated_at = @now
        WHERE id = @id AND status IN ('pending', 'running', 'paused')`,
    );
    this.listRunningStmt = this.db.prepare(
      `SELECT id, started_at, ${withOwners ? "run_owner" : "NULL AS run_owner"}
         FROM tasks WHERE status = 'running'`,
    );
    // Keyed on the claim the sweep judged (`started_at`), so a row
    // claimed again in between is never taken back on the old verdict.
    this.recoverRunningStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'pending',
              updated_at = @now,
              started_at = NULL,
              last_error = COALESCE(last_error, @last_error),
              last_error_cat = COALESCE(last_error_cat, 'transport')
        WHERE id = @id AND status = 'running' AND started_at IS @started_at`,
    );
    this.markInterruptedStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'pending',
              attempts = CASE WHEN @scheduled_for IS NULL THEN attempts ELSE 0 END,
              started_at = NULL,
              scheduled_for = COALESCE(@scheduled_for, scheduled_for),
              last_scheduled_at = CASE
                WHEN @scheduled_for IS NULL THEN last_scheduled_at
                ELSE @now
              END,
              updated_at = @now,
              last_error = @last_error,
              last_error_cat = 'cancelled'
        WHERE id = @id AND status = 'running'`,
    );
    this.requeueRecurringStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'pending',
              attempts = 0,
              last_error = NULL,
              last_error_cat = NULL,
              started_at = NULL,
              completed_at = NULL,
              scheduled_for = @scheduled_for,
              last_scheduled_at = @now,
              updated_at = @now
        WHERE id = @id AND recurring = 1`,
    );
    this.pauseStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'paused',
              updated_at = @now
        WHERE id = @id AND status = 'pending'`,
    );
    this.resumeStmt = this.db.prepare(
      `UPDATE tasks
          SET status = 'pending',
              scheduled_for = @scheduled_for,
              last_scheduled_at = @last_scheduled_at,
              updated_at = @now
        WHERE id = @id AND status = 'paused'`,
    );
    this.assignSessionStmt = this.db.prepare(
      `UPDATE tasks
          SET session_id = @session_id,
              updated_at = @now
        WHERE id = @id`,
    );
    this.recordSpendStmt = withBudgets
      ? this.db.prepare(
          `UPDATE tasks
              SET spent_usd = @spent_usd,
                  updated_at = @now
            WHERE id = @id`,
        )
      : null;
    this.recordElapsedStmt = withBudgets
      ? this.db.prepare(
          `UPDATE tasks
              SET elapsed_ms = @elapsed_ms,
                  updated_at = @now
            WHERE id = @id`,
        )
      : null;
    this.recordStopCauseStmt = withBudgets
      ? this.db.prepare(`UPDATE tasks SET stop_cause = @stop_cause WHERE id = @id`)
      : null;
    this.resetSpendStmt = withBudgets
      ? this.db.prepare(
          `UPDATE tasks SET spent_usd = NULL, elapsed_ms = NULL, stop_cause = NULL WHERE id = @id`,
        )
      : null;
  }

  create(input: TaskCreateInput, now: number = Date.now()): TaskRecord {
    const sessionId = validateSessionId(input.sessionId ?? null);
    const userMessage = validateUserMessage(input.userMessage);
    const maxAttempts = validateMaxAttempts(input.maxAttempts);
    const maxSteps = validateMaxSteps(input.maxSteps);
    const notify = validateNotify(input.notify);
    const maxCostUsd = validateMaxCostUsd(input.maxCostUsd);
    const maxDurationMs = validateMaxDurationMs(input.maxDurationMs);
    const approvalLevel = validateApprovalLevel(input.approvalLevel);
    if (
      (maxCostUsd !== null || maxDurationMs !== null) &&
      this.budgetsUnavailable !== null
    ) {
      // Never drop a budget the caller asked for: an overnight run
      // created without its cap would spend without one.
      throw new Error(
        `task budgets unavailable on this tasks.sqlite: ${this.budgetsUnavailable}`,
      );
    }
    const id = input.id ?? `t-${randomUUID()}`;
    const schedule = input.schedule ?? null;
    const recurring =
      schedule && (schedule.kind === "cron" || schedule.kind === "interval")
        ? 1
        : 0;
    const row: TaskRow = {
      id,
      session_id: sessionId,
      user_message: userMessage,
      max_steps: maxSteps,
      status: input.startPaused === true ? "paused" : "pending",
      origin: input.origin,
      attempts: 0,
      max_attempts: maxAttempts,
      last_error: null,
      last_error_cat: null,
      created_at: now,
      updated_at: now,
      started_at: null,
      completed_at: null,
      schedule_kind: schedule?.kind ?? null,
      schedule_value: schedule ? serializeScheduleValue(schedule) : null,
      scheduled_for: input.scheduledFor ?? null,
      recurring,
      last_scheduled_at:
        input.scheduledFor !== undefined && input.scheduledFor !== null
          ? now
          : null,
      trigger_source: input.triggerSource ?? null,
      notify,
      max_cost_usd: maxCostUsd,
      max_duration_ms: maxDurationMs,
      spent_usd: null,
      elapsed_ms: null,
      stop_cause: null,
      approval_level: approvalLevel,
    };
    this.insertStmt.run(this.bindRow(row));
    return rowToRecord(row);
  }

  /**
   * Copy tasks from another state dir's queue into this one, keeping
   * their ids: the desktop's own dir merged into the shared one
   * (ATO-416). A task whose id is already here is left exactly as it is
   * — what this queue holds wins — and the copy is dropped.
   *
   * A copied row never carries a claim: no `run_owner` is written, and
   * a task that was `running` there arrives `pending` with no
   * `started_at`, as the boot sweep puts back a run whose process is
   * gone, so the scheduler here runs it again. Every other status,
   * terminal history included, is copied as it is.
   *
   * One `BEGIN IMMEDIATE` transaction per call (see
   * `SessionStore.insertMissing`). Returns the ids inserted.
   */
  insertMissing(records: readonly TaskRecord[]): string[] {
    const insert = this.db.transaction(
      (batch: readonly TaskRecord[]): string[] => {
        const inserted: string[] = [];
        for (const record of batch) {
          const result = this.insertIfAbsentStmt.run(
            this.bindRow(recordToRow(unclaimed(record))),
          ) as { changes: number };
          if (result.changes > 0) inserted.push(record.id);
        }
        return inserted;
      },
    );
    return insert.immediate(records);
  }

  /**
   * How many tasks sit in each status right now, for the `/metrics`
   * queue gauges (ATO-646). A status with no rows is absent.
   */
  countByStatus(): Partial<Record<TaskStatus, number>> {
    const rows = this.db
      .prepare(`SELECT status, COUNT(*) AS n FROM tasks GROUP BY status`)
      .all() as Array<{ status: TaskStatus; n: number }>;
    const counts: Partial<Record<TaskStatus, number>> = {};
    for (const row of rows) counts[row.status] = row.n;
    return counts;
  }

  get(id: string): TaskRecord | null {
    const row = this.selectStmt.get(id) as TaskRow | undefined;
    if (!row) return null;
    return rowToRecord(row);
  }

  list(options: TaskListOptions = {}): TaskRecord[] {
    const limit = options.limit ?? 100;
    const rows = options.sessionId
      ? (this.listBySessionStmt.all(options.sessionId, limit) as TaskRow[])
      : (this.listAllStmt.all(limit) as TaskRow[]);
    if (!options.status) return rows.map(rowToRecord);
    const allowed = Array.isArray(options.status)
      ? new Set(options.status)
      : new Set([options.status]);
    return rows.filter((r) => allowed.has(r.status)).map(rowToRecord);
  }

  /**
   * Pull the next batch of `pending` tasks in FIFO (oldest-first) order.
   * `sessionId` narrows the slice to a single session — the runner uses
   * this when an HTTP `POST /tasks/:id/run` targets one task and we want
   * to drain only its session.
   */
  listPending(
    options: { sessionId?: string; limit?: number; offset?: number } = {},
  ): TaskRecord[] {
    const limit = options.limit ?? 100;
    const offset = options.offset ?? 0;
    const rows = options.sessionId
      ? (this.listPendingBySessionStmt.all(
          options.sessionId,
          limit,
          offset,
        ) as TaskRow[])
      : (this.listPendingStmt.all(limit, offset) as TaskRow[]);
    return rows.map(rowToRecord);
  }

  /**
   * Pull every `pending` task that is due at `now` — either unscheduled
   * (null `scheduled_for`) or explicitly scheduled for the past.
   * Ordered by `scheduled_for ASC, created_at ASC` so the scheduler
   * drains overdue tasks in wall-clock order and ties break
   * deterministically. Uses the dedicated `idx_tasks_due` partial index;
   * this is the only query path the scheduler takes to find work.
   */
  listDue(now: number, limit = 100, offset = 0): TaskRecord[] {
    const rows = this.listDueStmt.all(now, limit, offset) as TaskRow[];
    return rows.map(rowToRecord);
  }

  /**
   * Atomically claim a `pending` task by flipping it to `running` and
   * incrementing `attempts`. Returns `null` when the row is not in
   * `pending` (already running, completed, cancelled by an operator
   * mid-flight, or vanished). The runner uses the `null` return to skip
   * the row without raising — concurrent drains coordinate via this
   * race.
   *
   * `fromPaused` claims a `paused` row instead (and only a paused one):
   * the operator's "Run now" on a paused task (ATO-590). The run then
   * ends like any other; putting the row back to `paused` afterwards is
   * the runner's job (`TaskRunner.runOne` with `evenIfPaused`).
   */
  markRunning(
    id: string,
    now: number = Date.now(),
    options: { fromPaused?: boolean } = {},
  ): TaskRecord | null {
    const owner =
      this.runOwnersUnavailable === null
        ? serializeTurnOwner(
            turnOwnerFor(this.ownerProbe, now, this.dbIdentity),
          )
        : null;
    const stmt = options.fromPaused
      ? this.markRunningPausedStmt
      : this.markRunningStmt;
    const result = stmt.run(
      owner === null ? { id, now } : { id, now, owner },
    ) as { changes: number };
    if (result.changes === 0) return null;
    const claimed = this.get(id);
    if (claimed) this.runLog.open(id, claimed.attempts, claimed.sessionId, now);
    return claimed;
  }

  markCompleted(id: string, now: number = Date.now()): TaskRecord {
    const result = this.markCompletedStmt.run({ id, now }) as {
      changes: number;
    };
    if (result.changes === 0) {
      throw this.transitionError(id, "completed");
    }
    this.runLog.close(id, "completed", null, now);
    return this.requireRecord(id);
  }

  markFailed(
    id: string,
    failure: TaskFailureInput,
    now: number = Date.now(),
  ): TaskRecord {
    const result = this.markFailedStmt.run({
      id,
      now,
      last_error: truncateError(failure.message),
      last_error_cat: failure.category,
    }) as { changes: number };
    if (result.changes === 0) {
      throw this.transitionError(id, "failed");
    }
    this.runLog.close(id, "failed", runFailure(failure), now);
    return this.requireRecord(id);
  }

  /**
   * Move a `running` task back to `pending` so the next drain picks it
   * up. Used when the failure category is retryable and the attempt
   * budget is not yet exhausted. The `running` -> `pending` arrow is
   * the one legal "backward" transition in the lifecycle.
   */
  markRetry(
    id: string,
    failure: TaskFailureInput,
    now: number = Date.now(),
  ): TaskRecord {
    const result = this.markRetryStmt.run({
      id,
      now,
      last_error: truncateError(failure.message),
      last_error_cat: failure.category,
    }) as { changes: number };
    if (result.changes === 0) {
      throw this.transitionError(id, "pending");
    }
    this.runLog.close(id, "retry", runFailure(failure), now);
    return this.requireRecord(id);
  }

  markBlocked(
    id: string,
    failure: TaskFailureInput,
    now: number = Date.now(),
  ): TaskRecord {
    const result = this.markBlockedStmt.run({
      id,
      now,
      last_error: truncateError(failure.message),
      last_error_cat: failure.category,
    }) as { changes: number };
    if (result.changes === 0) {
      throw this.transitionError(id, "blocked");
    }
    this.runLog.close(id, "blocked", runFailure(failure), now);
    return this.requireRecord(id);
  }

  /**
   * Cancel a task. Idempotent on already-terminal rows: returns the
   * existing record unchanged (no `TaskStateError`) so the HTTP DELETE
   * surface can be retried by clients without surprises.
   */
  cancel(id: string, now: number = Date.now()): TaskRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    if (TERMINAL_STATUSES.has(existing.status)) return existing;
    this.markCancelledStmt.run({ id, now });
    this.runLog.close(id, "cancelled", null, now);
    return this.requireRecord(id);
  }

  /**
   * Pause a waiting task (ATO-590): `pending` -> `paused`. The scheduler
   * and every drain only pick `pending` rows, so a paused task does not
   * fire until `resume`. Its `scheduled_for` is kept as it was.
   * Idempotent on a paused row. A task in any other status — `running`
   * (its run ends first) or terminal — throws `TaskStateError`. Returns
   * `null` when the row is unknown.
   */
  pause(id: string, now: number = Date.now()): TaskRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    if (existing.status === "paused") return existing;
    if (existing.status !== "pending") {
      throw new TaskStateError(existing.status, "paused", id);
    }
    const result = this.pauseStmt.run({ id, now }) as { changes: number };
    // Claimed or cancelled between the read and the write.
    if (result.changes === 0) throw this.transitionError(id, "paused");
    return this.requireRecord(id);
  }

  /**
   * Resume a paused task: `paused` -> `pending`. A recurring task is
   * armed for its next firing after `now`, so firings missed while it
   * was paused are skipped rather than run in a burst. A one-shot task
   * keeps its time (already past: it runs on the next tick). Idempotent
   * on a `pending` row; any other status throws `TaskStateError`.
   * Returns `null` when the row is unknown.
   */
  resume(id: string, now: number = Date.now()): TaskRecord | null {
    const existing = this.get(id);
    if (!existing) return null;
    if (existing.status === "pending") return existing;
    if (existing.status !== "paused") {
      throw new TaskStateError(existing.status, "pending", id);
    }
    const rearm = existing.recurring && existing.schedule !== null;
    const scheduledFor = rearm
      ? resolveScheduledFor(existing.schedule as TaskSchedule, now)
      : existing.scheduledFor;
    const result = this.resumeStmt.run({
      id,
      now,
      scheduled_for: scheduledFor,
      last_scheduled_at: rearm ? now : existing.lastScheduledAt,
    }) as { changes: number };
    if (result.changes === 0) throw this.transitionError(id, "pending");
    return this.requireRecord(id);
  }

  /**
   * The task's past runs, newest first (ATO-590): one per claim, with
   * when it started and ended and how. Empty when the run log is off for
   * this open (see `TaskRunLog`) or the task never ran.
   */
  listRuns(taskId: string, limit = 50): TaskRunRecord[] {
    return this.runLog.list(taskId, limit);
  }

  /** Why this open keeps no run history, or `null` (see `TaskRunLog`). */
  get runLogUnavailable(): string | null {
    return this.runLog.unavailable;
  }

  /**
   * The tasks `list` gives, as cards on the task board (ATO-2257): each
   * with its lane (set by someone or derived from the status), note and
   * assignee. The board is a view; it never changes a task's status.
   */
  boardCards(options: TaskListOptions = {}): BoardCard[] {
    return buildBoardCards(this.list(options), this.board.all());
  }

  /**
   * Move a card, or change its note or assignee, with a patch checked by
   * `validateBoardPatch`. Returns the card after the write, or `null`
   * for an unknown task. The task's status is left as it is.
   */
  updateBoardCard(id: string, patch: BoardPatch, now: number = Date.now()): BoardCard | null {
    const task = this.get(id);
    if (!task) return null;
    const entry = this.board.set(id, patch, now);
    const entries = new Map<string, BoardEntry>();
    if (entry) entries.set(id, entry);
    return buildBoardCards([task], entries)[0] ?? null;
  }

  /** Why this open keeps no task board, or `null` (see `TaskBoard`). */
  get boardUnavailable(): string | null {
    return this.board.unavailable;
  }

  /** What the board stores for one task, or `null` (no row, board off). */
  boardEntry(id: string): BoardEntry | null {
    return this.board.get(id);
  }

  /**
   * Add a comment to a card (ATO-2497), its text checked by
   * `validateBoardComment`. Returns the comment, or `null` for an
   * unknown task or when comments are off for this open.
   */
  addBoardComment(
    id: string,
    input: BoardCommentInput,
    now: number = Date.now(),
  ): BoardComment | null {
    if (!this.get(id)) return null;
    return this.boardComments.add(id, input, now);
  }

  /** A card's comments, newest first (empty when comments are off). */
  listBoardComments(id: string, limit = 50): BoardComment[] {
    return this.boardComments.list(id, limit);
  }

  /** How many comments each card has, keyed by task id. */
  boardCommentCounts(): Map<string, number> {
    return this.boardComments.counts();
  }

  /** Why this open keeps no card comments, or `null`. */
  get boardCommentsUnavailable(): string | null {
    return this.boardComments.unavailable;
  }

  /** The cards `id` waits on (ATO-2498), sorted; empty when none. */
  boardDependencies(id: string): string[] {
    return this.boardDeps.dependsOn(id);
  }

  /**
   * Replace what card `id` waits on (`checkDependencies`: existing
   * tasks, not itself, no cycle). `null` for an unknown task; an error
   * sentence for a bad list or when dependencies are off.
   */
  setBoardDependencies(id: string, raw: unknown): { dependsOn: string[] } | { error: string } | null {
    if (!this.get(id)) return null;
    if (this.boardDeps.unavailable !== null) return { error: "card dependencies are not available here" };
    const checked = checkDependencies(id, raw, (dep) => this.get(dep) !== null, this.boardDeps.all());
    if ("error" in checked) return checked;
    this.boardDeps.set(id, checked.dependsOn);
    return checked;
  }

  /**
   * The cards `id` still waits on: its dependencies whose card is not in
   * Done (ATO-2498). A task waiting on one is not picked by the
   * scheduler; a dependency whose task is gone no longer counts.
   */
  boardWaitingOn(id: string): string[] {
    const deps = this.boardDeps.dependsOn(id);
    if (deps.length === 0) return [];
    return deps.filter((dep) => {
      const task = this.get(dep);
      if (!task) return false;
      return laneForCard(task, this.board.get(dep) ?? undefined).lane !== "done";
    });
  }

  /** Every dependency edge, as task id to the ids it waits on. */
  boardDependencyMap(): Map<string, string[]> {
    return this.boardDeps.all();
  }

  /**
   * Drop every task bound to `sessionId` (ATO-586: an incognito chat
   * being closed). Rows are deleted, prompt and all, so nothing from the
   * chat stays in tasks.sqlite. A row still `running` is only cancelled:
   * its runner still holds it and would fail on a missing row. Returns
   * the number of rows deleted.
   */
  removeForSession(sessionId: string, now: number = Date.now()): number {
    const remove = this.db.transaction((): number => {
      const deleted = this.db
        .prepare(`DELETE FROM tasks WHERE session_id = ? AND status <> 'running'`)
        .run(sessionId).changes;
      this.db
        .prepare(
          `UPDATE tasks
              SET status = 'cancelled', completed_at = @now, updated_at = @now
            WHERE session_id = @sessionId AND status = 'running'`,
        )
        .run({ sessionId, now });
      // The board's notes on the deleted rows go with them (ATO-2257).
      this.board.pruneOrphans();
      this.boardComments.pruneOrphans();
      this.boardDeps.pruneOrphans();
      return deleted;
    });
    return remove();
  }

  /**
   * `removeForSession` for the boot sweep of a chat whose process is gone
   * (ATO-1547): a `running` row whose run is gone too is deleted as well,
   * prompt and all, since no runner holds it. A run whose recorded owner
   * is dead is gone. A run that names no owner is gone at any age
   * (ATO-1654): the chat promised no trace and its process is gone, so
   * the age rule of `recoverInterrupted` would only leave a fresh row
   * behind, `cancelled` with its prompt. Age is still the rule when this
   * file's owners cannot be read at all, since a live owner would then
   * look ownerless too. A running row a live process still holds is only
   * cancelled, as `removeForSession` does. Boot only, before this process
   * claims a task. Returns the number of rows deleted.
   */
  removeForSessionAtBoot(
    sessionId: string,
    options: { staleAfterMs: number; now?: number; isOwnerGone?: (owner: string) => boolean },
  ): number {
    const now = options.now ?? Date.now();
    const probe = this.ownerProbe;
    const dbIdentity = this.dbIdentity;
    const isOwnerGone =
      options.isOwnerGone ??
      ((owner: string) => isTurnOwnerGone(owner, probe, dbIdentity));
    const ownersReadable = this.runOwnersUnavailable === null;
    const ownerColumn = ownersReadable ? "run_owner" : "NULL AS run_owner";
    const remove = this.db.transaction((): number => {
      const running = this.db
        .prepare(
          `SELECT id, started_at, ${ownerColumn}
             FROM tasks WHERE session_id = ? AND status = 'running'`,
        )
        .all(sessionId) as RunningRow[];
      let deleted = 0;
      for (const row of running) {
        const owner = parseTurnOwner(row.run_owner);
        const ownsThisRun =
          owner !== null && row.started_at !== null && owner.at === row.started_at;
        const gone = ownsThisRun
          ? isOwnerGone(row.run_owner as string)
          : ownersReadable ||
            (row.started_at !== null && row.started_at < now - options.staleAfterMs);
        if (!gone) continue;
        deleted += this.db
          .prepare(`DELETE FROM tasks WHERE id = ? AND status = 'running' AND started_at IS ?`)
          .run(row.id, row.started_at).changes;
      }
      return deleted + this.removeForSession(sessionId, now);
    });
    return remove.immediate();
  }

  /**
   * Put a `running` task back to `pending` because its run was stopped
   * before it could end, rather than ending it: the agent quitting under
   * a scheduled turn, or that turn stopped from its chat. Nothing went
   * wrong with the task itself, so it is neither cancelled nor failed.
   *
   *  - `nextScheduledFor: null` — a one-shot task, left due as it was, so
   *    the next drain (the next start, when the agent is quitting) runs
   *    it. The attempt it was on still counts, as it would have after a
   *    crash.
   *  - a time — a recurring task, rearmed for its next firing with the
   *    per-firing bookkeeping reset, as `requeueRecurring` does after a
   *    firing that completed. Only that one firing is lost; the schedule
   *    goes on.
   *
   * Returns `null` when the row is no longer `running` — an operator
   * cancelled it meanwhile, and that stands.
   */
  markInterrupted(
    id: string,
    options: {
      nextScheduledFor: number | null;
      /**
       * `last_error` to write instead of `TASK_INTERRUPTED_ERROR`: a run
       * stopped before its crash resume started keeps the boot sweep's
       * `TASK_OWNER_GONE_ERROR`, so that crash still counts next time.
       */
      lastError?: string;
    },
    now: number = Date.now(),
  ): TaskRecord | null {
    const result = this.markInterruptedStmt.run({
      id,
      now,
      scheduled_for: options.nextScheduledFor,
      last_error: options.lastError ?? TASK_INTERRUPTED_ERROR,
    }) as { changes: number };
    if (result.changes === 0) return null;
    this.runLog.close(
      id,
      "interrupted",
      {
        message: options.lastError ?? TASK_INTERRUPTED_ERROR,
        category: "cancelled",
      },
      now,
    );
    if (options.nextScheduledFor !== null) this.resetSpendStmt?.run({ id });
    return this.get(id);
  }

  /**
   * The boot sweep: put back to `pending` every `running` task whose run
   * will never write its end, so the scheduler runs it again instead of
   * the row saying "running" for ever (a desktop drew one such task as
   * running, pulsing, for good).
   *
   * Judged by the run's owner, the way session turn marks are
   * (`isTurnOwnerGone`): a claim records which process made it, and
   * that process is gone when its pid is dead, belongs to a process that
   * started at another moment, or the host has rebooted since; an owner
   * written into another database file (a copy) is gone too, and one
   * from another pid namespace is never judged. A live owner keeps its
   * task, however long the run has taken — a second agent on the same
   * state dir (`serve` beside a TUI) is still running it.
   *
   * Age was the only rule before owners existed, and it missed the case
   * that mattered: an agent restarted seconds after it was stopped found
   * its own task "fresh" and left it `running` for good. It remains the
   * rule for a row whose owner says nothing about the run — claimed by a
   * binary that records no owner, or on a database without the column —
   * where `started_at` older than `staleAfterMs` is all there is to go on.
   *
   * Boot only, before this process has claimed a task: an owner carrying
   * this process's pid then names an earlier process with that number
   * (see `isTurnOwnerGone`). `isOwnerGone` is a test seam. One
   * `BEGIN IMMEDIATE` transaction, since it reads and then writes. Returns
   * the ids it put back.
   */
  recoverInterrupted(options: {
    staleAfterMs: number;
    now?: number;
    isOwnerGone?: (owner: string) => boolean;
  }): string[] {
    const now = options.now ?? Date.now();
    const probe = this.ownerProbe;
    const db = this.dbIdentity;
    const isOwnerGone =
      options.isOwnerGone ??
      ((owner: string) => isTurnOwnerGone(owner, probe, db));
    const sweep = this.db.transaction((): string[] => {
      const rows = this.listRunningStmt.all() as RunningRow[];
      const recovered: string[] = [];
      for (const row of rows) {
        const owner = parseTurnOwner(row.run_owner);
        const ownsThisRun =
          owner !== null &&
          row.started_at !== null &&
          owner.at === row.started_at;
        const gone = ownsThisRun
          ? isOwnerGone(row.run_owner as string)
          : row.started_at !== null &&
            row.started_at < now - options.staleAfterMs;
        if (!gone) continue;
        const lastError = ownsThisRun
          ? TASK_OWNER_GONE_ERROR
          : "recovered from stale running";
        const result = this.recoverRunningStmt.run({
          id: row.id,
          now,
          started_at: row.started_at,
          last_error: lastError,
        }) as { changes: number };
        if (result.changes > 0) {
          recovered.push(row.id);
          this.runLog.close(
            row.id,
            "interrupted",
            { message: lastError, category: "transport" },
            now,
          );
        }
      }
      return recovered;
    });
    return sweep.immediate();
  }

  /**
   * Requeue a recurring task that just completed, resetting the
   * per-attempt bookkeeping so the next firing starts clean. Only
   * operates on rows flagged `recurring = 1`; one-shot tasks are
   * rejected at the SQL level so a caller bug cannot silently revive
   * a completed `at` task.
   *
   * Atomic: `attempts`, `last_error`, `started_at`, and `completed_at`
   * reset together. `session_id` is deliberately never touched — a
   * recurring task owns one persistent session for its full lifetime.
   */
  requeueRecurring(
    id: string,
    nextScheduledFor: number,
    now: number = Date.now(),
  ): TaskRecord {
    const result = this.requeueRecurringStmt.run({
      id,
      scheduled_for: nextScheduledFor,
      now,
    }) as { changes: number };
    if (result.changes === 0) {
      throw new Error(
        `task ${id}: cannot requeueRecurring — row missing or not recurring`,
      );
    }
    // A budget is per firing: the next one starts with nothing spent.
    this.resetSpendStmt?.run({ id });
    return this.requireRecord(id);
  }

  /**
   * Write a freshly-minted session id onto a task that was persisted
   * with `session_id = NULL`. Used by `TaskRunner.runOne` in the
   * lazy one-shot path; also used to overwrite a missing session id
   * for recurring tasks that auto-recreate their session.
   */
  assignSession(
    id: string,
    sessionId: string,
    now: number = Date.now(),
  ): TaskRecord {
    const result = this.assignSessionStmt.run({
      id,
      session_id: sessionId,
      now,
    }) as { changes: number };
    if (result.changes === 0) {
      throw new Error(`task ${id}: cannot assignSession — row missing`);
    }
    return this.requireRecord(id);
  }

  /**
   * Write what the task's runs have spent so far (ATO-1108): the runner
   * adds each run's `RunTurnResult.spendUsd` to the row's previous
   * figure. A no-op on a database without budget columns. Returns the
   * re-read record, or `null` when the row is gone.
   */
  recordSpend(
    id: string,
    spentUsd: number,
    now: number = Date.now(),
  ): TaskRecord | null {
    if (this.recordSpendStmt === null) return this.get(id);
    if (!Number.isFinite(spentUsd) || spentUsd < 0) return this.get(id);
    this.recordSpendStmt.run({ id, spent_usd: spentUsd, now });
    return this.get(id);
  }

  /**
   * Store the run time the task has used so far, in ms: the whole
   * figure, earlier runs included. A no-op on a database without budget
   * columns. Returns the re-read record, or `null` when the row is gone.
   */
  recordElapsed(
    id: string,
    elapsedMs: number,
    now: number = Date.now(),
  ): TaskRecord | null {
    if (this.recordElapsedStmt === null) return this.get(id);
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return this.get(id);
    this.recordElapsedStmt.run({ id, elapsed_ms: Math.round(elapsedMs), now });
    return this.get(id);
  }

  /**
   * Note which ceiling ended the task's run, written just before it is
   * marked completed. A no-op on a database without budget columns.
   */
  recordStopCause(id: string, stopCause: string): void {
    this.recordStopCauseStmt?.run({ id, stop_cause: stopCause });
  }

  close(): void {
    this.db.close();
  }

  /** The row as bound to an INSERT: without budget keys when the columns are missing. */
  private bindRow(row: TaskRow): TaskRow {
    const bound: TaskRow = { ...row };
    if (this.budgetsUnavailable === null) {
      bound.max_cost_usd = row.max_cost_usd ?? null;
      bound.max_duration_ms = row.max_duration_ms ?? null;
      bound.spent_usd = row.spent_usd ?? null;
      bound.elapsed_ms = row.elapsed_ms ?? null;
      bound.stop_cause = row.stop_cause ?? null;
    } else {
      delete bound.max_cost_usd;
      delete bound.max_duration_ms;
      delete bound.spent_usd;
      delete bound.elapsed_ms;
      delete bound.stop_cause;
    }
    // Without the column (it could not be added) the level is dropped and
    // the task runs as one without, as before ATO-1324: refusing to start
    // the run would be worse than the old behaviour.
    if (this.approvalLevelUnavailable === null) {
      bound.approval_level = row.approval_level ?? null;
    } else {
      delete bound.approval_level;
    }
    return bound;
  }

  private requireRecord(id: string): TaskRecord {
    const record = this.get(id);
    if (!record) {
      throw new Error(`task ${id} disappeared between write and re-read`);
    }
    return record;
  }

  private transitionError(id: string, to: TaskStatus): TaskStateError {
    const current = this.get(id);
    return new TaskStateError(current?.status ?? "cancelled", to, id);
  }
}

/**
 * Give `tasks` its `run_owner` column: the process that claimed the row
 * for the run in progress (a `TurnOwner`, as JSON), which the boot sweep
 * judges. Outside the numbered migrations on purpose — a binary that
 * predates the column refuses a newer schema version, while an extra
 * nullable column it never names leaves it working as before. Two
 * processes can open the file at once; the one that loses the race to
 * add it finds it there.
 *
 * Adding it takes the write lock, which an open may not get in time, or
 * may not be allowed (a file this process may only read): the store then
 * runs without owners and the next open tries again. Returns why the
 * column is missing, or `null`.
 */
function ensureRunOwnerColumn(db: Database.Database): string | null {
  try {
    const columns = db.prepare(`PRAGMA table_info(tasks)`).all() as Array<{
      name: string;
    }>;
    if (columns.some((column) => column.name === "run_owner")) return null;
    db.exec(`ALTER TABLE tasks ADD COLUMN run_owner TEXT`);
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return /duplicate column/i.test(message) ? null : message;
  }
}

function rowToRecord(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    userMessage: row.user_message,
    maxSteps: row.max_steps,
    status: row.status,
    origin: row.origin,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    lastError: row.last_error,
    lastErrorCategory: row.last_error_cat as LlmFailureCategory | null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    schedule: parseScheduleRow(row.schedule_kind, row.schedule_value),
    scheduledFor: row.scheduled_for,
    recurring: row.recurring === 1,
    lastScheduledAt: row.last_scheduled_at,
    triggerSource: row.trigger_source as TriggerSource | null,
    notify: normalizeNotify(row.notify),
    maxCostUsd: row.max_cost_usd ?? null,
    maxDurationMs: row.max_duration_ms ?? null,
    spentUsd: row.spent_usd ?? null,
    elapsedMs: row.elapsed_ms ?? null,
    stopCause: row.stop_cause ?? null,
    approvalLevel: row.approval_level ?? null,
  };
}

function recordToRow(record: TaskRecord): TaskRow {
  return {
    id: record.id,
    session_id: record.sessionId,
    user_message: record.userMessage,
    max_steps: record.maxSteps,
    status: record.status,
    origin: record.origin,
    attempts: record.attempts,
    max_attempts: record.maxAttempts,
    last_error: record.lastError,
    last_error_cat: record.lastErrorCategory,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    started_at: record.startedAt,
    completed_at: record.completedAt,
    schedule_kind: record.schedule?.kind ?? null,
    schedule_value: record.schedule
      ? serializeScheduleValue(record.schedule)
      : null,
    scheduled_for: record.scheduledFor,
    recurring: record.recurring ? 1 : 0,
    last_scheduled_at: record.lastScheduledAt,
    trigger_source: record.triggerSource,
    notify: record.notify,
    max_cost_usd: record.maxCostUsd ?? null,
    max_duration_ms: record.maxDurationMs ?? null,
    spent_usd: record.spentUsd ?? null,
    elapsed_ms: record.elapsedMs ?? null,
    stop_cause: record.stopCause ?? null,
    approval_level: record.approvalLevel ?? null,
  };
}

/** A `running` record put back to `pending`, as `recoverInterrupted` does. */
function unclaimed(record: TaskRecord): TaskRecord {
  if (record.status !== "running") return record;
  return {
    ...record,
    status: "pending",
    startedAt: null,
    lastError: record.lastError ?? TASK_OWNER_GONE_ERROR,
    lastErrorCategory: record.lastErrorCategory ?? "transport",
  };
}

/**
 * Clamp a persisted `notify` value to the allow-list. A row written
 * by a newer schema (or hand-edited) with an unknown target reads
 * back as `null` — the task simply stays silent instead of feeding
 * an unroutable target into the runner.
 */
function normalizeNotify(raw: string | null): TaskNotifyTarget | null {
  if (raw === null) return null;
  return (TASK_NOTIFY_TARGETS as readonly string[]).includes(raw)
    ? (raw as TaskNotifyTarget)
    : null;
}

function validateSessionId(raw: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") {
    throw new TaskValidationError(
      "sessionId",
      "sessionId must be a string or null",
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new TaskValidationError(
      "sessionId",
      "sessionId must be non-empty when provided",
    );
  }
  return trimmed;
}

function validateUserMessage(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new TaskValidationError(
      "userMessage",
      "userMessage must be a string",
    );
  }
  if (raw.length === 0) {
    throw new TaskValidationError(
      "userMessage",
      "userMessage must be non-empty",
    );
  }
  if (raw.length > TASK_USER_MESSAGE_MAX_LENGTH) {
    throw new TaskValidationError(
      "userMessage",
      `userMessage must be at most ${TASK_USER_MESSAGE_MAX_LENGTH} chars`,
    );
  }
  return raw;
}

function validateMaxAttempts(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    throw new TaskValidationError(
      "maxAttempts",
      `maxAttempts must be a positive integer, got ${JSON.stringify(raw)}`,
    );
  }
  return raw;
}

function validateNotify(
  raw: TaskNotifyTarget | null | undefined,
): TaskNotifyTarget | null {
  if (raw === undefined || raw === null) return null;
  if (!(TASK_NOTIFY_TARGETS as readonly string[]).includes(raw)) {
    throw new TaskValidationError(
      "notify",
      `notify must be one of: ${TASK_NOTIFY_TARGETS.join(", ")}`,
    );
  }
  return raw;
}

function validateMaxSteps(raw: number | null | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  if (!Number.isInteger(raw) || raw <= 0) {
    throw new TaskValidationError(
      "maxSteps",
      `maxSteps must be a positive integer, got ${JSON.stringify(raw)}`,
    );
  }
  return raw;
}

/** A failure as the run log records it: the same truncated text as the row. */
function runFailure(failure: TaskFailureInput): {
  message: string;
  category: string;
} {
  return { message: truncateError(failure.message), category: failure.category };
}

function truncateError(message: string): string {
  if (message.length <= TASK_LAST_ERROR_MAX_LENGTH) return message;
  return `${message.slice(0, TASK_LAST_ERROR_MAX_LENGTH - 1)}…`;
}
