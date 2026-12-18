export {
  LOCAL_MODELS_CATALOG,
  DEFAULT_LLAMACPP_MODEL_ID,
  STARTER_LOCAL_MODEL_ID,
  getLocalModelDef,
  isKnownLocalModelId,
  listLocalModels,
  setCustomLocalModels,
  EMBEDDING_MODELS_CATALOG,
  DEFAULT_EMBEDDING_MODEL_ID,
  getEmbeddingModelDef,
  isKnownEmbeddingModelId,
  type CuratedLocalModelId,
  type LocalModelId,
  type LocalModelDef,
  type EmbeddingModelId,
  type EmbeddingModelDef,
} from "./catalog/models-catalog.js";
export { spotlightModelFor } from "./catalog/spotlight-model.js";
export {
  estimateRamGbFromFileSize,
  modelDisplayName,
  modelMemoryFit,
  modelMemoryNeedGb,
  modelMemoryNeedWords,
  type ModelMemoryFit,
  type ModelRamFigures,
} from "./catalog/model-memory-words.js";
export {
  engineRunsModel,
  engineTooOldMessage,
  engineRequirementNote,
  engineUpstreamBuild,
  isOfferedOnEngine,
} from "./catalog/engine-model-gate.js";
export { quantWarningForModelFile } from "./catalog/quant-engine-gate.js";
export {
  recommendedModelFor,
  type RecommendedModelOptions,
} from "./catalog/recommended-model.js";
export {
  BALANCED_MAX_DOWNLOAD_GB,
  CPU_ONLY_MAX_MODEL_GB,
  decideModelUpgrade,
  isStarterModel,
  modelDownloadGb,
  modelsThisMachineCarries,
  recommendModelTiers,
  type MachineForModels,
  type ModelTiers,
  type ModelUpgradeDecision,
  type ModelUpgradeInput,
} from "./catalog/model-upgrade.js";
export {
  probeMachineForModels,
  type ProbeMachineInput,
} from "./backend/machine-for-models.js";
export { hostRamGb, marketedRamGb } from "./backend/host-ram.js";
export {
  estimateMemoryBandwidth,
  type MemoryBandwidth,
} from "./backend/memory-bandwidth.js";
export {
  forecastDecodeSpeed,
  formatSpeedEstimate,
  pickBestQuant,
  quantBitsFromName,
  quantFitFor,
  rateQuant,
  type QuantFit,
  type QuantFitTier,
  type QuantRating,
  type SpeedForecast,
} from "./catalog/quant-fit.js";
export {
  probeConfiguredMachine,
  readRecommendSnapshot,
  startModelUpgrade,
  type RecommendSnapshot,
  type StartedUpgrade,
} from "./model-upgrade-runner.js";

export {
  isWindowsArm64,
  resolvePlatformAsset,
  UnsupportedPlatformError,
  WINDOWS_ARM64_NO_BACKEND_MESSAGE,
  wantedAssetForInstalled,
  type PlatformAsset,
} from "./backend/platform-assets.js";

export {
  resolveDownloadAsset,
  BACKEND_VARIANT_PREFERENCES,
  getConfiguredBackendVariant,
  isBackendVariantPreference,
  isWindowsGpuBackendAsset,
  setConfiguredBackendVariant,
  type BackendVariantPreference,
} from "./backend/windows-backend-variant.js";
export {
  fallBackToCpuBackend,
  shouldFallBackToCpuBackend,
} from "./backend/cpu-backend-fallback.js";
export {
  CORE_CPU_FALLBACK_LINE,
  CORE_CPU_RECORDED_LINE,
  coreCpuFallbackApplies,
  fallBackToCoreCpuBuild,
  revertCoreCpuFallback,
  shouldFallBackToCoreCpuBuild,
  type CoreCpuSwap,
} from "./backend/core-cpu-backend-fallback.js";

export {
  resolveBackendDir,
  resolveModelsDir,
  resolveServerBinPath,
  resolveModelDir,
  resolveModelFilePath,
  resolveChatModelWeightsPath,
  resolveMmprojFilePath,
  resolveVersionFilePath,
  resolveBackendCheckFilePath,
  resolvePidFilePath,
  resolveLogFilePath,
  resolveThroughputFilePath,
  resolveLaunchFilePath,
  resolveEmbeddingPidFilePath,
  resolveEmbeddingLogFilePath,
} from "./backend-paths.js";
export {
  getModelsDirOverride,
  modelsDirUnreachableMessage,
  setModelsDirOverride,
  unreachableModelsDir,
  type ModelsDirOverrideSource,
} from "./models-dir-override.js";
export { moveModelsDir, ModelsDirMoveError, type ModelsDirMoveBytes } from "./models-dir-move.js";
export {
  acquireModelsDirMoveLock,
  assertNoModelsDirMove,
  MODELS_DIR_MOVE_BUSY_MESSAGE,
  ModelsDirMoveBusyError,
  modelsDirMoveOwner,
} from "./models-dir-move-lock.js";

export {
  DEFAULT_GIVE_UP_AFTER_MS,
  DownloadGaveUpError,
  classifyDownloadError,
  downloadFile,
  discardPartialDownload,
  isResumableDownloadError,
  isRetryableDownloadError,
  readPartialDownload,
  resolvePartialMetaPath,
  resolvePartialPath,
  type DownloadErrorKind,
  type DownloadFileOptions,
  type DownloadProgressFn,
  type DownloadRetryFn,
  type DownloadRetryInfo,
  type PartialDownloadMeta,
} from "./downloads/download-file.js";
export {
  DEFAULT_DOWNLOAD_CONNECTIONS,
  MAX_DOWNLOAD_CONNECTIONS,
  resolveDownloadConnections,
  setDefaultDownloadConnections,
} from "./downloads/download-settings.js";
export {
  DEFAULT_HF_ENDPOINT,
  huggingFaceEndpointHost,
  isHuggingFaceUrl,
  normalizeHuggingFaceEndpoint,
  resolveHuggingFaceEndpoint,
  rewriteHuggingFaceUrl,
  setDefaultHuggingFaceEndpoint,
} from "./catalog/huggingface-endpoint.js";
export {
  DOWNLOAD_JOB_VERSION,
  downloadJobId,
  isDownloadJobLive,
  listDownloadJobs,
  readDownloadJob,
  reconcileDownloadJob,
  removeDownloadJob,
  resolveDownloadJobPath,
  resolveDownloadLogPath,
  resolveDownloadNotifyPath,
  resolveDownloadsDir,
  writeDownloadJob,
  type DownloadJob,
  type DownloadJobKind,
  type DownloadJobMode,
  type DownloadJobStatus,
  type DownloadJobNotified,
  type DownloadJobWaiting,
} from "./downloads/download-jobs.js";
export {
  STALE_RUNNING_MS,
  downloadJobSilenceMs,
  isDownloadJobStale,
} from "./downloads/download-job-staleness.js";
export {
  isDownloadNotifyChannel,
  readDownloadNotify,
  writeDownloadNotify,
  type DownloadNotifyChannel,
} from "./downloads/download-notify-file.js";
export {
  cancelDownloadJob,
  downloadJobPartialPaths,
  pauseDownloadJob,
  resumeDownloadJob,
  type DownloadControlOptions,
  type DownloadControlResult,
  type ResumeDownloadResult,
} from "./downloads/download-job-control.js";
export {
  downloadWorkerArgs,
  looksLikeDownloadWorker,
  spawnDownloadWorker,
  stopDownloadWorker,
  type SpawnDownloadWorkerInput,
  type SpawnDownloadWorkerResult,
  type StopDownloadWorkerResult,
} from "./downloads/download-spawn.js";
export {
  DEFAULT_WORKER_LIFETIME_MS,
  WORKER_GIVE_UP_AFTER_MS,
  initialDownloadJob,
  runDownloadWorker,
  type DownloadWorkerInput,
  type DownloadWorkerOutcome,
} from "./downloads/download-worker.js";
export {
  readBackendVersion,
  writeBackendVersion,
  type BackendVersionInfo,
} from "./backend/backend-version.js";
export {
  fetchLatestRelease,
  resetLatestReleaseCache,
  checkForBackendUpdate,
  downloadBackend,
  isBackendDownloaded,
  GithubRateLimitedError,
  type LatestReleaseInfo,
} from "./backend/backend-installer.js";
export {
  AUTO_UPDATE_RECHECK_MS,
  AUTO_UPDATE_RETRY_MS,
  checkForBackendUpdateForPanel,
  forgetBackendCheck,
  maybeAutoUpdateBackend,
  type AutoUpdateBackendResult,
} from "./backend/ensure-latest-backend.js";
export {
  isModelDownloaded,
  isMmprojDownloaded,
  downloadModel,
  downloadMmproj,
  removeModel,
  isEmbeddingModelDownloaded,
  downloadEmbeddingModel,
  removeEmbeddingModel,
  type ModelDownloadOptions,
} from "./downloads/model-installer.js";
export { resolveChatTemplatePath } from "./chat-templates.js";
export {
  parseListDevices,
  pickBestDevice,
  listVulkanDevices,
  probeDevices,
  deviceTableOnce,
  resolveManagedDevice,
  sharesSystemMemory,
  type DeviceProbe,
  type DeviceProbeSpawn,
  type DeviceTable,
  type GpuDevice,
  type ListDevices,
} from "./backend/gpu-devices.js";
export {
  describeUnlistedDevices,
  managedDeviceSource,
  managedDeviceTable,
  probeManagedDevices,
  type ManagedDeviceSource,
} from "./backend/managed-devices.js";
export {
  resolveGpuBudgetGb,
  MAC_UNIFIED_GPU_FRACTION,
  type ResolveGpuBudgetInput,
} from "./backend/gpu-memory-budget.js";
export { probeNvidiaVramMiB, parseNvidiaVramMiB } from "./backend/nvidia-smi-vram.js";
export {
  startDaemon,
  stopDaemon,
  getDaemonStatus,
  readRunningPid,
  readChatDaemonPidState,
  type ChatDaemonPidState,
  classifyPidLiveness,
  DaemonHealthError,
  ForeignDaemonError,
  probeLlamaHealth,
  buildLlamaServerArgs,
  startEmbeddingDaemon,
  stopEmbeddingDaemon,
  getEmbeddingDaemonStatus,
  buildEmbeddingServerArgs,
  coreEmbeddingEngineRequired,
  startChatAndEmbeddingDaemons,
  stopChatAndEmbeddingDaemons,
  probeThroughput,
  readThroughputRecord,
  readReusableThroughput,
  slotsAllIdle,
  throughputBasis,
  THROUGHPUT_REUSE_MAX_AGE_MS,
  writeThroughputRecord,
  readLaunchRecord,
  writeLaunchRecord,
  THROUGHPUT_PROBE_TOKENS,
  type DaemonStartOptions,
  type DaemonStartResult,
  type DaemonStatus,
  type EmbeddingDaemonStartOptions,
  type LaunchRecord,
  type StartBothResult,
  type ThroughputRecord,
  type ThroughputSample,
} from "./server/daemon-lifecycle.js";
export {
  checkEmbeddingMemory,
  claimLowMemoryEmbeddingNote,
  holdEmbeddingForLowMemory,
  LOW_MEMORY_EMBEDDING_NOTE,
  type EmbeddingMemoryVerdict,
} from "./server/embedding-memory-gate.js";
export {
  CHAT_START_PENDING_FILE,
  chatStartPending,
  markChatStartPending,
  withChatStartPending,
} from "./server/chat-start-pending.js";
export {
  explainManagedEngineLiveness,
  readManagedEngineLiveness,
  readManagedModelProcess,
  type ManagedEngineLiveness,
  type ManagedEngineLivenessReason,
  type ManagedEngineLivenessReport,
  type ManagedModelProcess,
} from "./server/engine-liveness.js";
export {
  classifyPrefixReuse,
  countSlidingWindowLayers,
  GgufFormatError,
  HYBRID_ARCHITECTURES,
  isHybridArchitecture,
  kvLayoutSourceFromMetadata,
  parseGgufHeader,
  readGgufMetadata,
  readGgufMetadataSync,
  readModelPrefixReuse,
  resetPrefixReuseCache,
  type GgufMetadata,
  type PrefixReuse,
  type PrefixReuseVerdict,
} from "./catalog/gguf-metadata.js";
export {
  isSwaFullPreference,
  resolveSwaFullDecision,
  SWA_FULL_MAX_RATIO,
  SWA_FULL_PREFERENCES,
  type SwaFullDecision,
  type SwaFullPreference,
} from "./server/swa-full.js";
export {
  CONTEXT_GROWTH_TRIGGER_SHARE,
  CONTEXT_SIZE_MODEL_MAX,
  decideContextGrowth,
  GPU_AUTO_MAX_CONTEXT,
  GPU_AUTO_MAX_SLOTS,
  GPU_AUTO_START_CONTEXT,
  GPU_GROWING_MAX_SLOTS,
  resolveDedicatedGpuAutoContext,
  type ContextGrowthInput,
  type DedicatedGpuAutoContext,
} from "./server/context-growth.js";
export { readLogTail, type LogTailResult } from "./server/log-tail.js";
export {
  classifyEngineExitReason,
  readEngineExitReason,
  type EngineExitReason,
} from "./server/engine-exit-reason.js";
export { ENGINE_TOO_OLD_SENTENCE, withEngineTooOldHintFor } from "./server/engine-too-old-hint.js";
export {
  classifyLocalFault,
  describeServerFault,
  type LocalFaultTag,
  type ServerFault,
  type ServerFaultKind,
} from "./server/server-fault.js";
export {
  assertPortFree,
  fetchServedModelIds,
  PortTakenError,
} from "./server/daemon-launch-guard.js";
export {
  describeReclaim,
  reclaimManagedPort,
  type ReclaimOutcome,
  type ReclaimRequest,
} from "./server/port-reclaim.js";
export {
  loraAdapterForModel,
  loraAdapterKey,
  type LoraAdapter,
} from "./server/lora-adapter.js";

export {
  huggingFaceToken,
  listHuggingFaceGgufFiles,
  resolveHuggingFaceFileUrl,
  type HuggingFaceFile,
} from "./catalog/huggingface-api.js";
export {
  describeRejectedGgufFiles,
  isFullPrecisionGguf,
  isMmprojFile,
  isMtpCompanionFile,
  isShardedGguf,
  judgeGgufFile,
  ramWarningFor,
  type GgufJudgement,
  type GgufVerdict,
} from "./catalog/huggingface-fit.js";
export {
  buildCustomModelDef,
  buildCustomModelId,
  formatGgufSize,
  ggufSizeGb,
} from "./catalog/huggingface-model-def.js";
export {
  buildLocalGgufModelDef,
  buildLocalGgufModelId,
  describeMissingLocalGguf,
  looksLikeLocalGgufPath,
  MANAGED_GGUF_PATH_ERROR,
  resolveLocalGgufFile,
  type LocalGgufFile,
} from "./catalog/local-gguf.js";
export {
  parseHuggingFaceModelRef,
  type HuggingFaceModelRef,
} from "./catalog/huggingface-ref.js";
export {
  resolveHuggingFaceGgufChoices,
  type HuggingFaceGgufChoice,
  type HuggingFaceRepoChoices,
} from "./catalog/huggingface-resolve.js";
