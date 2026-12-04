/**
 * ATO-2819 (part of ATO-2119): watch the free space on the disks the agent
 * writes to and tell the window when it runs low.
 *
 * Two folders are measured: the agent's data folder (chats, memory, traces)
 * and the models folder, which may sit on another disk after ATO-2106. The
 * worse of the two decides. Under 2 GB is `low`, under 200 MB `critical`
 * (OpenWork's low storage thresholds, the precedent ATO-2119 names).
 *
 * The window hears `disk:low` when the level changes, including back to
 * none, so a banner can go away by itself once space is freed. Within a
 * level it hears again when the amount the banner shows moves by a tenth
 * of a GB (`shownTenths`, the same flooring the renderer uses), so "1.4 GB
 * left" never stays on screen after the disk dropped to 0.5 GB. A disk that
 * cannot be read changes nothing: no reading is not a low reading.
 *
 * Pure but for the timer and what `measure` reads: no Electron import, so
 * the unit suite can load it from `out/main`.
 */

import type { DiskSpace } from "./disk-space.js";

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** Free bytes under which the window warns. */
export const LOW_DISK_BYTES = 2 * GIB;
/** Free bytes under which chats and memory may not be saved. */
export const CRITICAL_DISK_BYTES = 200 * MIB;
/** How often the disks are measured after the first check at start. */
export const LOW_DISK_INTERVAL_MS = 10 * 60 * 1000;

export type LowDiskLevel = "low" | "critical";

/** What `disk:low` carries. `level: null` means there is room again. */
export type LowDiskReport = { freeBytes: number; level: LowDiskLevel | null; path: string };

/** The level for `freeBytes` free, or null when there is room. */
export function lowDiskLevel(freeBytes: number): LowDiskLevel | null {
  if (!Number.isFinite(freeBytes) || freeBytes < 0) return null;
  if (freeBytes < CRITICAL_DISK_BYTES) return "critical";
  if (freeBytes < LOW_DISK_BYTES) return "low";
  return null;
}

/** Free space in floored tenths of a GB: what the banner's "N GB left" shows. */
export function shownTenths(freeBytes: number): number {
  return Math.floor(Math.max(0, freeBytes) / GIB * 10);
}

/** Whether `next` would change what the window shows after `last` was sent. */
export function reportChanged(last: LowDiskReport | null, next: LowDiskReport): boolean {
  if ((last?.level ?? null) !== next.level) return true;
  return next.level !== null && shownTenths(last?.freeBytes ?? 0) !== shownTenths(next.freeBytes);
}

/** The reading with the least free space; null when none could be read. */
export function worstReading(readings: readonly DiskSpace[]): Exclude<DiskSpace, null> | null {
  let worst: Exclude<DiskSpace, null> | null = null;
  for (const r of readings) {
    if (r && (worst === null || r.freeBytes < worst.freeBytes)) worst = r;
  }
  return worst;
}

export type LowDiskWatchDeps = {
  /** The folders to measure, read at every check (the models folder can move). */
  dirs: () => readonly string[];
  /** Free space at a folder (`diskSpaceAt`), or the `--fake-free-disk` reading. */
  measure: (dir: string) => Promise<DiskSpace>;
  /** Hands a changed level, or a changed amount within one, to the window. */
  send: (report: LowDiskReport) => void;
  intervalMs?: number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
};

export type LowDiskWatch = {
  /** First check now, then every `intervalMs`. Calling it again does nothing. */
  start: () => void;
  /** Stops the timer (app quit). */
  stop: () => void;
  /** One check; resolves once a change, if any, has been sent. */
  check: () => Promise<void>;
  /** The last report sent, for a window that loaded after it. */
  current: () => LowDiskReport | null;
};

export function createLowDiskWatch(deps: LowDiskWatchDeps): LowDiskWatch {
  const every = deps.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clear = deps.clearInterval ?? ((handle: unknown) => clearInterval(handle as NodeJS.Timeout));
  let timer: unknown = null;
  let last: LowDiskReport | null = null;

  const check = async (): Promise<void> => {
    const readings = await Promise.all(deps.dirs().map((dir) => deps.measure(dir).catch(() => null)));
    const worst = worstReading(readings);
    if (worst === null) return;
    const level = lowDiskLevel(worst.freeBytes);
    // Nothing was ever low and nothing is now: there is nothing to say.
    if (last === null && level === null) return;
    const next: LowDiskReport = { freeBytes: worst.freeBytes, level, path: worst.path };
    if (!reportChanged(last, next)) return;
    last = next;
    deps.send(last);
  };

  return {
    start: () => {
      if (timer !== null) return;
      timer = every(() => void check(), deps.intervalMs ?? LOW_DISK_INTERVAL_MS);
      (timer as { unref?: () => void } | null)?.unref?.();
      void check();
    },
    stop: () => {
      if (timer !== null) clear(timer);
      timer = null;
    },
    check,
    current: () => (last?.level ? last : null),
  };
}
