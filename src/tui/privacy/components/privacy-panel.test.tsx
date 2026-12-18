import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";

import { PrivacyPanel } from "./privacy-panel.js";
import type { PrivacyPanelState } from "../privacy-panel-state.js";

function panelState(
  overrides: Partial<PrivacyPanelState> = {},
): PrivacyPanelState {
  return {
    analyticsEnabled: true,
    busy: false,
    message: null,
    lastError: null,
    sessionGrants: { categories: [], shapes: [] },
    offline: { supported: false, enabled: false, egress: null },
    shield: { supported: false, enabled: false, masked: null, sessionMasked: null, uncovered: null },
    ...overrides,
  };
}

/** Ink wraps long copy at the terminal width; collapse whitespace so
 * assertions match the sentence, not the accidental line breaks. */
function flat(frame: string | undefined): string {
  return (frame ?? "").replace(/\s+/g, " ");
}

function renderFlat(overrides: Partial<PrivacyPanelState> = {}): string {
  return flat(
    render(<PrivacyPanel panel={panelState(overrides)} />).lastFrame(),
  );
}

describe("PrivacyPanel", () => {
  it("no longer renders an approvals section or ladder hotkeys", () => {
    // The approval stance is the coding-mode control in the composer;
    // this tab keeps only analytics + the read-only session grants.
    const frame = renderFlat();
    expect(frame).not.toContain("Approvals");
    expect(frame).not.toContain("approval level");
    expect(frame).not.toContain("1-5: set approval level");
  });

  it("lists active session grants, and says none when there are none", () => {
    // Default fixture has no grants → the read-only section says so.
    const empty = renderFlat();
    expect(empty).toContain("Session grants");
    expect(empty).toContain("none active");

    const withGrants = renderFlat({
      sessionGrants: { categories: ["shell", "http"], shapes: ["git"] },
    });
    expect(withGrants).toContain("shell command");
    expect(withGrants).toContain("HTTP request");
    expect(withGrants).toContain("git");
    expect(withGrants).toContain("never persisted");
  });

  it("keeps the analytics row and its hotkey hints", () => {
    const frame = renderFlat({ analyticsEnabled: false });
    expect(frame).toContain("anonymous usage");
    expect(frame).toContain("a: analytics on");
    expect(frame).toContain("r: refresh");
  });

  it("says offline mode is not available when the agent has no kill switch", () => {
    const frame = renderFlat();
    expect(frame).toContain("Offline mode");
    expect(frame).toContain("not available in this agent build");
    expect(frame).not.toContain("o: offline");
    expect(frame).not.toContain("sent out");
  });

  it("shows the agent's own counter, not a fixed zero", () => {
    const since = "2026-11-12T10:00:00.000Z";
    const frame = renderFlat({
      offline: {
        supported: true,
        enabled: false,
        egress: { bytesOut: 2048, requestsOut: 3, requestsBlocked: 0, since },
      },
    });
    expect(frame).toContain("offline mode off");
    expect(frame).toContain("2 KB sent out since");
    expect(frame).not.toContain("0 bytes");
    expect(frame).toContain("o: offline on");

    const on = renderFlat({
      offline: {
        supported: true,
        enabled: true,
        egress: { bytesOut: 0, requestsOut: 0, requestsBlocked: 4, since },
      },
    });
    expect(on).toContain("offline mode on");
    expect(on).toContain("0 bytes sent out since");
    expect(on).toContain("4 requests blocked");
    expect(on).toContain("o: offline off");
  });

  it("says so when the agent gave no readable counter", () => {
    const frame = renderFlat({
      offline: { supported: true, enabled: true, egress: null },
    });
    expect(frame).toContain("could not read the outbound counter");
    expect(frame).not.toContain("sent out since");
  });

  it("shows Privacy Shield on/off with the agent's masked counter (ATO-1082)", () => {
    const off = renderFlat({
      shield: { supported: true, enabled: false, masked: 0, sessionMasked: null, uncovered: null },
    });
    expect(off).toContain("Privacy Shield");
    expect(off).toContain("privacy shield off");
    expect(off).toContain("masked 0 values since the agent started");
    expect(off).toContain("m: shield on");

    const on = renderFlat({
      shield: { supported: true, enabled: true, masked: 5, sessionMasked: null, uncovered: null },
    });
    expect(on).toContain("privacy shield on");
    expect(on).toContain("masked 5 values since the agent started");
    expect(on).toContain("m: shield off");
    expect(on).not.toContain("does not cover");
  });

  it("warns under the switch when the active provider is not covered (ATO-2808)", () => {
    const frame = renderFlat({
      shield: { supported: true, enabled: true, masked: 0, sessionMasked: null, uncovered: "codex-cli" },
    });
    expect(frame).toContain("Privacy Shield does not cover codex-cli. Messages to it go as written.");
  });

  it("warns under the switch when a fallback link is not covered, only with the shield on (ATO-3947)", () => {
    const shield = {
      supported: true,
      masked: 0,
      sessionMasked: null,
      uncovered: null,
      uncoveredFallbacks: { active: "openrouter", links: ["claude-code"] },
    };
    const line =
      "Privacy Shield does not cover claude-code (fallback). If openrouter fails, messages go to it unmasked.";
    expect(renderFlat({ shield: { ...shield, enabled: true } })).toContain(line);
    expect(renderFlat({ shield: { ...shield, enabled: false } })).not.toContain("does not cover");
  });

  it("says Privacy Shield is not available without the agent's control", () => {
    const frame = renderFlat();
    expect(frame).toContain("Privacy Shield");
    expect(frame).not.toContain("m: shield");
  });

  it("draws the names row with its model hint, and the n key (ATO-2527)", () => {
    const shield = { supported: true, enabled: true, masked: 0, sessionMasked: null, uncovered: null };
    const missing = renderFlat({ shield: { ...shield, names: { enabled: true, state: "no-local-model", model: null } } });
    expect(missing).toContain("names, addresses, organisations on");
    expect(missing).toContain("None is set up, so only emails, phone numbers, cards and keys are hidden.");
    expect(missing).toContain("n: names off");
    const ready = renderFlat({ shield: { ...shield, names: { enabled: false, state: "off", model: "qwen3-4b (lmstudio)" } } });
    expect(ready).toContain("names, addresses, organisations off");
    expect(ready).toContain("When on, qwen3-4b (lmstudio) on this computer finds them");
    expect(ready).toContain("n: names on");
    expect(renderFlat({ shield })).not.toContain("n: names");
  });
});
