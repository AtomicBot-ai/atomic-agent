import { listPluginMonitors, monitorSkillMatches, type PluginMonitorList, type StartablePluginMonitor } from "../../plugins/index.js";
import {
  startDeclaredMonitor,
  type DeclaredMonitorSpec,
  type DeclaredMonitorStart,
  type ShellJobRecord,
  type ShellJobRegistry,
} from "../../tools/os/index.js";
import type { StructuredLogger } from "../../tracing/structured-logger.js";
import { isChannelGuestSession } from "../../session/channel-guest-session.js";
import type { ToolRegistry } from "../../tools/tool-registry.js";
import { watchSkillInvocations } from "./plugin-monitor-skill-trigger.js";

/**
 * Plugin monitors (ATO-2438, after Claude Code's plugin `monitors`): the
 * background commands enabled plugins declare start with a session's
 * first turn in this process, each as a kept job of that session with a
 * monitor on it, so a line it prints reaches the agent the way a monitor
 * the agent set does (`installShellMonitorWake`). Only plugins the user
 * allowed to run code start any (`listPluginMonitors`).
 *
 * Each monitor starts once per session and process. One that exited,
 * that the agent or the person stopped, or that lost its slot does not
 * come back by itself; one the session's end stopped starts again when
 * the chat is used again; one that could not start because the chat
 * already ran `maxJobs` jobs is tried at the next turn. On every turn, a
 * running monitor whose plugin is off, removed, switched off for that
 * monitor or no longer allowed to run code is stopped.
 *
 * A monitor declared `"when": "on-skill-invoke:<skill>"` (ATO-3921, as in
 * Claude Code) waits instead for the first time that skill is invoked in
 * the session (`skill.view` or `skill.run_script`, see
 * `plugin-monitor-skill-trigger.ts`); from then on it follows the rules
 * above. Only a session whose turn already ran `startFor` counts, so
 * subagent and Fusion workers and guest sessions start none this way
 * either.
 *
 * A channel's guest session (ATO-2221) starts none: its notices would
 * wake turns over a history the guests wrote, and the guest limits
 * (read-only tools and memory) ride only on the guest's own turns.
 */

/** Sessions remembered before the ones the session's end already reset are dropped. */
const PRUNE_ABOVE_SESSIONS = 64;

/**
 * How many sessions are remembered as eligible (their turn ran
 * `startFor`), most recently used first. Pruning the monitor maps never
 * touches this set (review round 2 of ATO-3921): a session mid-turn that
 * has started nothing yet must still see its `on-skill-invoke` monitor
 * start, however many other chats began a turn meanwhile. Only ids are
 * kept, so the cap can sit well above any real number of live chats.
 */
export const KNOWN_SESSIONS_CAP = 1024;

export interface PluginMonitorStarter {
  /** Called as a turn of `session` starts (not for subagent or Fusion workers). */
  startFor(session: { id: string; workingDir: string; metadata?: Record<string, unknown> }): void;
  /** Called when `skillName` is invoked in `session`; starts the monitors waiting for that skill. */
  skillInvoked(session: { id: string; workingDir: string }, skillName: string): void;
  /** Sessions the starter still remembers, for tests and diagnostics. */
  trackedSessionCount(): number;
}

export function createPluginMonitorStarter(deps: {
  shellJobs: ShellJobRegistry;
  stateDir: string;
  logger: StructuredLogger;
  envPassthrough?: () => readonly string[];
  /** Where `skill.view` / `skill.run_script` live; their calls start `on-skill-invoke` monitors. */
  tools?: Pick<ToolRegistry, "has" | "get" | "register">;
  /** Test seams. */
  list?: (stateDir: string) => PluginMonitorList;
  start?: (jobs: ShellJobRegistry, spec: DeclaredMonitorSpec) => DeclaredMonitorStart;
}): PluginMonitorStarter {
  const list = deps.list ?? ((stateDir) => listPluginMonitors(stateDir));
  const start = deps.start ?? ((jobs, spec) => startDeclaredMonitor(jobs, spec, { envPassthrough: deps.envPassthrough?.() ?? [] }));
  /** Session → monitor key → its job, or `null` when it could not start. */
  const started = new Map<string, Map<string, ShellJobRecord | null>>();
  /** Sessions whose turn ran `startFor` (not a worker, not a guest), least recently used first. */
  const known = new Set<string>();
  const touch = (sessionId: string) => {
    known.delete(sessionId);
    known.add(sessionId);
    for (const oldest of known) {
      if (known.size <= KNOWN_SESSIONS_CAP) break;
      known.delete(oldest);
    }
  };
  /** Session → keys of skill monitors whose skill was invoked there. Kept, so they restart like the others. */
  const triggered = new Map<string, Set<string>>();
  const skippedLogged = new Set<string>();
  /**
   * Forget sessions that started nothing, or whose every monitor the
   * session's end stopped: they would start again anyway, so dropping
   * them changes nothing, except that a skill monitor of a dropped
   * session waits for its skill again. The monitor maps are pruned
   * (review round 1 of ATO-3921), so neither grows with every chat of a
   * long run; `known` is not (review round 2), it is bounded by
   * `KNOWN_SESSIONS_CAP` instead, so a live session stays eligible.
   */
  const prune = (keep: string) => {
    for (const sessionId of new Set([...started.keys(), ...triggered.keys()])) {
      if (sessionId === keep) continue;
      const monitors = started.get(sessionId);
      const allEnded =
        monitors === undefined ||
        [...monitors.values()].every(
          (record) => record !== null && record.state !== "running" && record.stopReason === "session_end",
        );
      if (allEnded) {
        started.delete(sessionId);
        triggered.delete(sessionId);
      }
    }
  };
  const read = (): PluginMonitorList | null => {
    try {
      return list(deps.stateDir);
    } catch (err) {
      deps.logger.warn("plugin monitors not read", { error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  };
  /** Starts each of `monitors` the session has not started yet (or whose stop allows a restart). */
  const startMissing = (session: { id: string; workingDir: string }, monitors: readonly StartablePluginMonitor[]) => {
    let mine = started.get(session.id);
    for (const monitor of monitors) {
      const before = mine?.get(monitor.key);
      // Started already, unless the session's end or its plugin going off is what stopped it.
      if (before !== undefined && (before === null || (before.stopReason !== "session_end" && before.stopReason !== "plugin_off"))) continue;
      let result: DeclaredMonitorStart;
      try {
        result = start(deps.shellJobs, {
          sessionId: session.id,
          cwd: session.workingDir,
          commandLine: monitor.command,
          ...(monitor.until !== undefined ? { until: monitor.until } : {}),
          label: `plugin ${monitor.plugin}: ${monitor.description}`,
          origin: `the monitor "${monitor.name}" of plugin ${monitor.plugin}, which the user allowed to run code`,
        });
      } catch (err) {
        // A monitor that cannot start must never stop the turn.
        result = { ok: false, reason: err instanceof Error ? err.message : String(err), retry: false };
      }
      if (!result.ok) {
        deps.logger.warn("plugin monitor not started", { sessionId: session.id, monitor: monitor.key, reason: result.reason });
        if (result.retry) continue;
      } else {
        deps.logger.info("plugin monitor started", { sessionId: session.id, monitor: monitor.key, jobId: result.record.id });
      }
      if (!mine) {
        mine = new Map();
        started.set(session.id, mine);
      }
      mine.set(monitor.key, result.ok ? result.record : null);
    }
  };

  const starter: PluginMonitorStarter = {
    startFor(session) {
      if (isChannelGuestSession({ metadata: session.metadata ?? {} })) return;
      touch(session.id);
      if (started.size > PRUNE_ABOVE_SESSIONS || triggered.size > PRUNE_ABOVE_SESSIONS) prune(session.id);
      const current = read();
      if (!current) return;
      const mine = started.get(session.id);
      const wanted = new Set(current.monitors.map((m) => m.key));
      for (const [key, record] of mine ?? []) {
        if (wanted.has(key) || record === null || record.state !== "running") continue;
        deps.shellJobs.stop(record, "plugin_off");
        deps.logger.info("plugin monitor stopped", { sessionId: session.id, monitor: key });
      }
      for (const s of current.skipped) {
        const key = `${s.plugin}/${s.name}`;
        if (skippedLogged.has(key)) continue;
        skippedLogged.add(key);
        deps.logger.warn("plugin monitor skipped", { plugin: s.plugin, monitor: s.name, reason: s.reason });
      }
      const fired = triggered.get(session.id);
      startMissing(session, current.monitors.filter((m) => m.skill === undefined || fired?.has(m.key) === true));
    },
    skillInvoked(session, skillName) {
      if (!known.has(session.id)) return;
      touch(session.id);
      const current = read();
      if (!current) return;
      const matching = current.monitors.filter((m) => monitorSkillMatches(m, skillName));
      if (matching.length === 0) return;
      let fired = triggered.get(session.id);
      if (!fired) {
        fired = new Set();
        triggered.set(session.id, fired);
      }
      for (const m of matching) fired.add(m.key);
      startMissing(session, matching);
    },
    trackedSessionCount() {
      return new Set([...known, ...started.keys(), ...triggered.keys()]).size;
    },
  };
  if (deps.tools) watchSkillInvocations(deps.tools, (session, skill) => starter.skillInvoked(session, skill));
  return starter;
}
