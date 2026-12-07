import { getConfig } from "../../config/index.js";
import { resolveLlmConfig } from "../../llm/provider/registry/index.js";
import { resolveModelPricingFor } from "../../runtime/resolve-model-pricing.js";

/**
 * Whether the auto-place target's model has a known price (review round 1,
 * ATO-2817): the fan-out keeps every task local when it has none, so the
 * status line must not say tasks go there. Read from the live config with
 * the resolver the fan-out prices workers with.
 */
export function autoPlaceTargetPriced(providerId: string, model: string): boolean {
  return resolveModelPricingFor(resolveLlmConfig(getConfig()), model, providerId)?.pricing !== undefined;
}
