/**
 * A key saved on the Integrations tab as a reference (`op://…`, `bw://…`,
 * `vault://…`, `cmd://…`) is read in the background, never on the render
 * loop (ATO-3131). Before, the save called `op read` synchronously with a
 * 30 s limit: while 1Password waited on Touch ID the whole terminal froze,
 * and a reference that could not be read was saved silently.
 *
 * Same shape as the /providers key screen (`wizard-secret-ref.ts`): the
 * read is awaited, a failure becomes the same plain two-line sentence, and
 * the panel says what it is waiting on (ATO-3135, `secret-ref-wait-line.ts`).
 */

import { applySavedSecretToEnvAsync } from "../../config/apply-saved-secret.js";
import { secretRefSource, type SecretRefSource } from "../../config/saved-secret-refs.js";
import type { SecretSpawner } from "../../config/secret-ref-resolver.js";
import { findIntegration } from "../../integrations/index.js";
import { describeUnreadableSecretRef } from "../providers/wizard-secret-ref.js";

/**
 * The secret manager a save will wait on, or `undefined` when the save
 * reads nothing: a clear, a plain key, or a field that is not kept in
 * `.env` (a toggle, a list, a config value).
 */
export function savedSecretRefSource(
  integrationId: string,
  fieldKey: string,
  value: string | null,
): SecretRefSource | undefined {
  if (value === null) return undefined;
  const field = findIntegration(integrationId)?.fields.find((f) => f.key === fieldKey);
  if (!field || field.envVar === undefined) return undefined;
  if (field.store === "config" || field.store === "transient") return undefined;
  if (field.kind === "boolean" || field.kind === "list") return undefined;
  return secretRefSource(value.trim()) ?? undefined;
}

/**
 * Read a reference the save just wrote to `.env` into the environment,
 * without blocking. `null` when it is now in the environment; otherwise
 * the message for the panel. The variable is left unset on failure,
 * never set to the reference (ATO-2530).
 */
export async function readSavedSecretRef(
  stateDir: string,
  pending: { envVar: string; value: string },
  deps: { env?: NodeJS.ProcessEnv; spawn?: SecretSpawner } = {},
): Promise<string | null> {
  const applied = await applySavedSecretToEnvAsync(stateDir, pending.envVar, pending.value, deps);
  if (applied.error === undefined) return null;
  return describeUnreadableSecretRef(secretRefSource(pending.value) ?? "command", applied.error);
}
