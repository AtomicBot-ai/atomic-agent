import { describe, expect, it } from "vitest";

import type { PluginMonitorList, StartablePluginMonitor } from "../../plugins/index.js";
import type { DeclaredMonitorSpec, ShellJobRecord } from "../../tools/os/index.js";
import { ShellJobRegistry } from "../../tools/os/index.js";
import { ToolRegistry, type ToolContext } from "../../tools/tool-registry.js";
import { StructuredLogger } from "../../tracing/structured-logger.js";
import { channelGuestMetadata } from "../../session/channel-guest-session.js";
import { createPluginMonitorStarter } from "./runtime-plugin-monitors.js";
import { watchSkillInvocations } from "./plugin-monitor-skill-trigger.js";

/**
 * ATO-3921: a plugin monitor declared `"when": "on-skill-invoke:<skill>"`
 * does not start with the chat's first message; it starts the first time
 * that skill is invoked in the session (`skill.view` / `skill.run_script`),
 * once, and never for another skill, a worker or a guest session.
 */

const ALWAYS: StartablePluginMonitor = { plugin: "demo", name: "tail", key: "demo/tail", description: "Log", command: "tail.sh" };
const ON_DEPLOY: StartablePluginMonitor = { plugin: "demo", name: "deploy", key: "demo/deploy", description: "Deploy", command: "poll.sh", skill: "deploy" };
const SESSION = { id: "s-1", workingDir: "/work" };

function harness(monitors: StartablePluginMonitor[] = [ON_DEPLOY]) {
  const tools = new ToolRegistry();
  const calls: string[] = [];
  const ok = (tool: string, details: Record<string, unknown>) => ({ tool, status: "ok" as const, summary: "", details, truncated: false });
  tools.register({
    name: "skill.view",
    description: "",
    readonly: true,
    async run(args) {
      calls.push(`view:${String(args.name)}`);
      if (args.name === "missing") return { ...ok("skill.view", {}), status: "error" as const };
      return ok("skill.view", { skillLoaded: { name: args.name, version: "1", body: "" } });
    },
  });
  tools.register({
    name: "skill.run_script",
    description: "",
    readonly: false,
    async run(args) {
      calls.push(`script:${String(args.skill)}`);
      return ok("skill.run_script", {});
    },
  });
  const listed: PluginMonitorList = { monitors, skipped: [] };
  const specs: DeclaredMonitorSpec[] = [];
  let nextId = 1;
  const jobs = new ShellJobRegistry();
  const starter = createPluginMonitorStarter({
    shellJobs: jobs,
    stateDir: "/state",
    logger: new StructuredLogger({ level: "error", sinks: [] }),
    tools,
    list: () => listed,
    start: (_jobs, spec) => {
      specs.push(spec);
      const record = { id: nextId++, sessionId: spec.sessionId, state: "running", stopReason: null } as unknown as ShellJobRecord;
      return { ok: true, record };
    },
  });
  const ctx = (sessionId: string) => ({ sessionId, workingDir: "/work" }) as unknown as ToolContext;
  const view = (name: string, sessionId = SESSION.id) => tools.get("skill.view").run({ name }, ctx(sessionId));
  const script = (skill: string, sessionId = SESSION.id) => tools.get("skill.run_script").run({ skill, script: "run.sh" }, ctx(sessionId));
  return { starter, specs, calls, view, script };
}

describe("on-skill-invoke plugin monitors (ATO-3921)", () => {
  it("does not start at the chat's first message", () => {
    const h = harness([ALWAYS, ON_DEPLOY]);
    h.starter.startFor(SESSION);
    expect(h.specs.map((s) => s.commandLine)).toEqual(["tail.sh"]);
  });

  it("starts on the first invoke of its own plugin skill, and only once", async () => {
    const h = harness();
    h.starter.startFor(SESSION);
    await h.view("demo:deploy");
    expect(h.specs).toEqual([expect.objectContaining({ sessionId: "s-1", cwd: "/work", commandLine: "poll.sh", label: "plugin demo: Deploy" })]);
    await h.view("deploy");
    await h.script("demo:deploy");
    h.starter.startFor(SESSION);
    expect(h.specs).toHaveLength(1);
    // The tool call itself is untouched.
    expect(h.calls).toEqual(["view:demo:deploy", "view:deploy", "script:demo:deploy"]);
  });

  it("starts from a skill script too", async () => {
    const h = harness();
    h.starter.startFor(SESSION);
    await h.script("demo:deploy");
    expect(h.specs.map((s) => s.commandLine)).toEqual(["poll.sh"]);
  });

  it("does not start for another skill, a user skill of the same bare name, or a failed load", async () => {
    const h = harness();
    h.starter.startFor(SESSION);
    await h.view("deploy");
    await h.script("deploy");
    await h.view("review");
    await h.view("other:deploy");
    await h.view("missing");
    expect(h.specs).toEqual([]);
  });

  it("starts per session", async () => {
    const h = harness();
    h.starter.startFor(SESSION);
    h.starter.startFor({ id: "s-2", workingDir: "/work" });
    await h.view("demo:deploy");
    expect(h.specs.map((s) => s.sessionId)).toEqual(["s-1"]);
    await h.view("demo:deploy", "s-2");
    expect(h.specs.map((s) => s.sessionId)).toEqual(["s-1", "s-2"]);
  });

  it("starts nothing for a session whose turn never ran startFor (workers) or a guest session", async () => {
    const h = harness();
    await h.view("demo:deploy", "s-w-worker");
    h.starter.startFor({ id: "s-g", workingDir: "/work", metadata: channelGuestMetadata() });
    await h.view("demo:deploy", "s-g");
    expect(h.specs).toEqual([]);
  });

  it("wraps each skill tool once", async () => {
    const h = harness();
    const registry = new ToolRegistry();
    let runs = 0;
    registry.register({ name: "skill.view", description: "", readonly: true, async run() { runs += 1; return { tool: "skill.view", status: "ok", summary: "", details: {}, truncated: false }; } });
    const seen: string[] = [];
    watchSkillInvocations(registry, (_s, name) => seen.push(name));
    watchSkillInvocations(registry, (_s, name) => seen.push(`again:${name}`));
    await registry.get("skill.view").run({ name: "x" }, { sessionId: "s", workingDir: "/" } as unknown as ToolContext);
    expect(runs).toBe(1);
    expect(seen).toEqual(["x"]);
    expect(h.specs).toEqual([]);
  });
});
