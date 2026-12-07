import { describe, expect, it } from "vitest";

import { STARTER_LOCAL_MODEL_ID } from "../../local-llm/index.js";
import {
  decideStarterAutostart,
  starterDownloadingLine,
  type StarterAutostartInputs,
} from "./starter-autostart.js";

const fresh = (over: Partial<StarterAutostartInputs> = {}): StarterAutostartInputs => ({
  onboarding: { needed: true, reason: "fresh_install" },
  onboardingRequested: false,
  setupSkipped: false,
  downloadedChatModels: [],
  catalogIds: [STARTER_LOCAL_MODEL_ID, "gemma-4-e4b"],
  ...over,
});

describe("decideStarterAutostart (ATO-4564)", () => {
  it("fetches the starter model on a launch with nothing to answer on", () => {
    expect(decideStarterAutostart(fresh())).toEqual({ fetch: true, modelId: STARTER_LOCAL_MODEL_ID });
  });

  it("leaves an install with a backend alone (cloud key, picked model, own server, finished setup)", () => {
    for (const reason of ["backend_configured", "completed", "skipped"] as const) {
      expect(decideStarterAutostart(fresh({ onboarding: { needed: false, reason } }))).toEqual({
        fetch: false,
        why: "onboarded",
      });
    }
  });

  it("keeps --onboarding and the setup-skip flag meaning what they say", () => {
    expect(decideStarterAutostart(fresh({ onboardingRequested: true }))).toEqual({ fetch: false, why: "requested" });
    expect(decideStarterAutostart(fresh({ setupSkipped: true }))).toEqual({ fetch: false, why: "skipped" });
  });

  it("fetches nothing when a chat model is already on disk", () => {
    expect(decideStarterAutostart(fresh({ downloadedChatModels: ["gemma-4-e4b"] }))).toEqual({
      fetch: false,
      why: "has_model",
    });
  });

  it("fetches nothing from a catalog without the starter", () => {
    expect(decideStarterAutostart(fresh({ catalogIds: ["gemma-4-e4b"] }))).toEqual({
      fetch: false,
      why: "not_in_catalog",
    });
  });

  it("says the size and the way out in one line", () => {
    expect(starterDownloadingLine("1.3 GB")).toBe("Downloading the starter model (1.3 GB). esc to pick another.");
  });
});
