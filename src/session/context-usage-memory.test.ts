import { describe, expect, it } from "vitest";

import { buildPrompt } from "../prompt/build-prompt.js";
import type { BuildPromptInput } from "../prompt/build-prompt-types.js";
import { userTurn } from "./conversation-turn.js";
import {
  LESSONS_SECTION_LABEL,
  PROCEDURES_SECTION_LABEL,
  contextUsageFromPrompt,
} from "./context-usage.js";
import { createEmptySessionState } from "./session-state.js";
import type { SessionState } from "./session-state.js";

/**
 * ATO-2775: the `### lessons` and `### procedures` blocks are sent and
 * deducted from the conversation budget, so they must also be counted in
 * `tokens.total` and shown as their own `/context` rows. Same class as
 * the project block (ATO-2452).
 */

const CAPS = { platform: "darwin", arch: "arm64", browserChannel: "chrome", workingDir: "/work",
  hasClipboard: false, hasWmctrl: false, hasNotifications: false } as const;

function input(over: Partial<SessionState> = {}, mode?: "cloud"): BuildPromptInput {
  const session = { ...createEmptySessionState({ id: "s", workingDir: "/work" }), ...over };
  session.turns = [userTurn("how do I publish the package?", 1)];
  return {
    session, toolDescriptors: [], skillCatalog: [], capabilities: { ...CAPS },
    ...(mode ? {
      modelMode: { mode, source: "provider" as const, providerId: "remote", modelId: "large" },
      contextWindow: 200000, profileWindowApplies: false, toolTransport: "native_tools" as const,
      suppressReasoningPrefill: true,
    } : {}),
  };
}

const LESSON = {
  id: 3, activation: "When publishing a package, bump the version first", tags: ["release"],
  workingDir: null, updatedAt: 1,
};
const PROCEDURE = {
  id: 4, activation: "How to cut a release: tag, build, upload", tags: ["release"],
  workingDir: null, updatedAt: 1,
};

describe("lessons and procedures in tokens.total and /context (ATO-2775)", () => {
  it("local: the lessons block is counted in total and gets its own row", () => {
    const plain = buildPrompt(input());
    expect(plain.tokens.lessons).toBeUndefined();
    const withLesson = buildPrompt(input({ recalledLessons: [LESSON] }));
    expect(withLesson.tokens.lessons).toBeGreaterThan(0);
    // Same session otherwise, so the whole difference is the block.
    expect(withLesson.tokens.total - plain.tokens.total).toBe(withLesson.tokens.lessons);
    expect(contextUsageFromPrompt(withLesson).sections).toContainEqual({
      label: LESSONS_SECTION_LABEL, tokens: withLesson.tokens.lessons,
    });
    expect(contextUsageFromPrompt(plain).sections.some((s) => s.label === LESSONS_SECTION_LABEL)).toBe(false);
  });

  it("local: the procedures block is counted in total and gets its own row", () => {
    const plain = buildPrompt(input());
    expect(plain.tokens.procedures).toBeUndefined();
    const withProcedure = buildPrompt(input({ recalledProcedures: [PROCEDURE] }));
    expect(withProcedure.tokens.procedures).toBeGreaterThan(0);
    expect(withProcedure.tokens.total - plain.tokens.total).toBe(withProcedure.tokens.procedures);
    expect(contextUsageFromPrompt(withProcedure).sections).toContainEqual({
      label: PROCEDURES_SECTION_LABEL, tokens: withProcedure.tokens.procedures,
    });
  });

  it("cloud: lessons and procedures are reported on tokens and as rows", () => {
    const prompt = buildPrompt(input({ recalledLessons: [LESSON], recalledProcedures: [PROCEDURE] }, "cloud"));
    expect(prompt.tokens.lessons).toBeGreaterThan(0);
    expect(prompt.tokens.procedures).toBeGreaterThan(0);
    const rows = contextUsageFromPrompt(prompt).sections;
    expect(rows).toContainEqual({ label: LESSONS_SECTION_LABEL, tokens: prompt.tokens.lessons });
    expect(rows).toContainEqual({ label: PROCEDURES_SECTION_LABEL, tokens: prompt.tokens.procedures });
    const plain = buildPrompt(input({}, "cloud"));
    expect(plain.tokens.lessons).toBeUndefined();
    expect(plain.tokens.procedures).toBeUndefined();
  });
});
