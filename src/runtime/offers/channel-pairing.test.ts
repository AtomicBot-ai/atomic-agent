import { describe, expect, it } from "vitest";

import { isAnyChannelPaired, isTelegramPaired } from "./channel-pairing.js";

const telegram = (token: boolean, owner: number | null) => ({ hasToken: () => token, getOwnerUserId: () => owner });
const discord = (owners: string[]) => ({ getOwnerUserIds: () => owners });

describe("offer channel pairing", () => {
  it("needs a token and an owner for Telegram", () => {
    expect(isTelegramPaired({ telegramChannel: telegram(true, 7), discordChannel: null })).toBe(true);
    expect(isTelegramPaired({ telegramChannel: telegram(false, 7), discordChannel: null })).toBe(false);
    expect(isTelegramPaired({ telegramChannel: telegram(true, null), discordChannel: null })).toBe(false);
    expect(isTelegramPaired({ telegramChannel: null, discordChannel: null })).toBe(false);
  });

  it("counts a Discord owner as connected", () => {
    expect(isAnyChannelPaired({ telegramChannel: null, discordChannel: discord(["1"]) })).toBe(true);
    expect(isAnyChannelPaired({ telegramChannel: telegram(true, null), discordChannel: discord([]) })).toBe(false);
  });
});
