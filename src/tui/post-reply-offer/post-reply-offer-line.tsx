import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { DEFAULT_REPEAT_HOUR, describeRepeatSchedule } from "../../runtime/offers/index.js";
import { theme } from "../theme/theme.js";
import { POST_REPLY_OFFER_CHORDS } from "./post-reply-offer-key-bindings.js";
import type { PostReplyOfferPrompt } from "./post-reply-offer-state.js";

/** The question, with the cadence picked right now for a repeat. */
export function postReplyOfferQuestion(offer: PostReplyOfferPrompt): string {
  return offer.kind === "repeat_task" && offer.cadence !== undefined
    ? `Repeat this ${describeRepeatSchedule(offer.cadence, offer.hour ?? DEFAULT_REPEAT_HOUR)}?`
    : offer.question;
}

/** The keys, in the order the line reads. */
export function postReplyOfferKeys(offer: PostReplyOfferPrompt): string {
  const yes = offer.kind === "repeat_task" ? "schedule it" : "set up Telegram";
  return [
    `ctrl+${POST_REPLY_OFFER_CHORDS.accept} ${yes}`,
    ...(offer.cadence !== undefined ? ["←/→ days"] : []),
    ...(offer.hour !== undefined ? ["shift+←/→ hour"] : []),
    `ctrl+${POST_REPLY_OFFER_CHORDS.noThanks} no thanks`,
    "esc not now",
  ].join(" · ");
}

/**
 * ATO-4569 / ATO-4570: one quiet line above the composer after a good
 * answer. No border: it is a suggestion, not a question that blocks.
 * The composer stays live under it; the answers are chords.
 */
export function PostReplyOfferLine(props: { offer: PostReplyOfferPrompt }): ReactElement {
  const { offer } = props;
  return (
    <Box paddingX={1}>
      <Text wrap="truncate-end">
        <Text color={theme.colors.accent}>{postReplyOfferQuestion(offer)}</Text>
        <Text color={theme.colors.muted}>{`  ${postReplyOfferKeys(offer)}`}</Text>
      </Text>
    </Box>
  );
}
