import type { ResolvedRunMode } from "./resolve-run-mode.js";

/**
 * The `/runmode status` line for Fusion's "local or cloud" rule
 * (ATO-2817, ATO-1591): whether it is on, where a moved task goes and
 * what moves one. `null` outside Fusion, where the rule never runs.
 *
 * The threshold is the rule's own (`tools/fusion/auto-place.ts`): a task
 * moves when its stated output, at the measured local speed and with the
 * workers sharing the GPU, would overrun its time limit; and only within
 * the turn's spend cap.
 *
 * Review round 1: a target with no model, or one whose model has no
 * known price, never moves a task (the dispatch keeps every task local
 * then), so the line says tasks stay local instead of "goes to".
 * `pricingKnown` answers for the target's model; absent, the price is
 * not checked.
 */
export function describeAutoPlace(
  rm: ResolvedRunMode,
  pricingKnown?: (providerId: string, model: string) => boolean,
): string | null {
  if (rm.effective !== "fusion") return null;
  const auto = rm.autoPlace;
  if (auto === undefined) return "Auto place: off";
  const target = auto.target;
  if (target !== null && target.model === null) {
    return `Auto place: on, but tasks stay local: ${target.providerId} has no model set (pick one in Manage › LLM)`;
  }
  if (target !== null && target.model !== null && pricingKnown !== undefined && !pricingKnown(target.providerId, target.model)) {
    return `Auto place: on, but tasks stay local: ${target.model} on ${target.providerId} has no known price, so its spend cannot be held to the turn cap`;
  }
  const where =
    target === null
      ? "no cloud model is set for it (/runmode autoplace on <provider>), so you are asked, or the task stays local with a warning"
      : `goes to ${target.providerId} (${target.model})`;
  const cap =
    rm.turnBudgetUsd === undefined
      ? "; no turn spend cap is set, so tasks stay local (llm.runMode.fusion.turnBudgetUsd)"
      : `, within the $${rm.turnBudgetUsd} turn spend cap`;
  return `Auto place: on. A task that would overrun its time limit at the measured local speed ${where}${cap}`;
}
