import type { SecretRefSource } from "../../config/saved-secret-refs.js";
import type { IntegrationStatusLevel } from "../../integrations/index.js";

/**
 * UI state for the "Integrations" tab — the one place an operator puts
 * third-party credentials (Composio today; Telegram and Discord next).
 *
 * The orchestrator pushes rows in through `integrations_synced`; the
 * reducer only folds actions and never touches `.env`, config or the
 * runtime.
 */

/** One field as rendered in the detail view. */
export interface IntegrationActionRow {
  key: string;
  id: string;
  label: string;
}

export interface IntegrationFieldRow {
  key: string;
  label: string;
  /** `"boolean"` rows toggle with enter instead of opening an editor. */
  kind: "text" | "boolean" | "list";
  /** Already masked when the field is a secret — never the raw value. */
  display: string;
  present: boolean;
  /** Shown, never edited or cleared. */
  readonly?: boolean;
  /** Masked in the edit buffer too, not only once saved. */
  secret?: boolean;
  help?: string;
}

/** One integration as rendered in the list view. */
export interface IntegrationRow {
  id: string;
  label: string;
  summary: string;
  level: IntegrationStatusLevel;
  detail?: string;
  docsUrl?: string;
  /** Walkthrough for an integration that is not connected yet. */
  setupSteps?: readonly string[];
  appliesLive: boolean;
  fields: readonly IntegrationFieldRow[];
  actions: readonly IntegrationActionRow[];
}

export type IntegrationsPanelMode = "list" | "detail" | "edit";

export interface IntegrationsPanelState {
  mode: IntegrationsPanelMode;
  rows: readonly IntegrationRow[];
  /** Index into `rows`. Clamped by the reducer, never out of range. */
  selected: number;
  /** Index into the selected row's `fields`, used in detail/edit. */
  selectedField: number;
  /**
   * In-progress value for the field being edited. Held in plain text,
   * but a secret field renders it as bullets while typing, and it is
   * never logged or persisted anywhere but `<stateDir>/.env`.
   */
  editBuffer: string;
  /** True while a save / clear is in flight. */
  busy: boolean;
  /** The secret manager a busy save is reading a reference from (ATO-3135). */
  waitingOn: SecretRefSource | null;
  message: string | null;
  lastError: string | null;
}

export function createInitialIntegrationsPanelState(): IntegrationsPanelState {
  return {
    mode: "list",
    rows: [],
    selected: 0,
    selectedField: 0,
    editBuffer: "",
    busy: false,
    waitingOn: null,
    message: null,
    lastError: null,
  };
}

/** The row under the cursor, or `undefined` when the list is empty. */
export function selectedRow(
  state: IntegrationsPanelState,
): IntegrationRow | undefined {
  return state.rows[state.selected];
}

/** The field under the cursor in detail/edit mode. */
export function selectedField(
  state: IntegrationsPanelState,
): IntegrationFieldRow | undefined {
  return selectedRow(state)?.fields[state.selectedField];
}
