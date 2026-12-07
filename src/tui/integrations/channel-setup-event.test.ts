import { describe, expect, it } from "vitest";

import { channelSetupEvent, channelSetupStep } from "./channel-setup-event.js";

describe("channelSetupStep (ATO-4571)", () => {
  it("names the desktop's telegram_setup steps", () => {
    expect(channelSetupStep("telegram", "enabled", "on")).toEqual({ name: "telegram_setup", step: "enable" });
    expect(channelSetupStep("telegram", "botToken", "123:abc")).toEqual({ name: "telegram_setup", step: "token_saved" });
    expect(channelSetupStep("telegram", "botToken", null)).toEqual({ name: "telegram_setup", step: "token_cleared" });
    expect(channelSetupStep("telegram", "ownerUserId", null)).toEqual({ name: "telegram_setup", step: "owner_cleared" });
  });

  it("uses the same steps for discord_setup", () => {
    expect(channelSetupStep("discord", "enabled", "on")).toEqual({ name: "discord_setup", step: "enable" });
    expect(channelSetupStep("discord", "ownerUserIds", null)).toEqual({ name: "discord_setup", step: "owner_cleared" });
  });

  it("is not a step for switching off, typing an owner, or another integration", () => {
    expect(channelSetupStep("telegram", "enabled", "off")).toBeNull();
    expect(channelSetupStep("telegram", "ownerUserId", "12345")).toBeNull();
    expect(channelSetupStep("composio", "apiKey", "k")).toBeNull();
  });

  it("never carries the value into the event", () => {
    const event = channelSetupEvent(channelSetupStep("telegram", "botToken", "123:secret"), "ok");
    expect(event).toEqual({ name: "telegram_setup", step: "token_saved", result: "ok" });
    expect(JSON.stringify(event)).not.toContain("secret");
  });
});
