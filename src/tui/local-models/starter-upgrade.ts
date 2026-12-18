/**
 * ATO-1045 / ATO-4567 — the terminal's no-key path, second half.
 *
 * The first chat answers on the 1.3 GB starter model (ATO-4564 fetches it
 * by itself). When it lands, the best model for this machine is named
 * (`startModelUpgrade` in dry-run, ATO-1043: GPU memory and free disk in
 * view). Same steps as the desktop's upgrade strip (`desktop/main/
 * upgrade-model.ts`, ATO-1044): ask before downloading, with the size
 * (ATO-1475: never a multi-GB download nobody asked for; "not now" is
 * remembered across launches), download in the background while chats
 * keep running on the starter, then ask "switch now / later". The switch
 * is the person's answer, never silent.
 *
 * This file decides and words it; `starter-upgrade-offer.ts` runs it.
 */

import { STARTER_LOCAL_MODEL_ID, type LocalModelDef } from "../../local-llm/index.js";
import { startModelUpgrade, type StartedUpgrade } from "../../local-llm/model-upgrade-runner.js";

/** What to offer after the starter landed. */
export type StarterUpgradePlan =
  /** Not on disk: ask before downloading. */
  | { kind: "ask"; model: LocalModelDef }
  /** Already on disk: offer the switch. */
  | { kind: "offer"; model: LocalModelDef }
  | null;

export interface StarterUpgradeDeps {
  /** Decides only: the default runs `startModelUpgrade` with `dryRun`. */
  start?: () => Promise<StartedUpgrade>;
}

/**
 * What to offer after `landed` became the active model, or null: not the
 * starter, nothing better, the person said "not now" to this model, or
 * the probe failed (never a reason to break the landing that called it).
 */
export async function planStarterUpgrade(
  landed: Pick<LocalModelDef, "id">,
  declinedId: string | null,
  deps: StarterUpgradeDeps = {},
): Promise<StarterUpgradePlan> {
  if (landed.id !== STARTER_LOCAL_MODEL_ID) return null;
  let started: StartedUpgrade;
  try {
    started = await (deps.start ?? (() => startModelUpgrade({ dryRun: true })))();
  } catch {
    return null;
  }
  const d = started.snapshot.decision;
  if (d.action === "switch") return { kind: "offer", model: d.model };
  if (d.action === "download" && d.model.id !== declinedId) return { kind: "ask", model: d.model };
  return null;
}

/** "Gemma 4 26B" out of "Gemma 4 26B GGUF", as the desktop's `upgradeName`. */
export function upgradeName(model: Pick<LocalModelDef, "name">): string {
  return model.name.replace(/\s+GGUF$/i, "");
}

export const UPGRADE_COMMAND = "/model upgrade";

export function askLine(model: LocalModelDef): string {
  return (
    `${upgradeName(model)} answers better on this computer. It is a ${model.sizeLabel} download; ` +
    "chats keep running on the small model meanwhile. " +
    `${UPGRADE_COMMAND} download gets it in the background, ${UPGRADE_COMMAND} not-now hides this.`
  );
}

export function downloadingLine(model: LocalModelDef): string {
  return `Getting ${upgradeName(model)} in the background (${model.sizeLabel}). Chats keep running on the small model; it asks before switching.`;
}

export function readyLine(model: LocalModelDef): string {
  return (
    `${upgradeName(model)} is ready. It answers better than the small model. ` +
    `${UPGRADE_COMMAND} switch switches now, ${UPGRADE_COMMAND} later keeps the small model.`
  );
}

export function switchingLine(model: LocalModelDef): string {
  return `Switching to ${upgradeName(model)}…`;
}

export function laterLine(model: LocalModelDef): string {
  return `Staying on the small model. /model use ${model.id} switches to ${upgradeName(model)} any time.`;
}

export function notNowLine(model: LocalModelDef): string {
  return `Not downloading ${upgradeName(model)}, and not asking again. /model pull ${model.id} gets it any time.`;
}

export function failedLine(model: LocalModelDef): string {
  return `Could not download ${upgradeName(model)}. The small model keeps working; ${UPGRADE_COMMAND} download tries again.`;
}

export const NOTHING_OFFERED_LINE = "No bigger model is on offer right now.";
