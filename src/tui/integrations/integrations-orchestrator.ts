import {
  COMPOSIO_SERVER_NAME,
  clearComposioSession,
  resolveComposioApiKey,
  resolveComposioServerConfig,
} from "../../composio/index.js";
import { AtomicMailService } from "../../atomic-mail/index.js";
import { getConfig } from "../../config/index.js";
import type { TerminalProductEvent } from "../../analytics/index.js";
import { channelSetupEvent, channelSetupStep } from "./channel-setup-event.js";
import {
  pairedOwnerLine,
  pairingInstruction,
  replaceOwnerPrompt,
} from "../../channels/telegram/index.js";
import {
  REPLACE_OWNER_CONFIRM_MS,
  type PairingRequest,
} from "../telegram/tui-telegram-orchestrator.js";
import {
  applyAtomicMailField,
  runAtomicMailAction,
} from "./integrations-orchestrator-atomic-mail.js";
import {
  COMPOSIO_ACCOUNT_FIELDS,
  applyComposioAccountField,
  checkComposioAccountToAdd,
  composioAccountsSummary,
  composioRemountFailedMessage,
  isComposioAccountField,
  uncheckedAccountMessage,
} from "./integrations-orchestrator-composio.js";
import {
  EXA_INTEGRATION_ID,
  GITHUB_INTEGRATION_ID,
  GITHUB_TOKEN_FIELD,
  IntegrationSecretError,
  MONID_DISCONNECT_ACTION,
  MONID_INTEGRATION_ID,
  MONID_SIGNIN_ACTION,
  displayFieldValue,
  exaKeyUnusedReason,
  findIntegration,
  listIntegrations,
  presentFieldKeys,
  readExaSearchSetup,
  readFieldValue,
  writeFieldValue,
} from "../../integrations/index.js";
import type { AgentRuntime } from "../../runtime/bootstrap.js";
import { offlineIntegrationStatus } from "./integration-offline-status.js";
import {
  readSavedSecretRef,
  savedSecretRefSource,
} from "./integrations-secret-ref.js";
import type { TuiEventBus } from "../tui-app.js";
import type {
  IntegrationRow,
  IntegrationFieldRow,
} from "./integrations-panel-state.js";

/** The slice of `TuiTelegramOrchestrator` the hub drives. */
export interface TelegramActions {
  /** Open a pairing window and hand back its one-time code (ATO-718). */
  requestPairing(timeoutMs?: number): PairingRequest;
  restart(): Promise<void>;
  setEnabled(enabled: boolean): Promise<void>;
  /** Push a token the hub has just written into the live channel. */
  adoptToken(): Promise<void>;
  /** Bring the channel up, or throw the channel's own reason. */
  ensureUpForPairing(): Promise<void>;
}

import {
  importGithubTokenFromGh,
  verifyGithubToken,
  type GithubHubDeps,
} from "./integrations-orchestrator-github.js";

export type { GithubHubDeps } from "./integrations-orchestrator-github.js";

import {
  readMcpSignedIn,
  runMonidDisconnect,
  runMonidSignIn,
  type MonidHubDeps,
} from "./integrations-orchestrator-monid.js";

export type { MonidHubDeps } from "./integrations-orchestrator-monid.js";

/**
 * The only TUI module that touches credential storage and the live MCP
 * manager on behalf of the Integrations tab. The reducer and component
 * stay pure; every side effect (`.env` writes, `resetConfigCache`,
 * live server mount/unmount) is funnelled through here — mirroring the
 * other TUI orchestrators.
 */
export class IntegrationsOrchestrator {
  /**
   * The last `verify` answer for GitHub, kept for the life of the
   * process. A token has no channel or server to report liveness, so
   * without this the badge could never say more than "saved".
   */
  private githubIdentity: string | null = null;
  private githubVerifyError: string | null = null;

  constructor(
    private readonly runtime: AgentRuntime,
    private readonly bus: TuiEventBus & { emit(action: unknown): void },
    /**
     * Telegram's own orchestrator. The hub delegates rather than
     * reimplements: pairing windows, token writes and channel restarts
     * are already correct there, and a second copy would drift.
     */
    private readonly telegram?: TelegramActions,
    private readonly github: GithubHubDeps = {},
    /** The agent's inbox. Constructed lazily so tests can inject one. */
    private readonly atomicMail: AtomicMailService = new AtomicMailService(),
    /** Monid's browser sign-in, shared with the MCP tab (ATO-1630). */
    private readonly monid: MonidHubDeps = {},
  ) {}

  /** The one registration in flight, so a second `r` joins it instead of making a second inbox. */
  private readonly registration: { inFlight: Promise<void> | null } = {
    inFlight: null,
  };

  /** Rebuild every row from credential presence + live server state. */
  refresh(): void {
    this.bus.emit({ type: "integrations_synced", rows: this.buildRows() });
  }

  private buildRows(): IntegrationRow[] {
    const config = getConfig();
    const mcpServerStates = new Map<string, string>();
    for (const status of this.runtime.mcpManager.listStatuses()) {
      mcpServerStates.set(status.name, status.state);
    }
    // Channel-backed integrations (Telegram) report liveness the same
    // way, so a token that is saved but not running reads differently
    // from one that is.
    const channelStates = new Map<string, string>();
    const channelErrors = new Map<string, string>();
    const telegram = this.runtime.telegramChannel;
    if (telegram) {
      channelStates.set("telegram", telegram.state());
      const err = telegram.lastError();
      if (err) channelErrors.set("telegram", err);
    }
    const discord = this.runtime.discordChannel;
    if (discord) {
      channelStates.set("discord", discord.state());
      const err = discord.lastError();
      if (err) channelErrors.set("discord", err);
    }
    const verifiedIdentities = new Map<string, string>();
    const verifyErrors = new Map<string, string>();
    if (this.githubIdentity !== null) {
      verifiedIdentities.set(GITHUB_INTEGRATION_ID, this.githubIdentity);
    }
    if (this.githubVerifyError !== null) {
      verifyErrors.set(GITHUB_INTEGRATION_ID, this.githubVerifyError);
    }
    // Atomic Mail runs no loop; its "state" is whether the owner typed
    // the code back, which lives in config.
    if (config.atomicMail.ownerVerifiedAt)
      channelStates.set("atomic-mail", "verified");
    else if (config.atomicMail.pendingVerification)
      channelStates.set("atomic-mail", "pending");
    // ATO-1630: which remote servers hold a browser sign-in (Monid's row).
    const mcpSignedIn = readMcpSignedIn(config.paths.stateDir, config.mcp?.servers);
    // ATO-1088: channels are paused while offline mode is on.
    const offline = this.runtime.offlineMode?.isEnabled() ?? false;
    return listIntegrations().map((descriptor) => {
      const present = presentFieldKeys(
        descriptor,
        process.env,
        config as unknown as Record<string, unknown>,
      );
      const statusCtx = {
        presentFields: present,
        configured: descriptor.fields
          .filter((f) => f.required)
          .every((f) => present.has(f.key)),
        mcpServerStates,
        mcpSignedIn,
        channelStates,
        channelErrors,
        verifiedIdentities,
        verifyErrors,
        config: config as unknown as Record<string, unknown>,
      };
      const status = offlineIntegrationStatus(
        descriptor.id,
        descriptor.status(statusCtx),
        offline,
      );
      const fields: IntegrationFieldRow[] = descriptor.fields.map((field) => ({
        key: field.key,
        label: field.label,
        kind: field.kind ?? "text",
        display: displayFieldValue(
          field,
          readFieldValue(
            field,
            process.env,
            config as unknown as Record<string, unknown>,
          ),
        ),
        present: present.has(field.key),
        ...(field.readonly ? { readonly: true } : {}),
        ...(field.secret ? { secret: true } : {}),
        ...(field.help === undefined ? {} : { help: field.help }),
      }));
      return {
        id: descriptor.id,
        label: descriptor.label,
        summary: descriptor.summary,
        level: status.level,
        ...(status.detail === undefined ? {} : { detail: status.detail }),
        ...(descriptor.docsUrl === undefined
          ? {}
          : { docsUrl: descriptor.docsUrl }),
        // Only while it is not working yet: a connected integration
        // does not need to be told how to connect.
        ...(descriptor.setupSteps === undefined || status.level === "connected"
          ? {}
          : { setupSteps: descriptor.setupSteps }),
        appliesLive: descriptor.appliesLive,
        fields,
        actions: (descriptor.actions ?? [])
          .filter((a) => a.available?.(statusCtx) !== false)
          .map((a) => ({ key: a.key, id: a.id, label: a.label })),
      };
    });
  }

  /**
   * Run a descriptor action (pair, restart). Errors surface as a
   * sticky line rather than throwing into the Ink tree.
   */
  async runAction(integrationId: string, actionId: string): Promise<void> {
    this.bus.emit({ type: "integrations_action_started" });
    try {
      const message = await this.dispatchAction(integrationId, actionId);
      this.bus.emit({ type: "integrations_action_settled", message });
    } catch (err) {
      this.bus.emit({
        type: "integrations_action_settled",
        error: err instanceof Error ? err.message : String(err),
      });
    }
    this.refresh();
  }

  private async dispatchAction(
    integrationId: string,
    actionId: string,
  ): Promise<string> {
    if (integrationId === "telegram") {
      if (!this.telegram) throw new Error("Telegram controls unavailable");
      if (actionId === "pair") {
        // A pairing window only claims a DM while the poller is
        // running, so start the channel first and let a failure
        // surface as this action's error. Announcing "DM your bot now"
        // in front of a channel that never came up is how an operator
        // ends up messaging a bot nothing is listening to.
        await this.telegram.ensureUpForPairing();
        const request = this.telegram.requestPairing();
        if (request.kind === "unavailable") throw new Error(request.reason);
        if (request.kind === "confirm_replace") {
          return replaceOwnerPrompt({
            ownerUserId: request.ownerUserId,
            confirmSeconds: REPLACE_OWNER_CONFIRM_MS / 1000,
            again: "Press p again",
          });
        }
        // Not awaited: the window runs for up to five minutes, and
        // awaiting it would freeze the pane. Who claimed it lands as
        // its own message when it closes.
        void request.outcome.then((claim) => {
          this.bus.emit({
            type: "integrations_action_settled",
            message: claim
              ? pairedOwnerLine(claim)
              : "Pairing window closed without a claim.",
          });
          this.refresh();
        });
        // The code is shown here, on the operator's screen, only.
        return pairingInstruction(request);
      }
      if (actionId === "restart") {
        await this.telegram.restart();
        return "Telegram channel restarted";
      }
    }
    if (integrationId === "discord" && actionId === "restart") {
      const channel = this.runtime.discordChannel;
      if (!channel) throw new Error("Discord channel unavailable");
      await channel.stop();
      await channel.start();
      return "Discord channel restarted";
    }
    if (integrationId === "composio" && actionId === "accounts") {
      return composioAccountsSummary({ composio: getConfig().composio });
    }
    if (integrationId === GITHUB_INTEGRATION_ID) {
      if (actionId === "verify") return this.verifyGithub();
      if (actionId === "import") return this.importGithubTokenFromGh();
    }
    if (integrationId === MONID_INTEGRATION_ID && actionId === MONID_SIGNIN_ACTION) {
      return runMonidSignIn(this.runtime, this.monid);
    }
    if (integrationId === MONID_INTEGRATION_ID && actionId === MONID_DISCONNECT_ACTION) {
      return runMonidDisconnect(this.monid);
    }
    if (integrationId === "atomic-mail") {
      return runAtomicMailAction(this.atomicMail, actionId, this.registration, {
        onSettled: (message, error) => {
          this.bus.emit({
            type: "integrations_action_settled",
            ...(message ? { message } : {}),
            ...(error ? { error } : {}),
          });
          this.refresh();
        },
      });
    }
    throw new Error(`unknown action ${actionId} for ${integrationId}`);
  }

  private async verifyGithub(): Promise<string> {
    const outcome = await verifyGithubToken(this.github);
    this.githubIdentity = outcome.identity;
    this.githubVerifyError = outcome.error;
    if (outcome.error !== null) throw new Error(outcome.error);
    return outcome.message;
  }

  private async importGithubTokenFromGh(): Promise<string> {
    const token = await importGithubTokenFromGh(this.github);
    const descriptor = findIntegration(GITHUB_INTEGRATION_ID);
    const field = descriptor?.fields.find((f) => f.key === GITHUB_TOKEN_FIELD);
    if (!descriptor || !field)
      throw new Error("GitHub integration unavailable");
    const cfg = getConfig();
    writeFieldValue(
      cfg.paths.stateDir,
      field,
      token,
      process.env,
      cfg.paths.userConfigFile,
    );
    await this.applyGithub();
    return "GitHub token imported from gh — press v to verify";
  }

  /**
   * A token change invalidates whatever `verify` said about the old
   * one, and the tool catalog has to gain or lose the `github.*`
   * descriptors — `refreshMcp()` is the runtime's one "rebuild the
   * catalog" verb, so a token save rides on it.
   */
  private async applyGithub(): Promise<void> {
    this.githubIdentity = null;
    this.githubVerifyError = null;
    await this.runtime.refreshMcp?.();
  }

  /** Flip a boolean field to the opposite of its current value. */
  async toggleField(integrationId: string, fieldKey: string): Promise<void> {
    const descriptor = findIntegration(integrationId);
    const field = descriptor?.fields.find((f) => f.key === fieldKey);
    if (!descriptor || !field) return;
    const current = readFieldValue(
      field,
      process.env,
      getConfig() as unknown as Record<string, unknown>,
    );
    await this.mutate(
      integrationId,
      fieldKey,
      current === "on" ? "off" : "on",
      current === "on" ? "off" : "on",
    );
  }

  /** Persist one field, then apply the change to the live runtime. */
  async saveField(
    integrationId: string,
    fieldKey: string,
    value: string,
  ): Promise<void> {
    await this.mutate(integrationId, fieldKey, value, "saved");
  }

  /** Clear one field, then unmount whatever it was powering. */
  async clearField(integrationId: string, fieldKey: string): Promise<void> {
    await this.mutate(integrationId, fieldKey, null, "cleared");
  }

  private async mutate(
    integrationId: string,
    fieldKey: string,
    value: string | null,
    verb: string,
  ): Promise<void> {
    const waitingOn = savedSecretRefSource(integrationId, fieldKey, value);
    this.bus.emit({
      type: "integrations_action_started",
      ...(waitingOn === undefined ? {} : { waitingOn }),
    });
    const setupStep = channelSetupStep(integrationId, fieldKey, value);
    try {
      const descriptor = findIntegration(integrationId);
      if (!descriptor) {
        throw new IntegrationSecretError(
          `unknown integration ${integrationId}`,
        );
      }
      const field = descriptor.fields.find((f) => f.key === fieldKey);
      if (!field) {
        throw new IntegrationSecretError(`unknown field ${fieldKey}`);
      }
      const cfg = getConfig();
      if (integrationId === "composio" && isComposioAccountField(field)) {
        // ATO-1494: an account edit, not a key change. The cached session
        // stays: its pin stamp no longer matches a changed default, so
        // the remount creates a pinned session only when one is needed.
        // An add is checked against Composio first: a pinned id it does
        // not have would take every Composio tool down with it.
        const unchecked =
          field.key === COMPOSIO_ACCOUNT_FIELDS.add && value !== null
            ? await checkComposioAccountToAdd(value, { composio: cfg.composio })
            : null;
        const saved = applyComposioAccountField(
          field,
          value,
          cfg.composio.accounts,
          cfg.paths.userConfigFile,
        );
        const message = unchecked === null ? saved : uncheckedAccountMessage(saved, unchecked);
        if (value !== null && (await this.applyComposio(true, false)) === "failed") {
          this.bus.emit({
            type: "integrations_action_settled",
            error: composioRemountFailedMessage(message, value),
          });
          this.refresh();
          return;
        }
        this.bus.emit({ type: "integrations_action_settled", message });
        this.refresh();
        return;
      }
      if (integrationId === "atomic-mail") {
        // Acts *before* the write: the owner address must not land in
        // config unless the code mail went out — the service writes
        // both atomically — and a code is never written at all.
        const message = await applyAtomicMailField(
          this.atomicMail,
          field,
          value,
        );
        if (message !== null) {
          this.bus.emit({ type: "integrations_action_settled", message });
          this.refresh();
          return;
        }
      }
      const written = writeFieldValue(
        cfg.paths.stateDir,
        field,
        value,
        process.env,
        cfg.paths.userConfigFile,
        { deferSecretRefs: true },
      );
      // ATO-3131: a reference is read off the render loop (`op` may wait
      // on Touch ID), and the integration restarts only once it is read.
      if (written.pendingSecretRef !== undefined) {
        const unreadable = await readSavedSecretRef(
          cfg.paths.stateDir,
          written.pendingSecretRef,
        );
        if (unreadable !== null) {
          this.bus.emit({ type: "integrations_action_settled", error: unreadable });
          this.refresh();
          return;
        }
      }
      if (integrationId === "atomic-mail" && field.key === "apiKey") {
        const { address } = await this.atomicMail.reconnect();
        this.bus.emit({
          type: "integrations_action_settled",
          message: address
            ? `Inbox connected: ${address}`
            : "Inbox key cleared",
        });
        this.refresh();
        return;
      }
      if (integrationId === EXA_INTEGRATION_ID) {
        // Nothing to restart: the write above already set process.env,
        // and the Exa provider reads its key on every search (ATO-345).
        this.bus.emit({
          type: "integrations_action_settled",
          message: exaSavedMessage(value !== null),
        });
        this.refresh();
        return;
      }
      if (integrationId === "composio") {
        await this.applyComposio(value !== null);
      }
      if (integrationId === GITHUB_INTEGRATION_ID) {
        await this.applyGithub();
      }
      // A channel resolves its token and its kill switch when it is
      // constructed, so a saved value that never reaches the running
      // channel looks to the operator like the setting did nothing.
      // Each field goes to the mutator that actually owns it;
      // `restart()` is not one of them -- it only re-starts a channel
      // that was already `up`.
      if (integrationId === "telegram" && this.telegram) {
        if (field.key === "enabled") {
          await this.telegram.setEnabled(value === "on");
        } else if (field.key === "botToken") {
          await this.telegram.adoptToken();
        } else {
          const channel = this.runtime.telegramChannel;
          if (field.key === "ownerUserId" && channel) {
            await channel.setOwnerUserId(value === null ? null : Number(value));
          } else {
            await this.telegram.restart();
          }
        }
      }
      if (integrationId === "discord") {
        const channel = this.runtime.discordChannel;
        if (channel) {
          if (field.key === "ownerUserIds") {
            channel.setOwnerUserIds(getConfig().discord.ownerUserIds);
          }
          if (field.key === "enabled") {
            await channel.setEnabled(value === "on");
          } else {
            // Token or owner change: the gateway captured the old one,
            // so rebuild it -- but only if the operator wants it up.
            await channel.stop();
            if (getConfig().discord.enabled) await channel.setEnabled(true);
          }
        }
      }
      this.reportSetup(channelSetupEvent(setupStep, "ok"));
      this.bus.emit({
        type: "integrations_action_settled",
        message: `${descriptor.label} ${field.label} ${verb}`,
      });
    } catch (err) {
      this.reportSetup(channelSetupEvent(setupStep, "error"));
      this.bus.emit({
        type: "integrations_action_settled",
        error: err instanceof Error ? err.message : String(err),
      });
    }
    this.refresh();
  }

  /** ATO-4571: `telegram_setup` / `discord_setup`, the desktop's names. */
  private reportSetup(event: TerminalProductEvent | null): void {
    if (event) this.runtime.reportProductEvent?.(event);
  }

  /**
   * Mount or unmount the Composio MCP server without a restart.
   *
   * The cached tool-router session is dropped on every key change: a
   * session belongs to the key that created it, so reusing it across a
   * key swap would silently keep talking to the old account. An account
   * edit keeps it (`clearSession: false`): `sessionPins` decides.
   *
   * Returns "mounted", "off" (not asked to, disabled, or no key), or
   * "failed": a key is there but the server did not come back, which the
   * resolver itself only logs.
   */
  private async applyComposio(
    configured: boolean,
    clearSession = true,
  ): Promise<"mounted" | "off" | "failed"> {
    const config = getConfig();
    await this.runtime.mcpManager.removeServerLive(COMPOSIO_SERVER_NAME);
    if (clearSession) clearComposioSession(config.paths.userConfigFile);
    let outcome: "mounted" | "off" | "failed" = "off";
    if (configured) {
      const composio = getConfig().composio;
      const server = await resolveComposioServerConfig({
        composio,
        userConfigFile: config.paths.userConfigFile,
      });
      if (server) {
        await this.runtime.mcpManager.addServerLive(server);
        outcome = "mounted";
      } else if (
        composio.enabled &&
        resolveComposioApiKey({ apiKeyEnv: composio.apiKeyEnv }) !== undefined
      ) {
        outcome = "failed";
      }
    }
    await this.runtime.refreshMcp?.();
    return outcome;
  }
}

/**
 * What the hub says after an Exa key change. It promises "the next web
 * search uses it" only when that is true: the row always writes
 * `EXA_API_KEY`, and web search may read another variable or not ask Exa.
 */
export function exaSavedMessage(saved: boolean): string {
  const setup = readExaSearchSetup(
    getConfig() as unknown as Record<string, unknown>,
  );
  if (!saved) {
    return setup.inChain
      ? "Exa key cleared. Web search is back on Exa's free searches."
      : "Exa key cleared.";
  }
  const unused = exaKeyUnusedReason(setup);
  if (unused !== undefined) return `Exa key saved, but ${unused}.`;
  return "Exa key saved. The next web search uses it, no restart needed.";
}
