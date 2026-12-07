/** The bits of the runtime's channels the offers read. */
export interface OfferChannels {
  telegramChannel: { hasToken(): boolean; getOwnerUserId(): number | null } | null;
  discordChannel: { getOwnerUserIds(): readonly string[] } | null;
}

/** A Telegram bot with a paired owner: a repeat task can report there. */
export function isTelegramPaired(channels: OfferChannels): boolean {
  const channel = channels.telegramChannel;
  return channel !== null && channel.hasToken() && channel.getOwnerUserId() !== null;
}

/** Telegram or Discord has a paired owner: no "connect" offer then. */
export function isAnyChannelPaired(channels: OfferChannels): boolean {
  return isTelegramPaired(channels) || (channels.discordChannel?.getOwnerUserIds().length ?? 0) > 0;
}
