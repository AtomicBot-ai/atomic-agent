import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "../../config/config-cache.js";
import type { AgentRuntime } from "../../runtime/bootstrap.js";
import { SkillsOrchestrator } from "./skills-orchestrator.js";

const skills = vi.hoisted(() => ({
  stageSkill: vi.fn(),
  commitStagedInstall: vi.fn(),
  uninstallSkill: vi.fn(),
}));
vi.mock("../../skills/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../skills/index.js")>()),
  stageSkill: skills.stageSkill,
  commitStagedInstall: skills.commitStagedInstall,
  uninstallSkill: skills.uninstallSkill,
}));

/** ATO-4571: `skill_installed` / `skill_action`, the desktop's names; never the skill's name. */
describe("SkillsOrchestrator analytics", () => {
  let stateDir: string;
  let reportProductEvent: ReturnType<typeof vi.fn>;
  let orchestrator: SkillsOrchestrator;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "skills-analytics-"));
    vi.stubEnv("ATOMIC_AGENT_STATE_DIR", stateDir);
    resetConfigCache();
    reportProductEvent = vi.fn();
    const runtime = {
      config: { paths: { stateDir, userConfigFile: join(stateDir, "config.json"), globalSkillsDir: join(stateDir, "skills") } },
      skillRegistry: { setDisabledNames: vi.fn() },
      refreshSkills: vi.fn(async () => {}),
      reportProductEvent,
    } as unknown as AgentRuntime;
    orchestrator = new SkillsOrchestrator(runtime, { subscribe: () => () => {}, emit: () => {} } as never);
    vi.spyOn(orchestrator, "refresh").mockImplementation(() => {});
    skills.commitStagedInstall.mockResolvedValue({ manifest: { name: "x", version: "1.0.0" } });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigCache();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it("a clean install is ok without a risk to acknowledge", async () => {
    skills.stageSkill.mockResolvedValue({ identifier: "a/b", scan: { verdict: "ok", findings: [] } });
    await orchestrator.installFromHub("a/b");
    expect(reportProductEvent).toHaveBeenCalledWith({ name: "skill_installed", result: "ok", riskAcknowledged: false });
  });

  it("an install confirmed past a warning acknowledges the risk", async () => {
    skills.stageSkill.mockResolvedValue({ identifier: "a/b", scan: { verdict: "warn", findings: [] } });
    await orchestrator.installFromHub("a/b");
    expect(reportProductEvent).not.toHaveBeenCalled();
    await orchestrator.confirmInstall("a/b");
    expect(reportProductEvent).toHaveBeenCalledWith({ name: "skill_installed", result: "ok", riskAcknowledged: true });
  });

  it("a failed install is an error", async () => {
    skills.stageSkill.mockRejectedValue(new Error("offline"));
    await orchestrator.installFromHub("a/b");
    expect(reportProductEvent).toHaveBeenCalledWith({ name: "skill_installed", result: "error", riskAcknowledged: false });
  });

  it("disable, enable and remove send skill_action", async () => {
    await orchestrator.setSkillDisabled("notes", true);
    await orchestrator.setSkillDisabled("notes", false);
    skills.uninstallSkill.mockResolvedValue({ removed: true });
    await orchestrator.confirmRemove("notes");
    expect(reportProductEvent.mock.calls).toEqual([
      [{ name: "skill_action", action: "disable" }],
      [{ name: "skill_action", action: "enable" }],
      [{ name: "skill_action", action: "remove" }],
    ]);
  });
});
