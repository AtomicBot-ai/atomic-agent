/**
 * ATO-4567: the one line above the composer that asks about the bigger
 * model after the starter (Nadya 07.12.2026: answered with keys, the
 * `/model upgrade` commands stay as the fallback). Same look and chords as
 * the post-reply offer line (ATO-4569/4570): ctrl+y yes, Esc later,
 * ctrl+d don't ask again.
 */

export interface ModelUpgradePrompt {
  /** `ask`: download it? `ready`: it is on disk, switch to it? */
  phase: "ask" | "ready";
  /** Display name, e.g. "Gemma 4 26B-A4B QAT". */
  name: string;
  sizeLabel: string;
}

/** How the line was answered. `never` exists only on the download question. */
export type ModelUpgradeAnswer = "yes" | "later" | "never";

export const MODEL_UPGRADE_CHORDS = { yes: "y", never: "d" } as const;

/** The line's text: the question, then its keys. */
export function modelUpgradeQuestion(prompt: ModelUpgradePrompt): string {
  return prompt.phase === "ask"
    ? `Download ${prompt.name} (${prompt.sizeLabel})?`
    : `Switch to ${prompt.name} now?`;
}

export function modelUpgradeKeys(prompt: ModelUpgradePrompt): string {
  return prompt.phase === "ask"
    ? `ctrl+${MODEL_UPGRADE_CHORDS.yes} yes · Esc later · ctrl+${MODEL_UPGRADE_CHORDS.never} don't ask again`
    : `ctrl+${MODEL_UPGRADE_CHORDS.yes} switch · Esc later`;
}
