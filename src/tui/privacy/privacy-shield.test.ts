import { describe, expect, it } from "vitest";

import {
  readPrivacyShieldControl,
  shieldCounterLine,
  shieldUncoveredLine,
  snapshotPrivacyShield,
  type PrivacyShieldControl,
} from "./privacy-shield.js";

function control(over: Partial<PrivacyShieldControl> = {}): PrivacyShieldControl {
  return {
    isEnabled: () => true,
    setEnabled: async () => {},
    stats: (sessionId) => ({ masked: 7, sessions: 2, ...(sessionId ? { session: { masked: 3 } } : {}) }),
    ...over,
  };
}

describe("Privacy Shield in the Privacy tab (ATO-1082)", () => {
  it("reads the runtime's control structurally", () => {
    expect(readPrivacyShieldControl(null)).toBeNull();
    expect(readPrivacyShieldControl({})).toBeNull();
    expect(readPrivacyShieldControl({ privacyShield: { isEnabled: () => true } })).toBeNull();
    const c = control();
    expect(readPrivacyShieldControl({ privacyShield: c })).toBe(c);
  });

  it("snapshots on/off and the counters, never throwing", () => {
    expect(snapshotPrivacyShield(null)).toEqual({
      supported: false,
      enabled: false,
      masked: null,
      sessionMasked: null,
      uncovered: null,
    });
    expect(snapshotPrivacyShield(control(), "s1")).toEqual({
      supported: true,
      enabled: true,
      masked: 7,
      sessionMasked: 3,
      uncovered: null,
    });
    const broken = control({
      isEnabled: () => {
        throw new Error("x");
      },
      stats: () => {
        throw new Error("y");
      },
    });
    expect(snapshotPrivacyShield(broken)).toEqual({
      supported: true,
      enabled: false,
      masked: null,
      sessionMasked: null,
      uncovered: null,
    });
  });

  it("words the counter line", () => {
    expect(shieldCounterLine(snapshotPrivacyShield(control(), "s1"))).toBe(
      "masked 3 values in this chat · 7 since the agent started",
    );
    expect(shieldCounterLine(snapshotPrivacyShield(control()))).toBe("masked 7 values since the agent started");
    expect(
      shieldCounterLine({ supported: true, enabled: true, masked: 1, sessionMasked: null, uncovered: null }),
    ).toBe("masked 1 value since the agent started");
    expect(shieldCounterLine({ supported: true, enabled: true, masked: null, sessionMasked: null, uncovered: null })).toBeNull();
  });

  it("names a provider Privacy Shield does not cover, and only that (ATO-2808)", () => {
    const cli = control({ coverage: () => ({ shielded: false, provider: "claude-code" }) });
    const snap = snapshotPrivacyShield(cli);
    expect(snap.uncovered).toBe("claude-code");
    expect(shieldUncoveredLine(snap)).toBe(
      "Privacy Shield does not cover claude-code. Messages to it go as written.",
    );
    // Off: nothing is promised, so nothing to warn about.
    expect(shieldUncoveredLine({ ...snap, enabled: false })).toBeNull();
    // Covered, no coverage (older agent), or a throwing coverage: no warning.
    expect(snapshotPrivacyShield(control({ coverage: () => ({ shielded: true, provider: "openai" }) })).uncovered).toBeNull();
    expect(snapshotPrivacyShield(control()).uncovered).toBeNull();
    const throwing = control({
      coverage: () => {
        throw new Error("boom");
      },
    });
    expect(snapshotPrivacyShield(throwing).uncovered).toBeNull();
  });

  it("names a fallback link Privacy Shield does not cover behind a covered provider (ATO-3947)", () => {
    const gap = control({
      coverage: () => ({ shielded: false, provider: "openrouter", uncovered: ["claude-code"] }),
    });
    const snap = snapshotPrivacyShield(gap);
    expect(snap.uncovered).toBeNull();
    expect(shieldUncoveredLine(snap)).toBe(
      "Privacy Shield does not cover claude-code (fallback). If openrouter fails, messages go to it unmasked.",
    );
    // Off: nothing is promised, so nothing to warn about.
    expect(shieldUncoveredLine({ ...snap, enabled: false })).toBeNull();
    const two = control({
      coverage: () => ({ shielded: false, provider: "openrouter", uncovered: ["claude-code", "codex-cli"] }),
    });
    expect(shieldUncoveredLine(snapshotPrivacyShield(two))).toBe(
      "Privacy Shield does not cover claude-code, codex-cli (fallbacks). If openrouter fails, messages go to them unmasked.",
    );
    // The active provider itself uncovered keeps its own line.
    const cli = control({
      coverage: () => ({ shielded: false, provider: "claude-code", uncovered: ["claude-code", "codex-cli"] }),
    });
    expect(shieldUncoveredLine(snapshotPrivacyShield(cli))).toBe(
      "Privacy Shield does not cover claude-code. Messages to it go as written.",
    );
    const covered = control({ coverage: () => ({ shielded: true, provider: "openrouter", uncovered: [] }) });
    expect(shieldUncoveredLine(snapshotPrivacyShield(covered))).toBeNull();
  });
});
