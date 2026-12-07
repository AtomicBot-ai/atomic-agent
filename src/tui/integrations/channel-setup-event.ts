import type { ChannelSetupStep, TerminalProductEvent } from "../../analytics/index.js";

/**
 * The `telegram_setup` / `discord_setup` step a hub field change is
 * (ATO-4571), in the desktop's words: switching the channel on, saving or
 * clearing the bot token, clearing the owner. Any other change (switching
 * off, typing an owner id) is not a setup step and returns `null`, as on
 * the desktop. Never the token or the id: only the step.
 */
export function channelSetupStep(
  integrationId: string,
  fieldKey: string,
  value: string | null,
): { name: "telegram_setup" | "discord_setup"; step: ChannelSetupStep } | null {
  if (integrationId !== "telegram" && integrationId !== "discord") return null;
  const name = integrationId === "telegram" ? "telegram_setup" : "discord_setup";
  if (fieldKey === "enabled") return value === "on" ? { name, step: "enable" } : null;
  if (fieldKey === "botToken") return { name, step: value === null ? "token_cleared" : "token_saved" };
  if ((fieldKey === "ownerUserId" || fieldKey === "ownerUserIds") && value === null) {
    return { name, step: "owner_cleared" };
  }
  return null;
}

/** The event for a step that ended `ok` or `error`. */
export function channelSetupEvent(
  step: ReturnType<typeof channelSetupStep>,
  result: "ok" | "error",
): TerminalProductEvent | null {
  return step === null ? null : { ...step, result };
}
