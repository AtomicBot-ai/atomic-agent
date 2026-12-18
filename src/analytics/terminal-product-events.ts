import { APPROVAL_CATEGORY_LABELS } from "../approval/approval-level.js";
import type { AnalyticsClient } from "./analytics-client.js";
import {
  modelDownloadEventProperties,
  type ModelDownloadEvent,
} from "./model-download-event-properties.js";

/**
 * Product events the terminal sends where the desktop already has one
 * (ATO-4571). Same event names and property names as
 * desktop/main/analytics/catalog.ts, so a dashboard unions both and splits
 * them by the `surface` the client stamps on every event (`tui` here).
 *
 * Every property is a fixed word, a boolean or a small number: never a
 * path, a name the operator typed, a token, a tool argument or any text.
 * Each value is checked here against its closed list; anything outside it
 * is sent as the list's fallback (or the event is dropped), so a caller
 * bug cannot leak content through these events.
 */

/** How an approval prompt was answered (desktop `approval_answered.choice`). */
export type ApprovalChoice =
  | "allow_once"
  | "allow_in_chat"
  | "allow_always"
  | "deny"
  | "abort"
  | "deny_with_text";

/**
 * Where the TUI's working folder came from at launch. Terminal only: the
 * desktop sends `workspace_chosen` with no properties when a folder is
 * picked in its chooser; the terminal picks its folder at launch, so the
 * event says how.
 */
export type WorkspaceChosenVia = "flag" | "restored" | "shell";

/** A Telegram or Discord setup step (desktop `telegram_setup.step`). */
export type ChannelSetupStep =
  | "enable"
  | "token_saved"
  | "token_cleared"
  | "owner_cleared";

export type TerminalProductEvent =
  | { name: "approval_answered"; choice: ApprovalChoice; category: string; level?: number }
  | { name: "workspace_chosen"; via: WorkspaceChosenVia }
  | { name: "task_created"; kind: "cron" | "interval" | "at" }
  | { name: "task_action"; action: "run" | "cancel" }
  | { name: "telegram_setup" | "discord_setup"; step: ChannelSetupStep; result: "ok" | "error" }
  | { name: "mcp_server_added"; result: "ok" | "error" }
  | { name: "mcp_server_action"; action: "toggle" | "restart" | "remove" }
  | { name: "skill_installed"; result: "ok" | "error"; riskAcknowledged: boolean }
  | { name: "skill_action"; action: "enable" | "disable" | "remove" }
  | ModelDownloadEvent;

const CHOICES: readonly ApprovalChoice[] = [
  "allow_once", "allow_in_chat", "allow_always", "deny", "abort", "deny_with_text",
];
const WORKSPACE_VIA: readonly WorkspaceChosenVia[] = ["flag", "restored", "shell"];
const TASK_KINDS = ["cron", "interval", "at"] as const;
const TASK_ACTIONS = ["run", "cancel"] as const;
const SETUP_STEPS: readonly ChannelSetupStep[] = [
  "enable", "token_saved", "token_cleared", "owner_cleared",
];
const RESULTS = ["ok", "error"] as const;
const MCP_ACTIONS = ["toggle", "restart", "remove"] as const;
const SKILL_ACTIONS = ["enable", "disable", "remove"] as const;

function oneOf<T extends string>(list: readonly T[], value: string): T | null {
  return (list as readonly string[]).includes(value) ? (value as T) : null;
}

/** A category the approval gate knows, else `other` (desktop does the same). */
function approvalCategory(value: string): string {
  return Object.prototype.hasOwnProperty.call(APPROVAL_CATEGORY_LABELS, value)
    ? value
    : "other";
}

/** The event's properties, or `null` when a value is outside its list. */
export function terminalProductEventProperties(
  event: TerminalProductEvent,
): Record<string, string | number | boolean> | null {
  switch (event.name) {
    case "approval_answered": {
      const choice = oneOf(CHOICES, event.choice);
      if (choice === null) return null;
      const level =
        event.level !== undefined && Number.isInteger(event.level) && event.level >= 0 && event.level <= 9
          ? event.level
          : undefined;
      return {
        choice,
        category: approvalCategory(event.category),
        ...(level !== undefined ? { level } : {}),
      };
    }
    case "workspace_chosen": {
      const via = oneOf(WORKSPACE_VIA, event.via);
      return via === null ? null : { via };
    }
    case "task_created": {
      const kind = oneOf(TASK_KINDS, event.kind);
      return kind === null ? null : { kind };
    }
    case "task_action": {
      const action = oneOf(TASK_ACTIONS, event.action);
      return action === null ? null : { action };
    }
    case "telegram_setup":
    case "discord_setup": {
      const step = oneOf(SETUP_STEPS, event.step);
      const result = oneOf(RESULTS, event.result);
      return step === null || result === null ? null : { step, result };
    }
    case "mcp_server_added": {
      const result = oneOf(RESULTS, event.result);
      return result === null ? null : { result };
    }
    case "mcp_server_action": {
      const action = oneOf(MCP_ACTIONS, event.action);
      return action === null ? null : { action };
    }
    case "skill_installed": {
      const result = oneOf(RESULTS, event.result);
      return result === null
        ? null
        : { result, risk_acknowledged: event.riskAcknowledged === true };
    }
    case "skill_action": {
      const action = oneOf(SKILL_ACTIONS, event.action);
      return action === null ? null : { action };
    }
    case "model_download_started":
    case "model_download_finished":
      return modelDownloadEventProperties(event);
    default:
      return null;
  }
}

/**
 * Send one terminal product event. Drops an event whose values fall
 * outside their lists. No-ops when analytics is disabled (`client` null);
 * the client itself drops events in offline mode and under the kill
 * switches.
 */
export function captureTerminalProductEvent(
  client: AnalyticsClient | null,
  event: TerminalProductEvent,
): void {
  if (!client) return;
  const properties = terminalProductEventProperties(event);
  if (properties === null) return;
  client.capture(event.name, properties);
}
