import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bundleRunsCode, readPluginBundle } from "./plugin-bundle.js";
import { installPluginFromDir, setPluginCodeAllowed, setPluginPartEnabled } from "./plugin-install.js";
import { parseMonitorEntries } from "./plugin-monitor-entries.js";
import { listPluginMonitors, monitorSkillMatches } from "./plugin-monitors.js";
import { buildPluginOverview, formatPluginCounts, pluginCodeParts } from "./plugin-overview.js";
import { codeConsentIdOf, describePermissionDiff, describePluginCode, diffPluginPermissions, pluginPermissionSnapshot } from "./plugin-permissions.js";
import { resetPluginCache } from "./plugin-runtime.js";
import { installedPluginDir, readPluginState, updatePluginRecord } from "./plugin-store.js";
import { writeClaudePlugin } from "./plugin-test-helpers.js";

/**
 * ATO-2438: a plugin declares background commands (`monitors`, Claude
 * Code's shape). They are read without running anything, count as code
 * that needs the user's consent, show in the permission diff and the
 * plugin views, and only an allowed plugin's monitors are offered to start.
 */

const DEPLOY = { name: "deploy-status", command: "\"${CLAUDE_PLUGIN_ROOT}\"/scripts/poll.sh", description: "Deployment status changes", until: "failed|ready" };

describe("plugin monitors", () => {
  let base: string;
  let stateDir: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "atomic-plugin-monitors-"));
    stateDir = join(base, "state");
    resetPluginCache();
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const put = (rel: string, content: string) => {
    mkdirSync(dirname(join(base, "src", rel)), { recursive: true });
    writeFileSync(join(base, "src", rel), content);
  };

  it("reads experimental.monitors inline, and no longer skips the key", () => {
    const root = writeClaudePlugin(join(base, "src"), { manifest: { experimental: { monitors: [DEPLOY] } } });
    const bundle = readPluginBundle(root);
    expect(bundle.monitors).toEqual([DEPLOY]);
    expect(bundle.notes.join("\n")).not.toContain('Skipped "monitors"');
    expect(bundleRunsCode(bundle)).toBe(true);
  });

  it("reads monitors/monitors.json by default and a top-level path key", () => {
    put("monitors/monitors.json", JSON.stringify([{ name: "tail", command: "tail -F log", description: "Log lines" }]));
    const byDefault = readPluginBundle(writeClaudePlugin(join(base, "src")));
    expect(byDefault.monitors).toEqual([{ name: "tail", command: "tail -F log", description: "Log lines" }]);
    expect(byDefault.monitorsFile).toBe(join(base, "src", "monitors", "monitors.json"));
    put("config/m.json", JSON.stringify({ monitors: [DEPLOY] }));
    const byPath = readPluginBundle(writeClaudePlugin(join(base, "src"), { manifest: { monitors: "./config/m.json" } }));
    expect(byPath.monitors.map(m => m.name)).toEqual(["deploy-status"]);
  });

  it("skips a bad entry with a note and keeps the others", () => {
    const notes: string[] = [];
    const ok = { name: "ok", command: "watch.sh", description: "Fine" };
    const out = parseMonitorEntries([
      ok,
      { ...ok, name: "extra", matcher: "x" },
      { ...ok, name: "noskill", when: "on-skill-invoke: " },
      { name: "nodesc", command: "x" },
      { ...ok, name: "badpattern", until: "(" },
      { ...ok, name: "secret", command: "run ${user_config.token}" },
      { ...ok },
      "not an object",
    ], notes);
    expect(out).toEqual([ok]);
    expect(notes).toEqual([
      'Skipped monitor "extra": unknown key "matcher".',
      'Skipped monitor "noskill": `on-skill-invoke:` must name a skill.',
      'Skipped monitor "nodesc": needs a `description`.',
      'Skipped monitor "badpattern": `until` is not a valid pattern.',
      'Skipped monitor "secret": a monitor command cannot use ${user_config.*}.',
      'Skipped monitor "ok": the name is used twice.',
      "Skipped monitor #8: not an object.",
    ]);
  });

  it("keeps an on-skill-invoke entry with its skill (ATO-3921)", () => {
    const notes: string[] = [];
    const out = parseMonitorEntries([
      { name: "deploy", command: "watch.sh", description: "Fine", when: "on-skill-invoke:deploy" },
      { name: "ns", command: "watch.sh", description: "Fine", when: "on-skill-invoke:demo:review" },
      { name: "plain", command: "watch.sh", description: "Fine", when: "always" },
    ], notes);
    expect(notes).toEqual([]);
    expect(out).toEqual([
      { name: "deploy", command: "watch.sh", description: "Fine", skill: "deploy" },
      { name: "ns", command: "watch.sh", description: "Fine", skill: "demo:review" },
      { name: "plain", command: "watch.sh", description: "Fine" },
    ]);
  });

  it("carries the skill to a startable monitor and matches only the plugin's own skill (ATO-3921)", () => {
    const watched = { ...DEPLOY, when: "on-skill-invoke:deploy" };
    installPluginFromDir(stateDir, writeClaudePlugin(join(base, "src"), { manifest: { experimental: { monitors: [watched] } } }), { acceptCode: true });
    const [monitor] = listPluginMonitors(stateDir).monitors;
    expect(monitor).toMatchObject({ key: "demo/deploy-status", skill: "deploy" });
    // A bare `deploy` is a user or workspace skill, never this plugin's (review round 1).
    expect(monitorSkillMatches(monitor!, "deploy")).toBe(false);
    expect(monitorSkillMatches(monitor!, "demo:deploy")).toBe(true);
    expect(monitorSkillMatches(monitor!, "Demo:Deploy")).toBe(true);
    expect(monitorSkillMatches(monitor!, "other:deploy")).toBe(false);
    expect(monitorSkillMatches(monitor!, "review")).toBe(false);
    expect(monitorSkillMatches({ plugin: "demo" }, "deploy")).toBe(false);
    const snap = pluginPermissionSnapshot(readPluginBundle(installedPluginDir(stateDir, "demo")));
    expect(describePluginCode(snap)).toContain(`monitor deploy-status, runs in the background from the first time a chat uses skill deploy: ${DEPLOY.command}`);
  });

  it("matches a declared root skill or a namespaced name as written, never a foreign bare name (review round 1)", () => {
    expect(monitorSkillMatches({ plugin: "alpha", skill: "review" }, "review")).toBe(false);
    expect(monitorSkillMatches({ plugin: "alpha", skill: "review" }, "alpha:review")).toBe(true);
    expect(monitorSkillMatches({ plugin: "alpha", skill: "alpha:review" }, "alpha:review")).toBe(true);
    expect(monitorSkillMatches({ plugin: "alpha", skill: "alpha:review" }, "review")).toBe(false);
    expect(monitorSkillMatches({ plugin: "alpha", skill: "alpha" }, "alpha")).toBe(true);
    expect(monitorSkillMatches({ plugin: "alpha", skill: "beta:review" }, "beta:review")).toBe(false);
  });

  it("keeps a skill monitor off under a code consent that predates it, until the code is allowed again (review round 1)", () => {
    const watched = { ...DEPLOY, name: "on-deploy", when: "on-skill-invoke:deploy" };
    const plain = { name: "tail", command: "tail -F log", description: "Log lines" };
    installPluginFromDir(stateDir, writeClaudePlugin(join(base, "src"), { manifest: { experimental: { monitors: [watched, plain] } } }));
    // A record allowed before this change: runsCodeAccepted with no review marker.
    updatePluginRecord(stateDir, "demo", (r) => ({ ...r, runsCodeAccepted: true }));
    resetPluginCache();
    const before = listPluginMonitors(stateDir);
    expect(before.monitors.map(m => m.name)).toEqual(["tail"]);
    expect(before.skipped).toEqual([expect.objectContaining({ name: "on-deploy", reason: expect.stringContaining("allow-code demo") })]);
    setPluginCodeAllowed(stateDir, "demo", true);
    resetPluginCache();
    expect(listPluginMonitors(stateDir).monitors.map(m => m.name).sort()).toEqual(["on-deploy", "tail"]);
    setPluginCodeAllowed(stateDir, "demo", false);
    expect(readPluginState(stateDir).plugins.demo?.skillMonitorsReviewed).toBeUndefined();
  });

  it("treats a changed trigger as new code: the diff asks again and the consent id moves (review round 1)", () => {
    const always = readPluginBundle(writeClaudePlugin(join(base, "a"), { manifest: { experimental: { monitors: [DEPLOY] } } }));
    const onSkill = readPluginBundle(writeClaudePlugin(join(base, "b"), { manifest: { experimental: { monitors: [{ ...DEPLOY, when: "on-skill-invoke:deploy" }] } } }));
    const onOther = readPluginBundle(writeClaudePlugin(join(base, "c"), { manifest: { experimental: { monitors: [{ ...DEPLOY, when: "on-skill-invoke:review" }] } } }));
    expect(diffPluginPermissions(onSkill, always).codeChanged).toBe(true);
    expect(diffPluginPermissions(onSkill, onOther).codeChanged).toBe(true);
    const id = (b: typeof always) => codeConsentIdOf(pluginPermissionSnapshot(b));
    expect(new Set([id(always), id(onSkill), id(onOther)]).size).toBe(3);
  });

  it("refuses a monitors path outside the plugin", () => {
    const root = writeClaudePlugin(join(base, "src"), { manifest: { monitors: "../elsewhere.json" } });
    expect(() => readPluginBundle(root)).toThrow(/points outside the plugin/);
  });

  it("lists monitors as code: consent lines, the diff and the consent id", () => {
    const before = readPluginBundle(writeClaudePlugin(join(base, "old")));
    const after = readPluginBundle(writeClaudePlugin(join(base, "new"), { manifest: { experimental: { monitors: [DEPLOY] } } }));
    const snap = pluginPermissionSnapshot(after);
    expect(snap.monitors).toEqual([{ name: "deploy-status", command: DEPLOY.command, until: "failed|ready" }]);
    expect(describePluginCode(snap)).toContain(`monitor deploy-status, runs in the background from each chat's first message: ${DEPLOY.command}`);
    const diff = diffPluginPermissions(before, after);
    expect(diff.codeChanged).toBe(true);
    expect(describePermissionDiff(diff)).toContain(`New or changed monitor deploy-status runs: ${DEPLOY.command}`);
    expect(codeConsentIdOf(snap)).not.toBe(codeConsentIdOf({ ...snap, monitors: [] }));
    // A changed pattern is a changed monitor: earlier consent no longer covers it.
    const changed = readPluginBundle(writeClaudePlugin(join(base, "new"), { manifest: { experimental: { monitors: [{ ...DEPLOY, until: "." }] } } }));
    expect(diffPluginPermissions(after, changed).codeChanged).toBe(true);
  });

  it("shows monitors in the plugin overview and its counts", () => {
    const root = writeClaudePlugin(join(base, "src"), { manifest: { experimental: { monitors: [DEPLOY] } } });
    installPluginFromDir(stateDir, root, { acceptCode: true });
    const record = readPluginState(stateDir).plugins.demo!;
    const bundle = readPluginBundle(installedPluginDir(stateDir, "demo"));
    const overview = buildPluginOverview(record, bundle);
    expect(overview.counts.monitors).toBe(1);
    expect(formatPluginCounts(overview.counts)).toContain("1 monitor");
    expect(overview.parts.find(p => p.kind === "monitor")).toMatchObject({ id: "monitor:deploy-status", runsCode: true, active: true });
    expect(pluginCodeParts(bundle)).toContain("monitors: deploy-status");
  });

  it("offers a monitor to start only when code is allowed and the part is on", () => {
    installPluginFromDir(stateDir, writeClaudePlugin(join(base, "src"), { manifest: { experimental: { monitors: [DEPLOY] } } }));
    expect(listPluginMonitors(stateDir)).toEqual({
      monitors: [],
      skipped: [expect.objectContaining({ plugin: "demo", name: "deploy-status", reason: expect.stringContaining("allow-code") })],
    });
    setPluginCodeAllowed(stateDir, "demo", true);
    resetPluginCache();
    const { monitors } = listPluginMonitors(stateDir);
    expect(monitors).toEqual([{
      plugin: "demo",
      name: "deploy-status",
      key: "demo/deploy-status",
      description: "Deployment status changes",
      command: `"${installedPluginDir(stateDir, "demo")}"/scripts/poll.sh`,
      until: "failed|ready",
    }]);
    setPluginPartEnabled(stateDir, "demo", "monitor:deploy-status", false);
    resetPluginCache();
    expect(listPluginMonitors(stateDir)).toEqual({ monitors: [], skipped: [] });
  });
});
