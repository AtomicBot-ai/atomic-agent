import { describe, expect, it } from "vitest";

import {
  buildFusionGuidance,
  FUSION_DELEGATE_TOOL,
  FUSION_GUIDANCE,
  isFusionActive,
} from "./fusion-guidance.js";
import {
  NO_FUSION_MACHINE_FACTS,
  type FusionMachineFacts,
} from "./fusion-machine-facts.js";
import { COMPOSIO_SEARCH_TOOL } from "./composio-guidance.js";
import { buildStablePrefix, type ToolDescriptor } from "./stable-prefix.js";
import type { CapabilitiesSummary } from "./capabilities.js";

function descriptor(name: string): ToolDescriptor {
  return { name, summary: `${name} summary`, argsSchema: "{}" };
}

const CAPS: CapabilitiesSummary = {
  platform: "linux",
} as unknown as CapabilitiesSummary;

const FACTS: FusionMachineFacts = {
  workerLeg: "local",
  workerSlots: 4,
  workerTokenBudget: 24_192,
  workerModel: "qwen3-4b",
  tokensPerSecond: null,
};

function facts(over: Partial<FusionMachineFacts>): FusionMachineFacts {
  return { ...NO_FUSION_MACHINE_FACTS, ...over };
}

function prefixWith(
  descriptors: readonly ToolDescriptor[],
  fusion?: FusionMachineFacts,
): string {
  return buildStablePrefix({
    toolDescriptors: descriptors,
    capabilities: CAPS,
    skillCatalog: [],
    ...(fusion === undefined ? {} : { fusion }),
  });
}

describe("isFusionActive", () => {
  it("keys off the delegate tool actually being mounted", () => {
    expect(isFusionActive([descriptor(FUSION_DELEGATE_TOOL)])).toBe(true);
    expect(isFusionActive([descriptor("os.fs.read")])).toBe(false);
    expect(isFusionActive([])).toBe(false);
  });
});

describe("the ### fusion prefix section", () => {
  it("is absent when the delegate tool is not mounted", () => {
    // A local- or cloud-only install must pay nothing for fusion: not a
    // token, not a byte of the KV-cached prefix — including the machine
    // facts, which are passed unconditionally by `buildPrompt`.
    const prefix = prefixWith([descriptor("os.fs.read")], FACTS);
    expect(prefix).not.toContain("### fusion");
    expect(prefix).not.toContain("worker agents");
    expect(prefix).not.toContain("qwen3-4b");
    expect(prefix).not.toContain("request slot");
    expect(prefix).not.toContain("shared context");
  });

  it("appears once the delegate tool is mounted", () => {
    const prefix = prefixWith([
      descriptor("os.fs.read"),
      descriptor(FUSION_DELEGATE_TOOL),
    ]);
    expect(prefix).toContain("### fusion");
    expect(prefix).toContain(FUSION_GUIDANCE);
  });

  it("sits after integrations and before instructions", () => {
    const prefix = prefixWith([
      descriptor(COMPOSIO_SEARCH_TOOL),
      descriptor(FUSION_DELEGATE_TOOL),
    ]);
    expect(prefix.indexOf("### integrations")).toBeLessThan(
      prefix.indexOf("### fusion"),
    );
    expect(prefix.indexOf("### fusion")).toBeLessThan(
      prefix.indexOf("### instructions"),
    );
  });

  it("leaves everything above it byte-identical", () => {
    // Placement is load-bearing for the KV cache: persona, rules,
    // skills and the whole tools catalog must not move when fusion
    // turns on. (The catalog itself does gain the descriptor — compare
    // the head, which is what the cache key covers first.)
    const without = prefixWith([descriptor("os.fs.read")]);
    const with_ = prefixWith([descriptor("os.fs.read")]);
    expect(with_.slice(0, with_.indexOf("### capabilities"))).toBe(
      without.slice(0, without.indexOf("### capabilities")),
    );
  });

  it("tells the orchestrator to keep design and delegate bulk", () => {
    // The failure mode this guards is the inverted split: a model that
    // delegates the judgement and keeps the typing spends cloud tokens
    // on the bulk, which is the exact cost model fusion exists to undo.
    expect(FUSION_GUIDANCE).toContain("plan");
    expect(FUSION_GUIDANCE).toMatch(/Keep the design/i);
    expect(FUSION_GUIDANCE).toContain("`fusion.delegate`");
  });

  it("says a worker brief must stand alone", () => {
    expect(FUSION_GUIDANCE).toMatch(/stand alone|self-contained/i);
    expect(FUSION_GUIDANCE).toContain("see the operator's request, not this chat");
  });

  it("says the call is solo and that results must be verified", () => {
    expect(FUSION_GUIDANCE).toMatch(/on its own, never alongside/i);
    expect(FUSION_GUIDANCE).toContain("needs_orchestrator");
    // ATO-945: a worker's question is answered by the orchestrator and the task re-sent.
    expect(FUSION_GUIDANCE).toContain("`needs_input`: answer its question, re-send.");
    expect(FUSION_GUIDANCE).not.toContain("cannot ask");
  });

  it("says a task that replaced a user's file is not done until it is restored or the replacement was wanted (F43)", () => {
    // The status table carries `replaced the user's file sales.csv
    // (2,401 → 9 lines)` on the row; without this line the orchestrator
    // read the fact and merged anyway. The restore is a worker's call,
    // because the orchestrator's own writes are refused.
    expect(FUSION_GUIDANCE).toContain(
      "A task that replaced a pre-existing file is not done until the file is restored (`os.fs.restore` in a worker) or the replacement was asked for.",
    );
  });

  it("stays short enough to live in every turn's prefix", () => {
    // Every byte here is paid on every step of every fusion turn. The
    // machine lines carry capacity as well as a count — slots, a
    // worker's share of the shared context, the shared GPU — which is
    // what the orchestrator needed and could not see when a four-worker
    // fan-out overflowed its server; ~100 tokens is what that costs.
    // F43's restore line was paid for by shortening the others — the
    // budget is the budget. ATO-945's `needs_input` clause paid for most
    // of itself by dropping "and cannot ask"; the rest is 31 chars, which
    // takes the measured-speed block (speed and `etaSeconds` lines) past
    // 1,900 to about 1,925.
    expect(FUSION_GUIDANCE.length).toBeLessThan(1425);
    expect(buildFusionGuidance(FACTS).length).toBeLessThan(1900);
    expect(
      buildFusionGuidance({ ...FACTS, tokensPerSecond: 6.4 }).length,
    ).toBeLessThan(1950);
  });
});

describe("the machine facts in the ### fusion block", () => {
  it("states the measured single-stream speed of a local server when known", () => {
    // The number that turns "N times slower" into minutes per file for
    // the model choosing a width. Absent, nothing about speed is said.
    const withSpeed = buildFusionGuidance({ ...FACTS, tokensPerSecond: 6.4 });
    expect(withSpeed).toContain("~6.4 tok/s single stream");
    expect(buildFusionGuidance(FACTS)).not.toContain("tok/s");
    // A cloud leg never carries one, whatever the facts say.
    expect(
      buildFusionGuidance(
        facts({ workerLeg: "cloud", workerModel: "gpt-x", tokensPerSecond: 40 }),
      ),
    ).not.toContain("tok/s");
  });

  it("names the slot count, the local model and the resulting width", () => {
    // The orchestrator picks `maxWorkers` itself now. Choosing over
    // hardware it cannot see is guessing, so these are the facts that
    // actually decide the number.
    const prefix = prefixWith([descriptor(FUSION_DELEGATE_TOOL)], FACTS);
    expect(prefix).toContain("4 request slots");
    expect(prefix).toContain("`qwen3-4b`");
    expect(prefix).not.toContain("up to 4 run at once");
    expect(prefix).toContain("one local worker runs at a time");
  });

  it("states a local worker's share of the context and the shared GPU", () => {
    const block = buildFusionGuidance(FACTS);
    expect(block).toContain("~24K tokens");
    expect(block).toContain("one shared context");
    expect(block).toContain("Cloud roles can run in parallel");
    expect(block).toContain("Local workers run one at a time");
    expect(block).toContain("Allow for queue time");
    expect(block).toContain("timeouts");
    expect(block).toContain("keep briefs short");
  });

  it("says nothing about a fact it does not have", () => {
    // An external llama-server's `--parallel` is nobody's business but
    // the operator's; a guessed slot count is worse than none, because
    // it is a number the model will plan against.
    const noSlots = buildFusionGuidance(
      facts({ workerLeg: "local", workerTokenBudget: 24_192, workerModel: "qwen3-4b" }),
    );
    expect(noSlots).toContain("`qwen3-4b`");
    expect(noSlots).not.toContain("request slot");
    expect(noSlots).not.toContain("at most");
    expect(noSlots).toContain("local inference server");
    expect(noSlots).toContain("Local workers run one at a time");
    // No budget known: no budget sentence.
    expect(
      buildFusionGuidance(facts({ workerLeg: "local", workerSlots: 2 })),
    ).not.toContain("tokens of");
    // Nothing known at all: the behavioural lines and not a word more.
    expect(buildFusionGuidance(NO_FUSION_MACHINE_FACTS)).toBe(FUSION_GUIDANCE);
    expect(buildFusionGuidance()).toBe(FUSION_GUIDANCE);
  });

  it("singularises the one-slot case", () => {
    expect(
      buildFusionGuidance(facts({ workerLeg: "local", workerSlots: 1 })),
    ).toContain("1 request slot,");
  });

  it("tells a cloud leg it has no slot limit but pays per step", () => {
    const block = buildFusionGuidance(
      facts({ workerLeg: "cloud", workerModel: "gpt-x" }),
    );
    expect(block).toContain("`gpt-x` on a cloud provider");
    expect(block).toContain("no slot limit");
    expect(block).toContain("every worker step is billed");
    expect(block).not.toContain("request slot");
    expect(block).not.toContain("GPU");
  });

  it("is byte-identical across two builds with the same machine state", () => {
    // These bytes sit in the KV-cache-hot stable prefix: a timestamp, a
    // per-turn counter or a live pool size that resizes after the first
    // `/props` would drop the cache on every single step.
    const first = prefixWith([descriptor(FUSION_DELEGATE_TOOL)], { ...FACTS });
    const second = prefixWith([descriptor(FUSION_DELEGATE_TOOL)], { ...FACTS });
    // Stability is only interesting if the facts are in there at all —
    // otherwise this passes on any build that renders nothing.
    expect(first).toContain("4 request slots");
    expect(second).toBe(first);
  });

  it("pushes the orchestrator to delegate, honestly", () => {
    // "It should always try to involve them more often" — but never at
    // the price of sending work that cannot succeed without the
    // conversation the worker will not have.
    expect(FUSION_GUIDANCE).toMatch(/prefer sending more/i);
    expect(FUSION_GUIDANCE).toContain("independent parts");
    // And to check a fan-out before accepting it, with the tools that can.
    expect(FUSION_GUIDANCE).toContain("`verify.syntax` on the declared files");
    expect(FUSION_GUIDANCE).toContain("`verify.run` on what the request must do");
    expect(FUSION_GUIDANCE).toMatch(/only makes sense with this conversation/i);
    // And the width is stated as the model's own call.
    expect(FUSION_GUIDANCE).toMatch(/You choose `maxWorkers`/);
  });
});

describe("a local worker's limits in the ### fusion block (ATO-1363)", () => {
  const LIMITS: FusionMachineFacts = {
    ...FACTS,
    workerMaxSteps: 60,
    workerTimeoutMs: 2_700_000,
  };

  it("states the step budget and the time limit, and the late guards", () => {
    const block = buildFusionGuidance(LIMITS);
    expect(block).toContain("Each local worker gets 60 steps and 45 min");
    expect(block).toContain("`maxSteps` / `timeoutMs`");
    expect(block).toContain("no write by half its steps is handed back");
    expect(block).toContain("split big files first");
    // No measured speed: nothing to check an estimate against, so no ask.
    expect(block).not.toContain("outputTokens");
  });

  it("asks for an output estimate once the speed is measured", () => {
    const block = buildFusionGuidance({ ...LIMITS, tokensPerSecond: 6.4 });
    expect(block).toContain("Set `outputTokens` (or `outputLines`)");
    expect(block).toContain("is flagged on its row");
    // The estimate line never refuses a task (the base block's "Tools that
    // change things are refused for you" is about the orchestrator).
    const estimateLine = block.split("\n").find((line) => line.includes("outputTokens"));
    expect(estimateLine).not.toContain("refused");
  });

  it("renders as before when the limits are absent", () => {
    expect(buildFusionGuidance(FACTS)).not.toContain("Each local worker gets");
    expect(buildFusionGuidance(NO_FUSION_MACHINE_FACTS)).toBe(FUSION_GUIDANCE);
  });

  it("stays inside the prefix budget with every fact known", () => {
    expect(
      buildFusionGuidance({ ...LIMITS, tokensPerSecond: 6.4 }).length,
    ).toBeLessThan(2400);
  });
});
