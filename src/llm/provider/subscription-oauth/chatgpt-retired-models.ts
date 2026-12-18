/**
 * ChatGPT sign-in models Codex has retired, and the model Codex moves an
 * existing thread to (ATO-4188). Codex changelog 2026-12-02, "Retiring
 * GPT-5.6 Sol and Terra in Codex": both left the picker on 02.12 and old
 * threads switch on their own on 23.12, Sol to GPT-6.2 Sol and Terra to
 * GPT-6.1 Terra. A ChatGPT entry that saved one of them is sent to the
 * same successor, so a turn does not fail on a model the backend no
 * longer serves; the entry itself is left as written.
 *
 * Add a row when Codex retires another model, with the changelog date.
 */
export const CHATGPT_RETIRED_MODELS: Readonly<Record<string, string>> = {
  "gpt-5.6-sol": "gpt-6.2-sol",
  "gpt-5.6-terra": "gpt-6.1-terra",
};

export interface ChatgptModelChoice {
  /** The model the request will name. */
  model: string;
  /** The saved model it replaces, when that one is retired. */
  retired?: string;
}

/** The model to send for a saved one, and which retired model it replaced. */
export function chatgptModelFor(saved: string): ChatgptModelChoice {
  const successor = CHATGPT_RETIRED_MODELS[saved.trim().toLowerCase()];
  return successor === undefined ? { model: saved } : { model: successor, retired: saved };
}

/** The one-line notice for a replaced model. */
export function retiredChatgptModelNotice(entryId: string, choice: ChatgptModelChoice): string | null {
  if (choice.retired === undefined) return null;
  return `ChatGPT retired ${choice.retired}; provider "${entryId}" uses ${choice.model} instead, as Codex does. Pick another model to change it.`;
}
