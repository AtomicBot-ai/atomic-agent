import { describeAutoPlace, type ResolvedRunMode } from "../../llm/run-mode/index.js";
import { setFusionAutoPlaceInConfig } from "../persist-fusion-auto-place.js";
import { autoPlaceTargetPriced } from "./auto-place-pricing.js";
import type { TuiAction } from "../tui-action.js";

export interface AutoPlaceCommandDeps {
  readonly bus: { emit(action: TuiAction): void };
  /** Re-mirror the run mode on the panel after the write. */
  refresh(): void;
  /** The run mode as the config now resolves it. */
  current(): ResolvedRunMode;
  /** Whether the target's model has a known price; defaults to the live config. */
  pricingKnown?: (providerId: string, model: string) => boolean;
}

/**
 * `/runmode autoplace on [provider] | off` (ATO-2817): write the switch,
 * re-mirror, and say in one line what it now does (`describeAutoPlace`,
 * the `/runmode status` line). A provider that is not configured is
 * refused and nothing is written.
 */
export function applyAutoPlaceCommand(
  deps: AutoPlaceCommandDeps,
  on: boolean,
  providerId?: string,
): void {
  try {
    setFusionAutoPlaceInConfig(on, providerId);
  } catch (err) {
    const line = err instanceof Error ? err.message : String(err);
    deps.bus.emit({ type: "composer_notice", text: line });
    deps.bus.emit({ type: "runtime_info", line: `run mode: ${line}` });
    return;
  }
  deps.refresh();
  const rm = deps.current();
  // Outside Fusion the rule never runs; the switch is still kept for when it does.
  const line =
    describeAutoPlace({ ...rm, effective: "fusion" }, deps.pricingKnown ?? autoPlaceTargetPriced) ??
    (on ? "Auto place: on" : "Auto place: off");
  deps.bus.emit({
    type: "runtime_info",
    line: rm.effective === "fusion" ? line : `${line} (applies in Fusion)`,
  });
}
