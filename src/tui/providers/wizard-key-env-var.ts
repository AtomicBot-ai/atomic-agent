/**
 * Which `.env` variable a wizard save writes the key under, and the entry
 * it is computed from. One place for both the save and the key gate
 * (G3-2172-1): the gate reads a typed reference before the save, and a
 * bare `cmd://` asks the helper for the variable's own name, so the gate
 * has to read under exactly the name the save writes. Otherwise this
 * session would keep a value read for one name while the next start reads
 * the other.
 */

import { getConfig } from "../../config/index.js";
import type { UserLlmProviderEntry } from "../../config/llm-config.js";
import { isOtherComputerOnNetworkUrl } from "../../llm/provider/openai/network-server-address.js";
import { registerBuiltInCliAdapters, resolveCliAdapter } from "../../llm/provider/subscription-cli/index.js";
import { findProviderPreset } from "./provider-presets.js";
import {
  AIMLAPI_DEFAULT_CHAT_MODEL,
  GEMINI_DEFAULT_CHAT_MODEL,
  LOCAL_EMBEDDING_CHOICE_ID,
  OPENROUTER_DEFAULT_CHAT_MODEL,
} from "./providers-model-options.js";
import { buildProviderEntryFromWizard, type BuiltWizardProvider } from "./providers-wizard-build-entry.js";
import {
  subscriptionCliForWizardKind,
  type ProvidersWizardKind,
  type ProvidersWizardState,
} from "./providers-wizard-state.js";
import { envHintForWizard } from "./providers-wizard-target.js";

function defaultChatModelForKind(kind: ProvidersWizardKind): string {
  const cli = subscriptionCliForWizardKind(kind);
  if (cli) {
    registerBuiltInCliAdapters();
    return resolveCliAdapter(cli).defaultChatModel;
  }
  if (kind === "aimlapi") return AIMLAPI_DEFAULT_CHAT_MODEL;
  if (kind === "gemini") return GEMINI_DEFAULT_CHAT_MODEL;
  return OPENROUTER_DEFAULT_CHAT_MODEL;
}

/** `.env` variable for the key of a server on another computer: `custom-192-168-1-20-8080` -> `ATOMIC_AGENT_KEY_CUSTOM_192_168_1_20_8080`. */
export function networkComputerKeyEnvVar(providerId: string): string {
  return `ATOMIC_AGENT_KEY_${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

export interface WizardSaveEntry {
  readonly built: BuiltWizardProvider;
  /** The configured entry with the same id, when there is one. */
  readonly existing: UserLlmProviderEntry | undefined;
  /**
   * ATO-1066: a server on another computer on this network never reads
   * the shared compat variables (they usually hold a real cloud key), so
   * a key typed for it lives under a variable of its own.
   */
  readonly networkKeyEnvVar: string | undefined;
}

/** The entry a save of `wizard` produces, before any key handling. */
export function buildWizardSaveEntry(
  wizard: ProvidersWizardState & { kind: ProvidersWizardKind },
  providers: readonly UserLlmProviderEntry[] = getConfig().llm?.providers ?? [],
): WizardSaveEntry {
  const kind = wizard.kind;
  const built = buildProviderEntryFromWizard({
    kind,
    presetId: wizard.presetId,
    existingProviderId: wizard.mode === "configure" ? wizard.providerId : null,
    takenProviderIds: providers.map((provider) => provider.id),
    chatModelId: wizard.selectedChatModelId ?? defaultChatModelForKind(kind),
    embeddingChoiceId: wizard.selectedEmbeddingChoiceId ?? LOCAL_EMBEDDING_CHOICE_ID,
    baseUrl: wizard.baseUrlLine,
    customChatModel: wizard.chatModelLine,
    customEmbeddingModel: wizard.embeddingModelLine,
  });
  const existing = providers.find((provider) => provider.id === built.entry.id);
  const preset = wizard.presetId ? findProviderPreset(wizard.presetId) : undefined;
  const networkKeyEnvVar =
    !preset && built.entry.kind === "openai-compatible" && isOtherComputerOnNetworkUrl(built.entry.baseUrl)
      ? (existing?.apiKeyEnvVar ?? networkComputerKeyEnvVar(built.entry.id))
      : undefined;
  return { built, existing, networkKeyEnvVar };
}

/**
 * The variable a save of `wizard` writes a typed key under: the preset's
 * own, the another-computer one, else the kind's shared variable.
 * `"API_KEY"` when the wizard names none (a CLI-backed provider).
 */
export function wizardKeyEnvVar(
  wizard: ProvidersWizardState,
  providers?: readonly UserLlmProviderEntry[],
): string {
  const fallback = envHintForWizard(wizard) || "API_KEY";
  if (!wizard.kind) return fallback;
  try {
    const kind = wizard.kind;
    const { networkKeyEnvVar } = buildWizardSaveEntry({ ...wizard, kind }, providers);
    return networkKeyEnvVar ?? fallback;
  } catch {
    // The save will refuse the same input with its own message.
    return fallback;
  }
}
