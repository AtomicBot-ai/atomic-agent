import { describe, expect, it } from "vitest";

import { TurnPrimaryPins } from "./turn-primary-pins.js";

function rig() {
  const state = { active: "cloud-a", model: "model-a1" as string | null };
  const frozen: Array<[string, string | null]> = [];
  const holds: string[] = [];
  const releases: string[] = [];
  const pins = new TurnPrimaryPins({
    registry: {
      holdForTurn: (id) => {
        holds.push(id);
        return () => releases.push(id);
      },
      get activeTextProviderId() {
        return state.active;
      },
    },
    chain: { freezeTurnPrimary: (key, id) => frozen.push([key, id]) },
    liveChatModel: () => state.model,
  });
  return { state, frozen, holds, releases, pins };
}

describe("TurnPrimaryPins (ATO-3920)", () => {
  it("freezes the session's chain and holds the provider for the turn, and undoes both once", () => {
    const r = rig();
    const end = r.pins.begin("s1", { providerId: "cloud-a", chatModel: "model-a1" });
    expect(r.frozen).toEqual([["s1", "cloud-a"]]);
    expect(r.holds).toEqual(["cloud-a"]);

    end();
    end();
    expect(r.frozen).toEqual([["s1", "cloud-a"], ["s1", null]]);
    expect(r.releases).toEqual(["cloud-a"]);
    expect(r.pins.get("s1")).toBeUndefined();
  });

  it("answers the diverged provider only once the active one moved", () => {
    const r = rig();
    r.pins.begin("s1", { providerId: "cloud-a", chatModel: "model-a1" });
    expect(r.pins.divergedProviderFor("s1")).toBeUndefined();
    r.state.active = "cloud-b";
    expect(r.pins.divergedProviderFor("s1")).toBe("cloud-a");
    expect(r.pins.divergedProviderFor("s2")).toBeUndefined();
    expect(r.pins.divergedProviderFor(undefined)).toBeUndefined();
  });

  it("answers the turn's model only for its provider and only once the live model moved", () => {
    const r = rig();
    r.pins.begin("s1", { providerId: "cloud-a", chatModel: "model-a1" });
    expect(r.pins.divergedModelFor("s1", "cloud-a")).toBeUndefined();
    r.state.model = "model-a2";
    expect(r.pins.divergedModelFor("s1", "cloud-a")).toBe("model-a1");
    expect(r.pins.divergedModelFor("s1", "cloud-b")).toBeUndefined();
  });

  it("does not let an older turn's end unpin a newer turn of the same session", () => {
    const r = rig();
    const endOld = r.pins.begin("s1", { providerId: "cloud-a", chatModel: null });
    r.pins.begin("s1", { providerId: "cloud-b", chatModel: null });
    endOld();
    expect(r.pins.get("s1")?.providerId).toBe("cloud-b");
    expect(r.frozen.at(-1)).toEqual(["s1", "cloud-b"]);
  });
});
