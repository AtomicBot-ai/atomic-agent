/**
 * `message_sent`'s `error_category` (ATO-4753): on a failed turn, the
 * failure class from the runtime's taxonomy (`LlmFailureCategory`,
 * `src/llm/reliability/failure-category.ts`). Same property name and the
 * same list as the desktop's `chat_turn_ui.error_category`
 * (`desktop/main/analytics/catalog-values.ts` `ERROR_CATEGORIES`), so one
 * breakdown reads both surfaces.
 *
 * A fixed word only, never the error's text. A value outside the list
 * sends nothing.
 */
export const MESSAGE_ERROR_CATEGORIES = [
  "transport",
  "grammar",
  "model",
  "tool",
  "cancelled",
] as const;
export type MessageErrorCategory = (typeof MESSAGE_ERROR_CATEGORIES)[number];

function isMessageErrorCategory(value: unknown): value is MessageErrorCategory {
  return (
    typeof value === "string" &&
    (MESSAGE_ERROR_CATEGORIES as readonly string[]).includes(value)
  );
}

/**
 * The `error_category` property of a `message_sent`: present only when
 * the turn's outcome is `failed` and the category is on the list.
 */
export function messageErrorCategoryProps(
  outcome: string | undefined,
  category: unknown,
): { error_category?: MessageErrorCategory } {
  if (outcome !== "failed" || !isMessageErrorCategory(category)) return {};
  return { error_category: category };
}
