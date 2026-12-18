/**
 * The gate every provider save passes through.
 *
 * Both save paths — the Providers/LLM panel wizard and the first-run
 * onboarding screen — call this before `saveProviderWizardToConfig`, so
 * neither can quietly persist a key the other would have refused.
 *
 * Only a dead key and an empty account stop a save. A timeout, an
 * unreachable host or a throttled key say nothing about whether the key
 * is good, and refusing them would leave an operator behind a proxy, or
 * on a plane, with no way to configure the agent at all — so those save
 * and say so.
 */

import {
  isBlockingVerifyStatus,
  verifyProviderKey,
} from "../../llm/provider/verify/index.js";
import { describeProviderVerifyOutcome } from "./describe-verify-outcome.js";
import { verifyTargetForWizard } from "./providers-wizard-target.js";
import type { ProvidersWizardState } from "./providers-wizard-state.js";
import { wizardKeyEnvVar } from "./wizard-key-env-var.js";
import { readWizardKeyReference, type WizardSecretRefDeps } from "./wizard-secret-ref.js";

export type WizardVerifyGate =
  | {
      readonly proceed: true;
      readonly warning: string | null;
      /**
       * The value a key typed as a reference names, read once here. The
       * caller hands it to `saveProviderWizardToConfig` so the save does
       * not read the reference again (ATO-3133).
       */
      readonly resolvedKey?: string;
    }
  | { readonly proceed: false; readonly error: string };

export async function verifyWizardBeforeSave(
  wizard: ProvidersWizardState,
  opts: { signal?: AbortSignal; secretRefs?: WizardSecretRefDeps } = {},
): Promise<WizardVerifyGate> {
  // ATO-2530: a key typed as a reference (`op://…`) is read first, for
  // every service including keyless ones, so a locked 1Password stops the
  // save with a plain sentence instead of a reference saved that the next
  // start cannot read. The value read here travels on the gate as
  // `resolvedKey`, so the save that follows does not ask 1Password again.
  // It is read under the variable the save writes (G3-2172-1): a bare
  // `cmd://` asks the helper for that name, and a server on another
  // computer keeps its key under a variable of its own, not the shared one.
  const typed = wizard.apiKeyBuffer.trim();
  const read = await readWizardKeyReference(typed, wizardKeyEnvVar(wizard), opts.secretRefs);
  if (read && !read.ok) return { proceed: false, error: read.error };
  const resolved = read && read.ok ? { resolvedKey: read.value } : {};

  const found = verifyTargetForWizard(wizard);
  // Nothing to check: a keyless local server, or a service that saves
  // without a key on purpose. Both keep the behaviour they had before.
  if (!found) return { proceed: true, warning: null, ...resolved };
  // The service is asked with the value, never the reference.
  const target =
    read && read.ok && found.apiKey === typed ? { ...found, apiKey: read.value } : found;

  const result = await verifyProviderKey(target, {
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const sentence = describeProviderVerifyOutcome(result, target.label);

  if (result.status === "cancelled") {
    return { proceed: false, error: sentence };
  }
  if (isBlockingVerifyStatus(result.status)) {
    return { proceed: false, error: sentence };
  }
  return {
    proceed: true,
    warning: result.status === "ok" ? null : sentence,
    ...resolved,
  };
}
