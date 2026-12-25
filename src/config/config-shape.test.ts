import { describe, expect, it } from "vitest";

import {
  configBranchKind,
  DICTIONARY_CONFIG_BRANCHES,
  FIXED_CONFIG_BRANCHES,
  knownConfigKeys,
  listDefaultConfigBranches,
} from "./config-shape.js";

describe("config shape map (ATO-764)", () => {
  it("classifies schema blocks as fixed", () => {
    expect(configBranchKind("")).toBe("fixed");
    expect(configBranchKind("memory")).toBe("fixed");
    expect(configBranchKind("tui.onboarding")).toBe("fixed");
    expect(configBranchKind("web.search")).toBe("fixed");
  });

  it("classifies user-keyed maps and lists as dictionaries", () => {
    expect(configBranchKind("mcp.servers")).toBe("dictionary");
    expect(configBranchKind("llm.providers")).toBe("dictionary");
    expect(configBranchKind("webhooks")).toBe("dictionary");
  });

  it("leaves leaves and unknown blocks unclassified", () => {
    expect(configBranchKind("analytics.enabled")).toBeUndefined();
    expect(configBranchKind("localModels.customModels")).toBeUndefined();
    expect(configBranchKind("blockFromTheFuture")).toBeUndefined();
  });

  // The guard: a new object block in the defaults must be classified
  // before it can ship, or an older build's write would either drop
  // its future keys or resurrect entries a caller deleted.
  it("classifies every object node of the defaults exactly once", () => {
    const branches = listDefaultConfigBranches();
    expect(branches.length).toBeGreaterThan(0);
    const unclassified = branches.filter(
      (path) => configBranchKind(path) === undefined,
    );
    expect(unclassified).toEqual([]);
    const both = branches.filter(
      (path) =>
        FIXED_CONFIG_BRANCHES.has(path) && DICTIONARY_CONFIG_BRANCHES.has(path),
    );
    expect(both).toEqual([]);
  });

  it("lists no fixed block the defaults do not have", () => {
    const branches = new Set([
      "",
      ...listDefaultConfigBranches(),
      // Emitted only when set, so absent from the defaults.
      "llm",
      "llm.fallback",
      "llm.runMode",
      "llm.runMode.fusion",
      "llm.runMode.fusion.judgeEvidence",
      "llm.runMode.fusion.escalationChain",
      "llm.runMode.fusion.escalationTriggers",
    ]);
    const stale = [...FIXED_CONFIG_BRANCHES].filter((path) => !branches.has(path));
    expect(stale).toEqual([]);
  });

  it("knows optional and retired keys that are not in the defaults", () => {
    expect(knownConfigKeys("").has("llm")).toBe(true);
    expect(knownConfigKeys("").has("telemetry")).toBe(true);
    expect(knownConfigKeys("agent").has("approvalRequired")).toBe(true);
    // Written only when set (ATO-54): known, so removing it sticks.
    expect(knownConfigKeys("agent").has("personas")).toBe(true);
    expect(knownConfigKeys("discord").has("ownerUserId")).toBe(true);
    expect(knownConfigKeys("memory").has("profile")).toBe(true);
    expect(knownConfigKeys("memory").has("futureKey")).toBe(false);
    // Optional managed keys (ATO-2106, ATO-1106): known, so clearing them sticks.
    expect(knownConfigKeys("localModels.managed").has("modelsDirOverride")).toBe(true);
    expect(knownConfigKeys("localModels.managed").has("loraAdapters")).toBe(true);
    // ATO-2483: the shared model's listener; turning sharing off must clear shareNetwork.
    expect(knownConfigKeys("localModels.managed").has("shareNetwork")).toBe(true);
    expect(knownConfigKeys("localModels.managed").has("sharePort")).toBe(true);
    expect(knownConfigKeys("localModels.managed").has("dataDirOverride")).toBe(true);
    // ATO-2482: written only when set, so a reset of the last set sticks.
    expect(knownConfigKeys("localModels").has("modelSamplingOverrides")).toBe(true);
  });

  it("descends the llm blocks and knows every pin a caller can clear", () => {
    for (const path of ["llm", "llm.fallback", "llm.runMode", "llm.runMode.fusion"]) {
      expect(configBranchKind(path)).toBe("fixed");
    }
    expect(configBranchKind("llm.providers")).toBe("dictionary");
    expect(configBranchKind("llm.runMode.fusion.roles")).toBeUndefined();
    const fusion = knownConfigKeys("llm.runMode.fusion");
    for (const key of [
      "orchestratorProvider",
      "orchestratorModel",
      "workerProvider",
      "workerModel",
      "escalationProvider",
      "escalationChain",
      "escalationTriggers",
      "judgeEvidence",
      "judgeProvider",
      "roles",
    ]) {
      expect(fusion.has(key)).toBe(true);
    }
    expect(fusion.has("futureKey")).toBe(false);
    expect(knownConfigKeys("llm.runMode.fusion.escalationTriggers").has("maxAutoAdvice")).toBe(true);
    expect(knownConfigKeys("llm.runMode.fusion.escalationTriggers").has("sameTestFailures")).toBe(true);
    // ATO-1667: known under runMode, and a map whose removed entries stay removed.
    expect(knownConfigKeys("llm.runMode").has("agentProfiles")).toBe(true);
    expect(configBranchKind("llm.runMode.agentProfiles")).toBe("dictionary");
    expect(knownConfigKeys("llm").has("providers")).toBe(true);
    expect(knownConfigKeys("llm.fallback").has("chain")).toBe(true);
  });
});
