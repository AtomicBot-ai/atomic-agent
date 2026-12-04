import { getConfig, type AtomicAgentConfig } from "../../config/index.js";
import { resolveLlmConfig } from "../../llm/provider/index.js";
import type { PrivacyShieldCoverage } from "../runtime-contract.js";

/**
 * Whether Privacy Shield wraps the text sent to a provider entry
 * (ATO-2808, ATO-3029). The shield lives on the OpenAI-compatible wire
 * (`openai-privacy-shield.ts`), so every `OpenAiProvider` is covered,
 * GitHub Copilot sign-in included (`create-subscription-oauth-provider.ts`
 * builds it as one), and the ChatGPT sign-in masks its Responses body the
 * same way (`chatgpt-privacy-shield.ts`, ATO-3034). Not covered:
 *
 *  - `subscription-cli` (Claude Code, Codex CLI): the vendor's program
 *    owns the transport, reads files and runs commands itself, so a
 *    masked prompt would still not keep the data out of its cloud.
 *
 * One list for the main switch's coverage line and for the names status,
 * so the two can never disagree.
 */
export function isShieldedProviderEntry(entry: { kind: string }): boolean {
  return entry.kind !== "subscription-cli";
}

/**
 * Coverage of the active chat provider, read from config each time (the
 * provider can change between two reads of the Privacy tab). An active
 * id that names no entry reads as covered with `provider: null`: there
 * is nothing to warn about by name.
 */
export function privacyShieldCoverage(config: AtomicAgentConfig = getConfig()): PrivacyShieldCoverage {
  const llm = resolveLlmConfig(config);
  const active = llm.providers.find((p) => p.id === llm.activeTextProvider);
  if (active === undefined) return { shielded: true, provider: null, kind: null };
  return { shielded: isShieldedProviderEntry(active), provider: active.id, kind: active.kind };
}
