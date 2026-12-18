import type { SecretRefSource } from "../../config/saved-secret-refs.js";

/**
 * What the Integrations panel shows instead of a bare "…" while a save
 * reads a key reference (ATO-3135). Without it the operator saw "…" and
 * did not know 1Password was waiting for a fingerprint.
 */
const WAITING_ON: Record<SecretRefSource, string> = {
  "1password": "Waiting for 1Password (Touch ID)…",
  bitwarden: "Waiting for Bitwarden…",
  vault: "Waiting for Vault…",
  command: "Waiting for the key command…",
};

/** The busy line for a save that reads a reference from `source`. */
export function describeSecretRefWait(source: SecretRefSource): string {
  return WAITING_ON[source];
}
