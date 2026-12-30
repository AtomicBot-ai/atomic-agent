import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type BetterSqlite3 from "better-sqlite3";

import {
  MEMORY_CONTENT_MAX_LENGTH,
  MemoryValidationError,
  ProfileStore,
  ProfileValidationError,
  type MemoryStore,
  type MemorySource,
  type ProfileFact,
  type ProfileSetOptions,
} from "../../memory/index.js";
import { Database as DatabaseCtor } from "../../native/load-better-sqlite3.js";
import { isIncognitoSession, normalizeSessionState, type SessionStore } from "../../session/index.js";
import type { SessionState, SessionStatus } from "../../session/session-state.js";
import { TaskStore } from "../../tasks/index.js";
import { splitMemoryNote } from "../split-note.js";
import { snapshotForImport } from "./sqlite-snapshot.js";
import {
  TURN_ARCHIVE_TABLE,
  prepareTurnArchiveStatements,
  restoreArchivedTurns,
} from "../../session/turn-archive.js";

/**
 * The databases of an Atomic Agent state dir this importer reads. The
 * desktop app kept them in its own state dir (`~/.atomic-agent-desktop`)
 * before it moved onto the terminal agent's (ATO-416); the desktop
 * itself moves the plain files (config, `.env`, skills, traces, models).
 */
export const ATOMIC_DESKTOP_DB_FILES = {
  sessions: "sessions.sqlite",
  tasks: "tasks.sqlite",
  memory: "memory.sqlite",
} as const;

/**
 * What is deliberately left behind. Their rows are tied to the source's
 * note ids (AUTOINCREMENT integers that differ in the target), so they
 * cannot be copied; the agent forms them again from the imported notes.
 * Note embeddings are rebuilt by the embedding backfill / `memory reindex`.
 */
export const ATOMIC_DESKTOP_NOT_IMPORTED = [
  "lessons",
  "procedures",
  "votes",
  "note links",
  "note embeddings",
] as const;

export interface AtomicDesktopImportCounts {
  imported: number;
  skipped: number;
}

export interface AtomicDesktopImportResult {
  /** `false` when any part failed or the source could not be used. */
  ok: boolean;
  sessions: AtomicDesktopImportCounts;
  tasks: AtomicDesktopImportCounts;
  /** Counted per source note; a note too long for the cap lands as several. */
  notes: AtomicDesktopImportCounts;
  profileFacts: AtomicDesktopImportCounts;
  /** Things the operator should know that did not stop the import. */
  warnings: string[];
  /** Why a part (or the whole import) failed; empty when `ok`. */
  errors: string[];
}

/** The target state dir's stores, open on its databases. */
export interface AtomicDesktopImportTargets {
  sessionStore: SessionStore;
  taskStore: TaskStore;
  memoryStore: MemoryStore;
  profileStore: ProfileStore;
}

export interface ImportAtomicDesktopOptions {
  /** The old desktop state dir. Only read, never written. */
  sourceDir: string;
  /** The state dir the target stores live in; refused when it is the source. */
  targetStateDir: string;
  targets: AtomicDesktopImportTargets;
  /** Where the private snapshots are made (default the OS temp dir). */
  scratchParent?: string;
  /** Rows per write transaction (default 200), so no lock is held for long. */
  batchSize?: number;
  /**
   * Which databases to merge (default all three). The "Atomic Agent"
   * import source (atomic-agent-importer.ts) leaves tasks out unless the
   * person asks for their scheduled jobs.
   */
  parts?: { sessions?: boolean; tasks?: boolean; memory?: boolean };
  /** Count what would be merged without writing to the targets. */
  dryRun?: boolean;
  /** Each session / task id met, and whether it is (or would be) new here. */
  onItem?: (part: "sessions" | "tasks", id: string, imported: boolean) => void;
}

const DEFAULT_BATCH_SIZE = 200;

/**
 * Why `sourceDir` cannot be merged into `targetStateDir`, or `null` when
 * it can: it must be an existing directory other than the target.
 */
export function checkAtomicDesktopSource(
  sourceDir: string,
  targetStateDir: string,
): string | null {
  const source = resolve(sourceDir);
  if (!existsSync(source)) return `source dir does not exist: ${source}`;
  if (!statSync(source).isDirectory()) {
    return `source is not a directory: ${source}`;
  }
  if (sameDir(source, resolve(targetStateDir))) {
    return `source dir is the target state dir (${source}); nothing to merge`;
  }
  return null;
}

/**
 * Merge an old desktop state dir's databases into the target stores,
 * once and safely re-runnable (ATO-416):
 *
 * - sessions and tasks keep their TEXT ids and are inserted only where
 *   the id is absent (the target wins); a turn or run that was live in
 *   the source arrives ended / back to `pending`, with no owner mark.
 * - memory notes go through `MemoryStore.store` with exact-content
 *   dedup, keeping tags, session, working dir, source and time.
 * - profile facts go through `ProfileStore.set`; a key the target has
 *   any row for (active, or history of a removed value) stays the target's.
 * - lessons, procedures, votes, links and embeddings are not copied
 *   (`ATOMIC_DESKTOP_NOT_IMPORTED`).
 *
 * Every source database is read from a private snapshot
 * (`snapshotSqlite`), so the source is never written and may still be
 * open elsewhere. The parts run independently: one that fails is
 * reported in `errors` and the others still import.
 */
export async function importAtomicDesktop(
  options: ImportAtomicDesktopOptions,
): Promise<AtomicDesktopImportResult> {
  const result: AtomicDesktopImportResult = {
    ok: false,
    sessions: { imported: 0, skipped: 0 },
    tasks: { imported: 0, skipped: 0 },
    notes: { imported: 0, skipped: 0 },
    profileFacts: { imported: 0, skipped: 0 },
    warnings: [],
    errors: [],
  };
  const problem = checkAtomicDesktopSource(
    options.sourceDir,
    options.targetStateDir,
  );
  if (problem !== null) {
    result.errors.push(problem);
    return result;
  }
  const sourceDir = resolve(options.sourceDir);
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
  const { targets } = options;
  const parts = {
    sessions: options.parts?.sessions !== false,
    tasks: options.parts?.tasks !== false,
    memory: options.parts?.memory !== false,
  };
  const dryRun = options.dryRun === true;
  const onItem = options.onItem ?? (() => {});
  const scratch = mkdtempSync(
    join(options.scratchParent ?? tmpdir(), "atomic-desktop-import-"),
  );

  const part = async (
    name: string,
    file: string,
    run: (snapshotFile: string) => void,
  ): Promise<void> => {
    const sourceFile = join(sourceDir, file);
    if (!existsSync(sourceFile)) {
      result.warnings.push(`no ${file} in the source; no ${name} to import`);
      return;
    }
    let stage = "snapshot";
    try {
      const snapshotFile = await snapshotForImport(sourceFile, join(scratch, file));
      stage = dryRun ? "preview" : "import";
      run(snapshotFile);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const label = typeof code === "string" && /^(?:E[A-Z]+|SQLITE_[A-Z_]+)$/.test(code) ? ` ${code}` : "";
      result.errors.push(`${name}: [${stage}${label}] ${errorMessage(err)}`);
    }
  };

  try {
    // Sessions before tasks: a copied task names its session by id.
    if (parts.sessions) {
      await part("sessions", ATOMIC_DESKTOP_DB_FILES.sessions, (file) =>
        importSessions(file, targets.sessionStore, result, batchSize, dryRun, onItem),
      );
    }
    if (parts.tasks) {
      await part("tasks", ATOMIC_DESKTOP_DB_FILES.tasks, (file) =>
        importTasks(file, targets.taskStore, result, batchSize, dryRun, onItem),
      );
    }
    if (parts.memory) {
      await part("memory", ATOMIC_DESKTOP_DB_FILES.memory, (file) =>
        importMemory(file, targets, result, dryRun),
      );
    }
  } finally {
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch (err) {
      result.warnings.push(
        `could not remove the snapshot dir ${scratch}: ${errorMessage(err)}`,
      );
    }
  }
  result.ok = result.errors.length === 0;
  return result;
}

interface SessionRow {
  id: string;
  working_dir: string;
  status: unknown;
  payload: string;
  created_at: number;
  updated_at: number;
}

function importSessions(
  snapshotFile: string,
  store: SessionStore,
  result: AtomicDesktopImportResult,
  batchSize: number,
  dryRun = false,
  onItem: (part: "sessions", id: string, imported: boolean) => void = () => {},
): void {
  const counts = result.sessions;
  const db = new DatabaseCtor(snapshotFile, { fileMustExist: true });
  try {
    if (!hasTable(db, "sessions")) {
      result.warnings.push("the source sessions.sqlite has no sessions table");
      return;
    }
    let batch: SessionState[] = [];
    const flush = (): void => {
      if (batch.length === 0) return;
      const inserted = new Set(
        dryRun
          ? batch.filter((s) => store.load(s.id) === null).map((s) => s.id)
          : store.insertMissing(batch),
      );
      for (const s of batch) onItem("sessions", s.id, inserted.has(s.id));
      counts.imported += inserted.size;
      counts.skipped += batch.length - inserted.size;
      batch = [];
    };
    let unreadable = 0;
    // A source written by a binary that archives compacted turns
    // (ATO-1271) keeps them beside the payload: read them back in.
    const archive = hasTable(db, TURN_ARCHIVE_TABLE)
      ? prepareTurnArchiveStatements(db)
      : null;
    const rows = db
      .prepare(
        `SELECT id, working_dir, status, payload, created_at, updated_at
           FROM sessions ORDER BY created_at ASC, id ASC`,
      )
      .iterate() as IterableIterator<SessionRow>;
    for (const row of rows) {
      let state: SessionState;
      try {
        const raw: unknown = JSON.parse(row.payload);
        if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
          restoreArchivedTurns(archive, row.id, raw as Record<string, unknown>);
        }
        state = normalizeSessionState(raw);
      } catch {
        unreadable += 1;
        counts.skipped += 1;
        continue;
      }
      // An incognito chat (ATO-586) is never copied: it was to be deleted
      // when closed, and a copy would outlive it.
      if (isIncognitoSession(state)) {
        counts.skipped += 1;
        continue;
      }
      // The columns are what the row is keyed, listed and ordered by,
      // and the status lives there (see `SessionStore.readPayload`); a
      // payload that lacks one of them must not fail the whole batch.
      state = {
        ...state,
        id: row.id,
        workingDir: row.working_dir,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        ...(typeof row.status === "string"
          ? { status: row.status as SessionStatus }
          : {}),
      };
      batch.push(state);
      if (batch.length >= batchSize) flush();
    }
    flush();
    if (unreadable > 0) {
      result.warnings.push(
        `${unreadable} source session(s) could not be read and were skipped`,
      );
    }
  } finally {
    db.close();
  }
}

function importTasks(
  snapshotFile: string,
  store: TaskStore,
  result: AtomicDesktopImportResult,
  batchSize: number,
  dryRun = false,
  onItem: (part: "tasks", id: string, imported: boolean) => void = () => {},
): void {
  const counts = result.tasks;
  // Opening the store migrates the private copy to this binary's schema.
  const source = new TaskStore({ dbFile: snapshotFile });
  try {
    const records = source.list({ limit: Number.MAX_SAFE_INTEGER }).reverse();
    for (let i = 0; i < records.length; i += batchSize) {
      const batch = records.slice(i, i + batchSize);
      const inserted = new Set(
        dryRun
          ? batch.filter((t) => store.get(t.id) === null).map((t) => t.id)
          : store.insertMissing(batch),
      );
      for (const t of batch) onItem("tasks", t.id, inserted.has(t.id));
      counts.imported += inserted.size;
      counts.skipped += batch.length - inserted.size;
    }
  } finally {
    source.close();
  }
}

interface NoteRow {
  content: string;
  updated_at: number;
  source: string;
  session_id: string | null;
  working_dir: string | null;
  tags: string | null;
}

function importMemory(
  snapshotFile: string,
  targets: AtomicDesktopImportTargets,
  result: AtomicDesktopImportResult,
  dryRun = false,
): void {
  // Opening the store migrates the private copy to this binary's schema,
  // so the note query below can name current columns.
  const sourceProfile = new ProfileStore({ dbFile: snapshotFile });
  let facts: ProfileFact[];
  let notes: NoteRow[];
  try {
    facts = sourceProfile.list();
  } finally {
    sourceProfile.close();
  }
  const db = new DatabaseCtor(snapshotFile, { fileMustExist: true });
  try {
    // Archived notes too: the lessons they were distilled into stay
    // behind, so the notes are what carries that knowledge over.
    notes = db
      .prepare(
        `SELECT content, updated_at, source, session_id, working_dir, tags
           FROM memories ORDER BY updated_at ASC, id ASC`,
      )
      .all() as NoteRow[];
  } finally {
    db.close();
  }
  // Independent halves: a failure in one still lets the other import.
  try {
    importNotes(notes, targets.memoryStore, result, dryRun);
  } catch (err) {
    result.errors.push(`notes: ${errorMessage(err)}`);
  }
  try {
    importProfileFacts(facts, targets.profileStore, result, dryRun);
  } catch (err) {
    result.errors.push(`profile facts: ${errorMessage(err)}`);
  }
}

function importNotes(
  notes: readonly NoteRow[],
  store: MemoryStore,
  result: AtomicDesktopImportResult,
  dryRun = false,
): void {
  const counts = result.notes;
  const before = store.count();
  let stored = 0;
  let invalid = 0;
  let tagsDropped = 0;
  for (const note of notes) {
    const chunks = splitMemoryNote(note.content, MEMORY_CONTENT_MAX_LENGTH);
    const missing = chunks.filter((chunk) => !store.hasContent(chunk));
    if (missing.length === 0) {
      counts.skipped += 1;
      continue;
    }
    if (dryRun) {
      counts.imported += 1;
      continue;
    }
    const base = {
      sessionId: note.session_id,
      workingDir: note.working_dir,
      source: (note.source === "user" ? "user" : "agent") as MemorySource,
    };
    let tags = parseTags(note.tags);
    try {
      for (const content of missing) {
        try {
          // The source's time, so the merged list keeps its order.
          store.store({ ...base, content, tags }, note.updated_at);
        } catch (err) {
          if (!(err instanceof MemoryValidationError) || tags.length === 0) {
            throw err;
          }
          // Retried bare: if the content was the problem, this throws too.
          store.store({ ...base, content, tags: [] }, note.updated_at);
          tags = [];
          tagsDropped += 1;
        }
        stored += 1;
      }
      counts.imported += 1;
    } catch (err) {
      if (!(err instanceof MemoryValidationError)) throw err;
      invalid += 1;
      counts.skipped += 1;
    }
  }
  if (invalid > 0) {
    result.warnings.push(
      `${invalid} source note(s) were rejected by the memory store and skipped`,
    );
  }
  if (tagsDropped > 0) {
    result.warnings.push(
      `${tagsDropped} source note(s) had tags the memory store rejects; imported without tags`,
    );
  }
  const evicted = before + stored - store.count();
  if (evicted > 0) {
    result.warnings.push(
      `${evicted} note(s) were evicted to keep memory under memory.notes.maxEntries`,
    );
  }
}

function importProfileFacts(
  facts: readonly ProfileFact[],
  store: ProfileStore,
  result: AtomicDesktopImportResult,
  dryRun = false,
): void {
  const counts = result.profileFacts;
  let invalid = 0;
  const ordered = [...facts].sort((a, b) => a.validFrom - b.validFrom);
  for (const fact of ordered) {
    try {
      // Any row for the key: an active value, or the history of one
      // changed and then removed here. Either way the target's word on
      // the key stands. (A single-version fact removed here leaves no
      // row, so the desktop's value is imported.)
      if (store.history(fact.key).length > 0) {
        counts.skipped += 1;
        continue;
      }
      if (dryRun) {
        counts.imported += 1;
        continue;
      }
      const options: ProfileSetOptions = {
        pinned: fact.pinned,
        keywords: fact.keywords,
      };
      // A positive verdict carries over; an `ungrounded` one (or none) is
      // left for the startup check, which now also reads the imported
      // sessions.
      if (
        fact.nameGrounding === "grounded" ||
        fact.nameGrounding === "unverifiable"
      ) {
        options.nameGrounding = fact.nameGrounding;
      }
      store.set(fact.key, fact.value, options, fact.validFrom);
      counts.imported += 1;
    } catch (err) {
      if (!(err instanceof ProfileValidationError)) throw err;
      invalid += 1;
      counts.skipped += 1;
    }
  }
  if (invalid > 0) {
    result.warnings.push(
      `${invalid} source profile fact(s) were rejected by the profile store and skipped`,
    );
  }
}

function hasTable(db: BetterSqlite3.Database, name: string): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(name) !== undefined
  );
}

function parseTags(raw: string | null): string[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

function sameDir(a: string, b: string): boolean {
  if (a === b) return true;
  // The same inode also catches another letter case on a case-insensitive disk.
  try {
    // NTFS file IDs can exceed the exact integer range of Number. Two
    // sibling profiles may otherwise look like the very same directory.
    const x = statSync(a, { bigint: true });
    const y = statSync(b, { bigint: true });
    if (x.ino !== 0n && x.dev === y.dev && x.ino === y.ino) return true;
  } catch {
    // compare the resolved paths below
  }
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
