import { describe, expect, it } from "vitest";

import { ConfigValidationError } from "./config-validation-error.js";
import {
  DEFAULT_FUSION_REVIEW_STALL_STEPS,
  DEFAULT_FUSION_WORKERS,
  FUSION_REVIEW_STALL_STEPS_MAX,
  FUSION_TASK_TREE_MAX_DEPTH,
  FUSION_TASK_TREE_MAX_NODES_MAX,
  FUSION_WORKERS_MAX,
  FUSION_WORKERS_MIN,
  parseLlmRunModeConfig,
  scrubRunModeProviderPins,
} from "./llm-run-mode-config.js";

const providers = [
  { id: "local-llama", kind: "llama-server" },
  { id: "openrouter", kind: "openrouter" },
  { id: "claude-cli", kind: "subscription-cli" },
];

describe("parseLlmRunModeConfig", () => {
  it("accepts an empty block", () => {
    expect(parseLlmRunModeConfig({}, providers, "llm.runMode")).toEqual({});
  });

  it.each(["local", "cloud", "fusion"] as const)("accepts mode %s", (mode) => {
    expect(parseLlmRunModeConfig({ mode }, providers, "llm.runMode")).toEqual({
      mode,
    });
  });

  it("ATO-1241: leaves a mode a newer build added unset; rejects a non-string mode", () => {
    expect(parseLlmRunModeConfig({ mode: "hybrid" }, providers, "llm.runMode")).toEqual({});
    expect(() =>
      parseLlmRunModeConfig({ mode: 3 }, providers, "llm.runMode"),
    ).toThrow(ConfigValidationError);
    expect(() =>
      parseLlmRunModeConfig({ mode: 3 }, providers, "llm.runMode"),
    ).toThrow(/llm\.runMode\.mode/);
  });

  it("rejects a non-object block", () => {
    expect(() =>
      parseLlmRunModeConfig("fusion", providers, "llm.runMode"),
    ).toThrow(/expected object/);
    expect(() => parseLlmRunModeConfig([], providers, "llm.runMode")).toThrow(
      /expected object/,
    );
  });

  it("round-trips a full fusion block", () => {
    const fusion = {
      orchestratorProvider: "openrouter",
      orchestratorModel: "anthropic/claude-sonnet-4.5",
      workerProvider: "local-llama",
      workerModel: "qwen-3.5-4b",
      workers: 4,
      cloudWorkers: 6,
      workerMaxSteps: 25,
      workerTimeoutMs: 120_000,
    };
    expect(
      parseLlmRunModeConfig(
        { mode: "fusion", fusion },
        providers,
        "llm.runMode",
      ),
    ).toEqual({
      mode: "fusion",
      fusion,
    });
  });

  it("omits fusion keys that were not given", () => {
    const parsed = parseLlmRunModeConfig(
      { fusion: { workers: 3 } },
      providers,
      "llm.runMode",
    );
    expect(parsed).toEqual({ fusion: { workers: 3 } });
    expect("orchestratorProvider" in (parsed.fusion ?? {})).toBe(false);
  });

  it("accepts a subscription-cli provider as the orchestrator", () => {
    expect(
      parseLlmRunModeConfig(
        { fusion: { orchestratorProvider: "claude-cli" } },
        providers,
        "llm.runMode",
      ),
    ).toEqual({ fusion: { orchestratorProvider: "claude-cli" } });
  });

  it("accepts either kind on either leg", () => {
    // The schema does not refuse a file, it refuses to BOOT on one, so
    // a pairing it dislikes leaves the operator hand-editing JSON to
    // start the app. Which model orchestrates and which executes is a
    // choice; the schema's job is only that both ids exist.
    const swapped = parseLlmRunModeConfig(
      {
        fusion: {
          orchestratorProvider: "local-llama",
          workerProvider: "openrouter",
        },
      },
      providers,
      "llm.runMode",
    );
    expect(swapped.fusion).toMatchObject({
      orchestratorProvider: "local-llama",
      workerProvider: "openrouter",
    });
  });

  it("rejects a pin to a provider that is not configured", () => {
    expect(() =>
      parseLlmRunModeConfig(
        { fusion: { orchestratorProvider: "nope" } },
        providers,
        "llm.runMode",
      ),
    ).toThrow(/unknown provider id "nope"/);
    expect(() =>
      parseLlmRunModeConfig(
        { fusion: { workerProvider: "" } },
        providers,
        "llm.runMode",
      ),
    ).toThrow(/expected non-empty string/);
  });

  it.each([0, 9, 2.5, "3", -1])("rejects workers = %s", (workers) => {
    expect(() =>
      parseLlmRunModeConfig({ fusion: { workers } }, providers, "llm.runMode"),
    ).toThrow(/llm\.runMode\.fusion\.workers/);
  });

  it("accepts the worker-count bounds", () => {
    for (const workers of [FUSION_WORKERS_MIN, FUSION_WORKERS_MAX]) {
      expect(
        parseLlmRunModeConfig({ fusion: { workers } }, providers, "llm.runMode")
          .fusion?.workers,
      ).toBe(workers);
    }
    expect(DEFAULT_FUSION_WORKERS).toBeGreaterThanOrEqual(FUSION_WORKERS_MIN);
    expect(DEFAULT_FUSION_WORKERS).toBeLessThanOrEqual(FUSION_WORKERS_MAX);
  });

  it("bounds the worker step and time ceilings", () => {
    expect(() =>
      parseLlmRunModeConfig(
        { fusion: { workerMaxSteps: 0 } },
        providers,
        "llm.runMode",
      ),
    ).toThrow(/workerMaxSteps/);
    expect(() =>
      parseLlmRunModeConfig(
        { fusion: { workerTimeoutMs: 10 } },
        providers,
        "llm.runMode",
      ),
    ).toThrow(/workerTimeoutMs/);
  });

  it("rejects an empty model label", () => {
    expect(() =>
      parseLlmRunModeConfig(
        { fusion: { orchestratorModel: "" } },
        providers,
        "llm.runMode",
      ),
    ).toThrow(/orchestratorModel/);
  });
});

describe("scrubRunModeProviderPins", () => {
  it("returns the block untouched when nothing points at the removed id", () => {
    const block = {
      mode: "fusion" as const,
      fusion: { orchestratorProvider: "openrouter" },
    };
    expect(scrubRunModeProviderPins(block, "groq")).toBe(block);
    expect(scrubRunModeProviderPins(undefined, "groq")).toBeUndefined();
    const noFusion = { mode: "cloud" as const };
    expect(scrubRunModeProviderPins(noFusion, "openrouter")).toBe(noFusion);
  });

  it("drops only the pin that names the removed provider", () => {
    const block = {
      mode: "fusion" as const,
      fusion: {
        orchestratorProvider: "openrouter",
        workerProvider: "local-llama",
        workers: 3,
      },
    };
    expect(scrubRunModeProviderPins(block, "openrouter")).toEqual({
      mode: "fusion",
      fusion: { workerProvider: "local-llama", workers: 3 },
    });
    expect(scrubRunModeProviderPins(block, "local-llama")).toEqual({
      mode: "fusion",
      fusion: { orchestratorProvider: "openrouter", workers: 3 },
    });
  });

  it("drops a leg's model pin together with its provider pin", () => {
    const block = {
      mode: "fusion" as const,
      fusion: {
        orchestratorProvider: "openrouter",
        orchestratorModel: "anthropic/claude-sonnet-4.5",
        workerProvider: "local-llama",
        workerModel: "qwen-3.5-4b",
      },
    };
    expect(scrubRunModeProviderPins(block, "openrouter")).toEqual({
      mode: "fusion",
      fusion: { workerProvider: "local-llama", workerModel: "qwen-3.5-4b" },
    });
    expect(scrubRunModeProviderPins(block, "local-llama")).toEqual({
      mode: "fusion",
      fusion: {
        orchestratorProvider: "openrouter",
        orchestratorModel: "anthropic/claude-sonnet-4.5",
      },
    });
  });

  it("keeps a model pin whose leg was never pinned to a provider", () => {
    const block = {
      mode: "fusion" as const,
      fusion: { workerProvider: "local-llama", orchestratorModel: "gpt-5" },
    };
    expect(scrubRunModeProviderPins(block, "local-llama")).toEqual({
      mode: "fusion",
      fusion: { orchestratorModel: "gpt-5" },
    });
  });

  it("drops escalation and judge pins that name the removed provider (ATO-1264)", () => {
    const block = {
      mode: "fusion" as const,
      fusion: {
        orchestratorProvider: "openrouter",
        workerProvider: "local-llama",
        escalation: "advisor" as const,
        escalationProvider: "claude-cli",
        escalationMaxUsd: 0.5,
        judge: "on" as const,
        judgeProvider: "claude-cli",
      },
    };
    const scrubbed = scrubRunModeProviderPins(block, "claude-cli");
    expect(scrubbed).toEqual({
      mode: "fusion",
      fusion: {
        orchestratorProvider: "openrouter",
        workerProvider: "local-llama",
        escalation: "advisor",
        escalationMaxUsd: 0.5,
        judge: "on",
      },
    });
    // The scrubbed block must load again without the removed provider.
    const remaining = providers.filter((p) => p.id !== "claude-cli");
    expect(() =>
      parseLlmRunModeConfig(scrubbed, remaining, "llm.runMode"),
    ).not.toThrow();
  });

  it("keeps escalation and judge pins that name another provider", () => {
    const block = {
      mode: "fusion" as const,
      fusion: {
        workerProvider: "local-llama",
        escalationProvider: "openrouter",
        judgeProvider: "claude-cli",
      },
    };
    expect(scrubRunModeProviderPins(block, "local-llama")).toEqual({
      mode: "fusion",
      fusion: { escalationProvider: "openrouter", judgeProvider: "claude-cli" },
    });
    expect(scrubRunModeProviderPins(block, "claude-cli")).toEqual({
      mode: "fusion",
      fusion: { workerProvider: "local-llama", escalationProvider: "openrouter" },
    });
  });
});

describe("cloudWorkers (F21)", () => {
  const providers = [
    { id: "openrouter", kind: "openrouter" },
    { id: "local-llama", kind: "llama-server" },
  ];
  it("is optional and bounded 1..32", () => {
    expect(
      parseLlmRunModeConfig({ fusion: { cloudWorkers: 8 } }, providers, "llm.runMode")
        .fusion?.cloudWorkers,
    ).toBe(8);
    expect(
      parseLlmRunModeConfig({ fusion: {} }, providers, "llm.runMode").fusion
        ?.cloudWorkers,
    ).toBeUndefined();
    for (const bad of [0, 33, 2.5, "4"]) {
      expect(() =>
        parseLlmRunModeConfig(
          { fusion: { cloudWorkers: bad } },
          providers,
          "llm.runMode",
        ),
      ).toThrow(/llm\.runMode\.fusion\.cloudWorkers/);
    }
  });
});

describe("workerReasoning / workerMaxOutputTokens (F20)", () => {
  const providers = [
    { id: "openrouter", kind: "openrouter" },
    { id: "local-llama", kind: "llama-server" },
  ];
  it("are optional, and validated when present", () => {
    const parsed = parseLlmRunModeConfig(
      { fusion: { workerReasoning: "low", workerMaxOutputTokens: 12_000 } },
      providers,
      "llm.runMode",
    );
    expect(parsed.fusion).toEqual({ workerReasoning: "low", workerMaxOutputTokens: 12_000 });
    expect(parseLlmRunModeConfig({ fusion: {} }, providers, "llm.runMode").fusion).toEqual({});
    // ATO-1241: a level a newer build added reads as unset; a non-string is still rejected.
    expect(
      parseLlmRunModeConfig({ fusion: { workerReasoning: "max" } }, providers, "llm.runMode").fusion,
    ).toEqual({});
    expect(() =>
      parseLlmRunModeConfig({ fusion: { workerReasoning: 2 } }, providers, "llm.runMode"),
    ).toThrow(/llm\.runMode\.fusion\.workerReasoning/);
    for (const bad of [0, -1, 2.5, "8192", 1_000_001]) {
      expect(() =>
        parseLlmRunModeConfig(
          { fusion: { workerMaxOutputTokens: bad } },
          providers,
          "llm.runMode",
        ),
      ).toThrow(/llm\.runMode\.fusion\.workerMaxOutputTokens/);
    }
  });
});

describe("fusion advisor triggers", () => {
  const parse = (escalationTriggers: unknown) =>
    parseLlmRunModeConfig({ fusion: { escalationTriggers } }, providers, "llm.runMode")
      .fusion?.escalationTriggers;

  it("preserves absent settings and explicit opt-outs", () => {
    expect(parse(undefined)).toBeUndefined();
    const settings = { readOnlySteps: 12, sameResultSteps: 0, noSuccessSteps: 4,
      noSuccessMs: 900_000, firstAnswerCut: false, maxAutoAdvice: 2, sameTestFailures: 3 };
    expect(parse(settings)).toEqual(settings);
    expect(parse({ maxAutoAdvice: 1 })).toEqual({ maxAutoAdvice: 1 });
    expect(parse({ sameTestFailures: 0 })).toEqual({ sameTestFailures: 0 });
  });

  it("rejects malformed or out-of-range triggers", () => {
    for (const bad of [false, null, [], { readOnlySteps: -1 }, { sameResultSteps: 1 },
      { readOnlySteps: 1001 }, { noSuccessSteps: 1.5 }, { noSuccessMs: 999 },
      { noSuccessMs: 86_400_001 }, { firstAnswerCut: "false" },
      { maxAutoAdvice: 0 }, { maxAutoAdvice: 3 }, { maxAutoAdvice: 1.5 },
      { maxAutoAdvice: "2" }, { maxAutoAdvice: null }, { sameTestFailures: -1 },
      { sameTestFailures: 1001 }, { sameTestFailures: 1.5 }, { sameTestFailures: "3" }]) {
      expect(() => parse(bad)).toThrow(/llm.runMode.fusion.escalationTriggers/);
    }
  });
});

describe("reviewStallSteps (F41)", () => {
  const providers = [
    { id: "openrouter", kind: "openrouter" },
    { id: "local-llama", kind: "llama-server" },
  ];
  it("is optional, accepts 0 (off) and an integer up to the ceiling, and names the field otherwise", () => {
    expect(
      parseLlmRunModeConfig({ fusion: {} }, providers, "llm.runMode").fusion
        ?.reviewStallSteps,
    ).toBeUndefined();
    for (const good of [0, 1, 6, FUSION_REVIEW_STALL_STEPS_MAX]) {
      expect(
        parseLlmRunModeConfig(
          { fusion: { reviewStallSteps: good } },
          providers,
          "llm.runMode",
        ).fusion?.reviewStallSteps,
      ).toBe(good);
    }
    for (const bad of [-1, 2.5, "6", FUSION_REVIEW_STALL_STEPS_MAX + 1]) {
      expect(() =>
        parseLlmRunModeConfig(
          { fusion: { reviewStallSteps: bad } },
          providers,
          "llm.runMode",
        ),
      ).toThrow(/llm\.runMode\.fusion\.reviewStallSteps/);
    }
    expect(DEFAULT_FUSION_REVIEW_STALL_STEPS).toBe(6);
  });

  it("accepts fusion.isolation off|worktree, leaves a newer value unset and rejects a wrong type (ATO-946)", () => {
    for (const isolation of ["off", "worktree"] as const) {
      expect(
        parseLlmRunModeConfig({ fusion: { isolation } }, providers, "llm.runMode"),
      ).toEqual({ fusion: { isolation } });
    }
    expect(
      parseLlmRunModeConfig({ fusion: { isolation: "on" } }, providers, "llm.runMode"),
    ).toEqual({ fusion: {} });
    expect(() =>
      parseLlmRunModeConfig({ fusion: { isolation: 1 } }, providers, "llm.runMode"),
    ).toThrow(/llm\.runMode\.fusion\.isolation/);
  });
});

describe("taskTree (ATO-940)", () => {
  const providers = [
    { id: "openrouter", kind: "openrouter" },
    { id: "local-llama", kind: "llama-server" },
  ];
  it("is optional, and each field is validated when present", () => {
    expect(
      parseLlmRunModeConfig({ fusion: {} }, providers, "llm.runMode").fusion
        ?.taskTree,
    ).toBeUndefined();
    expect(
      parseLlmRunModeConfig(
        { fusion: { taskTree: { enabled: true, maxDepth: 3, maxNodes: 24 } } },
        providers,
        "llm.runMode",
      ).fusion?.taskTree,
    ).toEqual({ enabled: true, maxDepth: 3, maxNodes: 24 });
    expect(
      parseLlmRunModeConfig(
        { fusion: { taskTree: {} } },
        providers,
        "llm.runMode",
      ).fusion?.taskTree,
    ).toEqual({});
  });

  it("caps the depth at 3 and refuses a malformed block, naming the field", () => {
    expect(FUSION_TASK_TREE_MAX_DEPTH).toBe(3);
    const bad: Array<[unknown, RegExp]> = [
      [true, /llm\.runMode\.fusion\.taskTree/],
      [{ enabled: "yes" }, /taskTree\.enabled/],
      [{ maxDepth: 4 }, /taskTree\.maxDepth/],
      [{ maxDepth: 0 }, /taskTree\.maxDepth/],
      [{ maxDepth: 2.5 }, /taskTree\.maxDepth/],
      [{ maxNodes: 0 }, /taskTree\.maxNodes/],
      [{ maxNodes: FUSION_TASK_TREE_MAX_NODES_MAX + 1 }, /taskTree\.maxNodes/],
    ];
    for (const [taskTree, field] of bad) {
      expect(() =>
        parseLlmRunModeConfig(
          { fusion: { taskTree } },
          providers,
          "llm.runMode",
        ),
      ).toThrow(field);
    }
  });
});

describe("agentProfiles (ATO-1667)", () => {
  it("parses the map as a sibling of fusion and keeps it through a provider scrub", () => {
    const parsed = parseLlmRunModeConfig(
      {
        mode: "fusion",
        fusion: { workerProvider: "local-llama" },
        agentProfiles: { reviewer: { prompt: "Find bugs.", model: "review" } },
      },
      providers,
      "llm.runMode",
    );
    expect(parsed.agentProfiles).toEqual({
      reviewer: { prompt: "Find bugs.", model: "review" },
    });
    expect(parsed.fusion).toEqual({ workerProvider: "local-llama" });
    expect(scrubRunModeProviderPins(parsed, "local-llama")?.agentProfiles).toEqual(
      parsed.agentProfiles,
    );
  });

  it("leaves the key out when absent or null, and skips a bad entry without failing the block", () => {
    expect(parseLlmRunModeConfig({ agentProfiles: null }, providers, "llm.runMode")).toEqual({});
    expect(
      parseLlmRunModeConfig(
        { mode: "fusion", agentProfiles: { "bad name": { prompt: "x" }, good: { prompt: "y" } } },
        providers,
        "llm.runMode",
      ),
    ).toEqual({ mode: "fusion", agentProfiles: { good: { prompt: "y" } } });
    expect(() =>
      parseLlmRunModeConfig({ agentProfiles: ["good"] }, providers, "llm.runMode"),
    ).toThrow("llm.runMode.agentProfiles");
  });
});

describe("V2 chain validation",()=>{
  const chain={enabled:true,workerProvider:"local-llama",workerModel:"small",stages:[
    {action:"advisor",providerId:"openrouter",model:"sol"},
    {action:"advisor",providerId:"claude-cli",model:"opus"},
    {action:"replace",providerId:"openrouter",model:"astra",maxSteps:60,timeoutMs:1800000},
    {action:"handBack"},
  ]};
  const parse=(c:unknown)=>parseLlmRunModeConfig({fusion:{escalationChain:c}},providers,"llm.runMode");
  it("keeps per-advisor permissions and separate limits", () => {
    const stages = chain.stages.map((s,i) => i>1 ? s :
      {...s, mode:i===0 ? "operate" : "advice", maxSteps:i===0 ? 1 : 30});
    expect(parse({...chain,stages}).fusion?.escalationChain?.stages).toEqual(stages);
  });
  it.each([{mode:"operate"}, {mode:"other"}, {maxSteps:0}, {maxSteps:31}, {maxSteps:1.5},
    {mode:"operate",maxSteps:"3"}])("rejects malformed advisor %j", patch => {
    expect(()=>parse({...chain,stages:chain.stages.map((s,i)=>i===1?{...s,...patch}:s)})).toThrow();
  });
  it("round trips and switches off when a provider disappears",()=>{
    const r=parse(chain);
    expect(r.fusion?.escalationChain).toEqual(chain);
    expect(scrubRunModeProviderPins(r,"claude-cli")?.fusion).toEqual({escalation:"off"});
  });
  it.each([{maxSteps:61},{timeoutMs:0},{providerId:"missing"},{action:"agent"},{model:""},{unknown:123}])("rejects malformed replacement %j",patch=>{
    expect(()=>parse({...chain,stages:chain.stages.map((s,i)=>i===2?{...s,...patch}:s)})).toThrow();
  });
});

describe("V2.4 bounded Judge evidence",()=>{
  const valid={fileChars:20000,totalChars:80000,instructionChars:20000,maxOutputTokens:2400,recover:true};
  const parse=(patch:object)=>parseLlmRunModeConfig({fusion:{judgeEvidence:{...valid,...patch}}},providers,"llm.runMode");
  it("preserves the independent settings",()=>expect(parse({}).fusion?.judgeEvidence).toEqual(valid));
  it("accepts a bounded action window",()=>expect(parse({maxActions:128}).fusion?.judgeEvidence?.maxActions).toBe(128));
  it.each([{maxActions:15},{maxActions:257},{maxActions:35.5},{fileChars:0},{totalChars:19999},{totalChars:240001},{instructionChars:100000},
    {maxOutputTokens:512.5},{recover:1},{unsafe:true}])("rejects %j",p=>expect(()=>parse(p)).toThrow());
});
