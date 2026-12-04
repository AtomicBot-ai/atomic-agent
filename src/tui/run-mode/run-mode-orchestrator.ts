import { getConfig, type RunModeName } from "../../config/index.js";
import { usesExternalCliAuth } from "../../config/provider-auth-mode.js";
import { resolveLlmProviderApiKey } from "../../config/resolve-llm-api-key.js";
import { LOCAL_PROVIDER_KIND } from "../../config/llm-run-mode-config.js";
import {
  entryHasNoChatModel,
  resolveLlmConfig,
} from "../../llm/provider/registry/index.js";
import type { ResolvedLlmConfig } from "../../llm/provider/registry/provider-types.js";
import {
  describeRunMode,
  describeRunModeDegradation,
  describeSubscriptionCliWorker,
  resolveRunMode,
  type SubscriptionCliWorkerNotice,
  type ResolvedRunMode,
} from "../../llm/run-mode/index.js";
import type { AgentRuntime } from "../../runtime/bootstrap.js";
import type { LocalModelsOrchestrator } from "../local-models/local-models-orchestrator.js";
import { wrapLlmConfigError } from "../../config/llm-provider-commands.js";
import {
  setFusionWorkersInConfig,
  setRunModeInConfig,
  type RunModeChangeOptions,
} from "../persist-run-mode.js";
import { setFusionRoleInConfig } from "../persist-fusion-role.js";
import type { FusionRolePin } from "../../config/fusion-role-pin.js";
import type { FusionRole } from "../../config/llm-run-mode-config.js";
import { describeFusionRole, describeFusionRoles } from "./fusion-roles-lines.js";
import type { ProvidersOrchestrator } from "../providers/providers-orchestrator.js";
import type { TuiAction } from "../tui-action.js";
import { describeFusionIntro } from "./fusion-intro.js";
import { applyAutoPlaceCommand } from "./run-mode-auto-place.js";

export interface RunModeOrchestratorDeps {
  /** Fires `providerRegistry.setActive` — the hot-apply half. */
  readonly runtime: Pick<AgentRuntime, "providerRegistry">;
  readonly bus: { emit(action: TuiAction): void };
  readonly providers: Pick<
    ProvidersOrchestrator,
    "refresh" | "ensureInlineModels"
  >;
  readonly localModels: Pick<
    LocalModelsOrchestrator,
    "startDaemon" | "adoptDaemonForRoute"
  >;
}

/**
 * The only TUI module that writes `llm.runMode`.
 *
 * `setMode` is: resolve against config → refuse (one sentence) when the
 * mode would immediately degrade → persist the mode AND the provider it
 * needs in one write → hot-apply the provider → re-mirror the panel.
 * Persist first, apply second, so a failed hot-swap still boots into
 * the mode the operator chose.
 *
 * Fusion additionally starts the managed worker daemon when it is down
 * (and adopts it when it is up — a second start would only fail on the
 * live pid file):
 * `autoStartIfReady` keys on `local-llama` being the ACTIVE provider,
 * and under fusion the active provider is the cloud orchestrator, so
 * nothing else would bring the workers up.
 */
export class RunModeOrchestrator {
  constructor(private readonly deps: RunModeOrchestratorDeps) {}

  /** What the mode resolves to right now, from config. */
  current(): ResolvedRunMode {
    const config = getConfig();
    return resolveRunMode(resolveLlmConfig(config), {
      managedModelId: config.localModels.managed.modelId,
      localServerUrl: config.localModels.url,
    });
  }

  async setMode(
    mode: RunModeName,
    opts: RunModeChangeOptions & { stillWanted?: () => boolean } = {},
  ): Promise<void> {
    if (opts.stillWanted && !opts.stillWanted()) return;
    const config = getConfig();
    const resolved = resolveLlmConfig(config);
    const rm = resolveRunMode(resolved);
    const isCloud = (id: string | null | undefined): boolean =>
      id !== null &&
      id !== undefined &&
      resolved.providers.some(
        (p) => p.id === id && p.kind !== LOCAL_PROVIDER_KIND,
      );
    const activeIsCloud = isCloud(resolved.activeTextProvider);

    let leg: string | null;
    let fusion: RunModeChangeOptions["fusion"] = opts.fusion;
    let workerNotice: SubscriptionCliWorkerNotice | null = null;
    if (mode === "fusion") {
      // Cloud orchestrator is the DEFAULT, not the rule. An explicit pin
      // wins whatever its kind — a local orchestrator driving cloud
      // workers is a pairing an operator may well want (cheap planning,
      // capable execution), and the runtime has no business overruling
      // it. Without a pin the preference order is: the provider already
      // active, then the first usable cloud one, then whatever the
      // resolver last had.
      leg =
        opts.fusion?.orchestratorProvider ??
        (activeIsCloud ? resolved.activeTextProvider : null) ??
        this.firstUsableCloudProvider(resolved) ??
        rm.orchestratorProviderId ??
        resolved.activeTextProvider;
      if (leg === null || leg === undefined) {
        this.refuseNoCloudProvider(mode);
        return;
      }
      const workerLeg =
        opts.fusion?.workerProvider ??
        (rm.workerProviderId !== leg ? rm.workerProviderId : null) ??
        resolved.providers.find((p) => p.id !== leg && !entryHasNoChatModel(p))
          ?.id ??
        null;
      if (workerLeg === null) {
        this.refuse(
          describeRunModeDegradation({
            reason: "no-second-provider",
            requested: mode,
          }),
        );
        return;
      }
      // A subscription CLI on the worker leg (ATO-1431): warn, or refuse
      // when `SUBSCRIPTION_CLI_WORKER_POLICY` says so.
      workerNotice = describeSubscriptionCliWorker(
        resolved.providers.find((p) => p.id === workerLeg),
      );
      if (workerNotice?.policy === "refuse") {
        this.refuse(workerNotice.line);
        return;
      }
      // Pin BOTH legs. Leaving either to the resolver's "first entry of
      // that kind" default lets the pair drift with the order of
      // `llm.providers` — and picked the wrong half outright when a
      // cloud-kind entry points at a local server, which is how both
      // slots once came to name a local model.
      fusion = {
        ...fusion,
        orchestratorProvider: leg,
        workerProvider: workerLeg,
      };
    } else if (mode === "cloud") {
      leg = activeIsCloud
        ? resolved.activeTextProvider
        : rm.orchestratorProviderId;
      if (leg === null) {
        this.refuseNoCloudProvider(mode);
        return;
      }
    } else {
      leg = rm.workerProviderId ?? "local-llama";
    }

    // Before the write, not after: `providerRegistry.setActive` refuses
    // a provider that has no chat model (ATO-386), and persisting first
    // would leave the config naming it active for the next boot.
    const legs = mode === "fusion" ? [leg, fusion?.workerProvider] : [leg];
    const chatless = legs.find((id) => {
      const entry = resolved.providers.find((p) => p.id === id);
      return entry !== undefined && entryHasNoChatModel(entry);
    });
    if (chatless !== undefined) {
      this.refuse(
        `"${chatless}" has no chat model, so it cannot run ${mode} mode. Pin a chat model for it first.`,
      );
      return;
    }

    try {
      setRunModeInConfig({
        mode,
        activeTextProvider: leg,
        ...(fusion ? { fusion } : {}),
        ...(opts.managedParallel === undefined
          ? {}
          : { managedParallel: opts.managedParallel }),
      });
    } catch (err) {
      this.refuse(wrapLlmConfigError(err));
      return;
    }
    try {
      if (leg !== resolved.activeTextProvider) {
        await this.deps.runtime.providerRegistry.setActive(leg);
      }
    } catch (err) {
      this.deps.bus.emit({
        type: "runtime_info",
        line: `run mode: saved, but switching to "${leg}" failed — ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    }
    if (opts.stillWanted && !opts.stillWanted()) return;
    this.deps.providers.refresh();
    if (mode !== "local") void this.deps.providers.ensureInlineModels(leg);
    const now = this.current();
    this.deps.bus.emit({
      type: "runtime_info",
      line: `run mode: ${describeRunMode(now)}`,
    });
    if (workerNotice !== null) {
      this.deps.bus.emit({ type: "composer_notice", text: workerNotice.line });
      this.deps.bus.emit({
        type: "runtime_info",
        line: `fusion: ${workerNotice.line}`,
      });
    }
    // Only on the way IN. Re-applying fusion to change the orchestrator
    // is not a moment that needs the mode explained again.
    if (now.effective === "fusion" && rm.effective !== "fusion") {
      this.deps.bus.emit({
        type: "system_message",
        text: describeFusionIntro(now),
      });
    }
    // A mode whose legs land on the managed daemon takes ownership of
    // one already running — the provider swap above reaches the same
    // adoption, but a mode change that keeps the active provider (cloud
    // → fusion with that cloud as orchestrator) swaps nothing.
    const adopted = this.deps.localModels.adoptDaemonForRoute();
    if (now.effective === "fusion" && !adopted) {
      const local = getConfig().localModels;
      if (local.mode === "managed" && local.managed.modelId) {
        // Fire-and-forget: the daemon reports its own progress lines.
        void this.deps.localModels.startDaemon();
      }
    }
  }

  /**
   * Trade the two legs: the orchestrator provider becomes the worker
   * provider and back. One write, through `setMode`, so the pins and
   * `llm.activeTextProvider` move together — the active provider must
   * follow the orchestrator or the next read drops out of fusion.
   *
   * The informational model pins ride along. They are per-leg labels
   * (`orchestratorModel` / `workerModel`), so leaving them where they
   * were would make both halves of the composer name the wrong side.
   * The TUI never writes them, but a hand-edited config may.
   */
  async swapLegs(): Promise<void> {
    const resolved = resolveLlmConfig(getConfig());
    const rm = resolveRunMode(resolved);
    if (rm.stored !== "fusion") {
      this.refuse("swap needs fusion — pick it first (`/runmode fusion`)");
      return;
    }
    const orchestrator = rm.orchestratorProviderId;
    const worker = rm.workerProviderId;
    if (orchestrator === null || worker === null || orchestrator === worker) {
      this.refuse(
        describeRunModeDegradation({
          reason: "no-second-provider",
          requested: "fusion",
        }),
      );
      return;
    }
    const pinned = resolved.runMode?.fusion;
    await this.setMode("fusion", {
      fusion: {
        orchestratorProvider: worker,
        workerProvider: orchestrator,
        orchestratorModel: pinned?.workerModel,
        workerModel: pinned?.orchestratorModel,
      },
    });
  }

  /**
   * The worker count, and with it the llama-server slot count. A daemon
   * that is already up keeps the slot count it was launched with, so the
   * notice says how to apply the new one — a silent write here would
   * leave N workers queueing on the old slots with nothing on screen to
   * explain why. A slot count the user pinned is left as it is
   * (ATO-1541), and the notice says so instead.
   */
  setWorkers(workers: number): void {
    const before = getConfig().localModels.managed.parallel;
    try {
      setFusionWorkersInConfig(workers);
    } catch (err) {
      this.refuse(err instanceof Error ? err.message : String(err));
      return;
    }
    this.deps.providers.refresh();
    const after = getConfig().localModels;
    const kept = after.managed.parallel !== workers;
    const applyHint = after.mode !== "managed"
      ? ""
      : kept
      ? `. The local model keeps the ${String(after.managed.parallel)} parallel slot${after.managed.parallel === 1 ? "" : "s"} you set (localModels.managed.parallel).`
      : before !== workers
        ? ` — restart the local daemon (Manage › LLM › Local, \`s\`) to apply --parallel ${workers}`
        : "";
    this.deps.bus.emit({
      type: "runtime_info",
      line: `fusion: ${workers} worker${workers === 1 ? "" : "s"}${applyHint}`,
    });
  }

  /** `/runmode role ...`: one Fusion role, written without touching the mode. */
  setRole(role: FusionRole, pin: FusionRolePin): void {
    try {
      setFusionRoleInConfig(role, pin);
    } catch (err) {
      this.refuse(err instanceof Error ? err.message : String(err));
      return;
    }
    this.deps.providers.refresh();
    this.deps.bus.emit({
      type: "runtime_info",
      line: `fusion role ${describeFusionRole(this.current(), role)}`,
    });
  }

  /** `/runmode autoplace on [provider] | off` (ATO-2817), in `run-mode-auto-place.ts`. */
  setAutoPlace(on: boolean, providerId?: string): void {
    applyAutoPlaceCommand(
      { bus: this.deps.bus, refresh: () => this.deps.providers.refresh(), current: () => this.current() },
      on,
      providerId,
    );
  }

  /** `/runmode roles`: every role and the model it runs. */
  listRoles(): void {
    this.deps.bus.emit({ type: "system_message", text: describeFusionRoles(this.current()) });
  }

  /**
   * A cloud provider that could actually answer: credentials first, so
   * switching to fusion does not pin an entry whose key was never added
   * and then fail on the first turn. Falls back to any cloud entry —
   * the pre-flight has already said whether one is usable.
   */
  private firstUsableCloudProvider(resolved: ResolvedLlmConfig): string | null {
    // An embedding-only entry is not a candidate: it cannot answer chat.
    const cloud = resolved.providers.filter(
      (p) => p.kind !== LOCAL_PROVIDER_KIND && !entryHasNoChatModel(p),
    );
    const keyed = cloud.find(
      (p) => Boolean(resolveLlmProviderApiKey(p)) || usesExternalCliAuth(p),
    );
    return (keyed ?? cloud[0])?.id ?? null;
  }

  /**
   * The cloud or Fusion pick that found no cloud provider (ATO-1460).
   * Besides the usual notice it leaves one chat line with an
   * `[add cloud provider]` button: the composer notice is gone in a few
   * seconds, and the way out should stay on screen until it is taken.
   */
  private refuseNoCloudProvider(mode: RunModeName): void {
    const line = describeRunModeDegradation({
      reason: "no-cloud-provider",
      requested: mode,
    });
    this.refuse(line);
    this.deps.bus.emit({
      type: "system_message",
      text: line,
      action: "add-cloud-provider",
    });
  }

  private refuse(line: string): void {
    this.deps.bus.emit({ type: "composer_notice", text: line });
    this.deps.bus.emit({ type: "runtime_info", line: `run mode: ${line}` });
  }
}
