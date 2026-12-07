import { resolveLlmProviderApiKey } from "../../config/resolve-llm-api-key.js";
import { isAsciiOnly } from "../../llm/provider/openai/ascii-header-guard.js";
import {
  setActiveTextProviderInConfig,
  upsertLlmProvider,
  writeProviderApiKeyToDotenv,
} from "../../config/llm-provider-commands.js";
import { findProviderPreset } from "./provider-presets.js";
import { wizardKeyIsOptional } from "./providers-wizard-target.js";
import type { BuiltWizardProvider } from "./providers-wizard-build-entry.js";
import type { ProvidersWizardState } from "./providers-wizard-state.js";
import { buildWizardSaveEntry } from "./wizard-key-env-var.js";

export { networkComputerKeyEnvVar } from "./wizard-key-env-var.js";

export interface SaveProviderWizardOptions {
  /**
   * The value a key typed as a reference (`op://…`) names, as the key
   * gate already read it (`verifyWizardBeforeSave`). Passed through so
   * the save does not ask 1Password, and Touch ID, a second time
   * (ATO-3133).
   */
  resolvedKey?: string;
}

export function saveProviderWizardToConfig(
  wizard: ProvidersWizardState,
  options: SaveProviderWizardOptions = {},
): BuiltWizardProvider {
  const kind = wizard.kind;
  if (!kind) {
    throw new Error("wizard kind is missing");
  }

  const { built, existing, networkKeyEnvVar } = buildWizardSaveEntry({ ...wizard, kind });
  let entry = built.entry;
  // Reconfiguring must not wipe what the wizard has no screen for: a
  // subscription-cli entry can carry a hand-set binPath / extraArgs /
  // streaming flag / spend ceiling, and any entry a request timeout.
  // `upsertLlmProvider` preserves model policy but replaces other fields,
  // so carry them over the same way the stored apiKey is carried below.
  if (existing?.subscriptionCli && entry.subscriptionCli) {
    entry = {
      ...entry,
      subscriptionCli: {
        ...existing.subscriptionCli,
        cli: entry.subscriptionCli.cli,
      },
    };
  }
  if (
    existing?.requestTimeoutMs !== undefined &&
    entry.requestTimeoutMs === undefined
  ) {
    entry = { ...entry, requestTimeoutMs: existing.requestTimeoutMs };
  }
  const preset = wizard.presetId
    ? findProviderPreset(wizard.presetId)
    : undefined;
  // Local servers (including a hand-added loopback endpoint) have no key
  // at all, and keyless-listing services work before one is entered, so
  // an empty key is a valid state for both: nothing is written to .env
  // and requests go out without Authorization.
  const keyOptional = wizardKeyIsOptional(wizard);
  if (wizard.apiKeyBuffer.trim().length > 0) {
    // Validate the value that is actually persisted: the dotenv writer
    // trims, and `trim()` strips U+00A0/U+FEFF paste artifacts that are
    // non-ASCII themselves. Checking the raw buffer here would refuse a
    // key whose stored form is pure ASCII — after the key screen (which
    // trims) already accepted it.
    if (!isAsciiOnly(wizard.apiKeyBuffer.trim())) {
      // A non-ASCII key cannot go into an Authorization header and would
      // otherwise crash the first request with an opaque ByteString error.
      throw new Error(
        "API key contains non-ASCII characters. Use a plain ASCII key.",
      );
    }
    writeProviderApiKeyToDotenv(
      kind,
      wizard.apiKeyBuffer,
      preset?.envVar ?? networkKeyEnvVar,
      options.resolvedKey,
    );
    if (networkKeyEnvVar) entry = { ...entry, apiKeyEnvVar: networkKeyEnvVar };
  } else if (existing?.apiKey) {
    entry = { ...entry, apiKey: existing.apiKey };
  } else if (networkKeyEnvVar && existing?.apiKeyEnvVar) {
    entry = { ...entry, apiKeyEnvVar: existing.apiKeyEnvVar };
  } else if (
    !keyOptional &&
    !resolveLlmProviderApiKey(entry) &&
    !(existing && resolveLlmProviderApiKey(existing))
  ) {
    throw new Error("API key is empty — paste a key or set it in .env first");
  }

  entry = upsertLlmProvider(entry, {
    activateEmbeddingProviderId: built.activateEmbeddingProviderId,
  });
  setActiveTextProviderInConfig(entry.id);

  return { ...built, entry };
}
