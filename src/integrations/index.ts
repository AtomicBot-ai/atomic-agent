/**
 * Integrations hub — one place for every third-party credential.
 * See README.md.
 */

export { basicStatus, isConfigured } from "./integration-descriptor.js";
export type {
  IntegrationDescriptor,
  IntegrationField,
  IntegrationStatus,
  IntegrationStatusContext,
  IntegrationStatusLevel,
} from "./integration-descriptor.js";
export {
  IntegrationSecretError,
  displayFieldValue,
  presentFieldKeys,
  readFieldValue,
  writeFieldValue,
} from "./integration-secrets.js";
export type { WriteFieldOptions, WrittenField } from "./integration-secrets.js";
export { findIntegration, listIntegrations } from "./integration-registry.js";
export { composioIntegration } from "./composio-integration.js";
export { telegramIntegration } from "./telegram-integration.js";
export { discordIntegration } from "./discord-integration.js";
export {
  GITHUB_INTEGRATION_ID,
  GITHUB_TOKEN_FIELD,
  githubIntegration,
} from "./github-integration.js";
export {
  ATOMIC_MAIL_INTEGRATION_ID,
  atomicMailIntegration,
} from "./atomic-mail-integration.js";
export {
  EXA_API_KEY_ENV,
  EXA_INTEGRATION_ID,
  EXA_KEY_FIELD,
  exaIntegration,
  exaKeyUnusedReason,
  readExaSearchSetup,
} from "./exa-integration.js";
export type { ExaSearchSetup } from "./exa-integration.js";
export {
  MONID_CATALOG_ID,
  MONID_INTEGRATION_ID,
  MONID_DISCONNECT_ACTION,
  MONID_SIGNIN_ACTION,
  findMonidServer,
  monidAddServerJson,
  monidHasSignIn,
  monidIntegration,
  monidServerUrl,
  monidStatus,
} from "./monid-integration.js";
export type { MonidServerRef } from "./monid-integration.js";
