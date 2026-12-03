export { detectPluginFormat, readPluginManifest, parseManifestObject, PluginManifestError, PLUGIN_NAME_RE } from "./plugin-manifest.js";
export type { DetectedPlugin } from "./plugin-manifest.js";
export { readPluginBundle, bundleRunsCode } from "./plugin-bundle.js";
export type {
  PluginAgentEntry,
  PluginAuthor,
  PluginBundle,
  PluginCommandEntry,
  PluginFormat,
  PluginManifest,
  PluginMonitorEntry,
  PluginSkillEntry,
} from "./plugin-types.js";
export {
  installedPluginDir,
  isPartDisabled,
  listEnabledPlugins,
  pluginDataDir,
  pluginsRoot,
  readPluginState,
  updatePluginRecord,
  writePluginState,
} from "./plugin-store.js";
export type { InstalledPluginRecord, PluginSourceRecord, PluginStateFile } from "./plugin-store.js";
export {
  commitStagedPlugin,
  discardStagedPlugin,
  installPluginFromDir,
  PluginInstallError,
  pluginCodeAllowed,
  removePlugin,
  reviewAndCommit,
  setPluginCodeAllowed,
  setPluginEnabled,
  setPluginPartEnabled,
  stagePluginCopy,
} from "./plugin-install.js";
export type {
  CommitPluginOptions,
  PluginReview,
  PluginReviewContext,
  PluginReviewDecision,
  ReviewAndCommitOptions,
  StagedPlugin,
} from "./plugin-install.js";
export { listEnabledPluginSkills, loadEnabledPlugins, resetPluginCache } from "./plugin-runtime.js";
export type { LoadedPlugin, LoadedPlugins, PluginSkillDir } from "./plugin-runtime.js";
export { loadPluginMcpServers, expandVars, expandUserKeys, uniqueName } from "./plugin-mcp.js";
export { userKeyRefs } from "./plugin-keys.js";
export type { PluginMcpServers } from "./plugin-mcp.js";
export { listPluginMonitors, monitorSkillMatches } from "./plugin-monitors.js";
export type { PluginMonitorList, StartablePluginMonitor } from "./plugin-monitors.js";
export { parseMonitorEntries, readMonitorEntries } from "./plugin-monitor-entries.js";
export { listPluginSubagents, parseSubagentFile } from "./plugin-subagents.js";
export type { PluginSubagentProfile } from "./plugin-subagents.js";
export {
  listPluginCommands,
  parseCommandFile,
  renderCommandTemplate,
  renderPluginCommand,
  shortCommandAliases,
  splitCommandArgs,
} from "./plugin-commands.js";
export type { CommandTemplateVars, ParsedCommandFile, PluginCommand } from "./plugin-commands.js";
export {
  checkGitUrl,
  findMarketplaceFile,
  MARKETPLACE_FILES,
  MARKETPLACE_NAME_RE,
  MarketplaceError,
  parseEntrySource,
  parseMarketplaceJson,
  parseMarketplaceObject,
  readMarketplaceFile,
} from "./marketplace-manifest.js";
export type { MarketplaceEntry, MarketplaceManifest, MarketplacePluginSource } from "./marketplace-manifest.js";
export { createDefaultPluginFetcher, githubUrl } from "./marketplace-fetch.js";
export type { PluginFetcher } from "./marketplace-fetch.js";
export {
  describeMarketplaceSource,
  marketplaceCheckoutDir,
  marketplacesRoot,
  readMarketplaceLock,
  writeMarketplaceLock,
} from "./marketplace-store.js";
export type { MarketplaceLockFile, MarketplaceRecord, MarketplaceSourceRecord } from "./marketplace-store.js";
export {
  addMarketplace,
  applyEntryManifest,
  installMarketplacePlugin,
  listMarketplaces,
  loadMarketplace,
  looksLikePluginSpec,
  materialiseEntry,
  parseMarketplaceInput,
  parsePluginSpec,
  removeMarketplace,
  resolveMarketplacePlugin,
  updateMarketplaces,
  updatePlugin,
} from "./marketplace.js";
export type {
  AddMarketplaceResult,
  LoadedMarketplace,
  MarketplaceDeps,
  MarketplaceInstallOptions,
  MarketplaceInstallResult,
  PluginUpdateOptions,
  PluginUpdateResult,
  RemoveMarketplaceResult,
  ResolvedMarketplacePlugin,
  UpdateMarketplaceResult,
} from "./marketplace.js";
export {
  codeConsentIdOf,
  describePermissionDiff,
  describePluginCode,
  diffPermissionSnapshots,
  diffPluginPermissions,
  pluginPermissionSnapshot,
} from "./plugin-permissions.js";
export type {
  PluginHookCommand,
  PluginMcpPermission,
  PluginMonitorPermission,
  PluginPermissionDiff,
  PluginPermissionSnapshot,
  PluginScriptFile,
} from "./plugin-permissions.js";
export { createPluginInstallReview, decideCodeConsent, inspectStagedPlugin } from "./plugin-install-review.js";
export type { PluginInstallReport, PluginReviewOptions } from "./plugin-install-review.js";
export {
  buildPluginOverview,
  describePluginSource,
  formatPluginCounts,
  hookEventNames,
  loadPluginOverview,
  loadPluginOverviews,
  missingMcpKeys,
  pluginCodeParts,
  pluginTrust,
  readPluginHookEvents,
} from "./plugin-overview.js";
export type {
  BuildPluginOverviewOptions,
  PluginCounts,
  PluginOverview,
  PluginPartKind,
  PluginPartOverview,
  PluginTrust,
} from "./plugin-overview.js";
