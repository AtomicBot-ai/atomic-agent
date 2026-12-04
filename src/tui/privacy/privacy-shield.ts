/**
 * Privacy Shield (ATO-1082) as the Privacy tab sees it. The switch and
 * the counter belong to the agent (`runtime.privacyShield`, ATO-1081):
 * this file only reads them. An agent build without it reports
 * `supported: false` and the tab says so instead of drawing a toggle
 * that does nothing. Same shape as `offline-mode.ts`.
 */

import {
  readPrivacyNamesControl,
  snapshotPrivacyNames,
  type NamesPanelState,
  type PrivacyNamesControl,
} from "./privacy-names.js";

export interface PrivacyShieldControl {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): Promise<void>;
  stats(sessionId?: string): { masked: number; sessions: number; session?: { masked: number } };
  /** Names, addresses and organisations (ATO-2527); absent in older agents. */
  readonly localNames?: PrivacyNamesControl;
  /** Whether the active chat provider is covered (ATO-3029); absent in older agents. */
  coverage?(): { shielded: boolean; provider: string | null };
}

export interface ShieldPanelState {
  supported: boolean;
  enabled: boolean;
  /** Distinct values masked in this agent process; null when unreadable. */
  masked: number | null;
  /** The same for the active chat, when the tab knows which one it is. */
  sessionMasked: number | null;
  /** The names switch (ATO-2527); absent when the agent has none. */
  names?: NamesPanelState;
  /**
   * The active chat provider when Privacy Shield does not wrap it (a
   * vendor CLI such as Claude Code or Codex, ATO-2808), else `null`: an older
   * agent, or one whose coverage could not be read, promises nothing.
   */
  uncovered: string | null;
}

export function createInitialShieldPanelState(): ShieldPanelState {
  return { supported: false, enabled: false, masked: null, sessionMasked: null, uncovered: null };
}

/** `runtime.privacyShield`, or `null` when this build has none or it is malformed. */
export function readPrivacyShieldControl(runtime: unknown): PrivacyShieldControl | null {
  if (!runtime || typeof runtime !== "object") return null;
  const control = (runtime as { privacyShield?: unknown }).privacyShield;
  if (!control || typeof control !== "object") return null;
  const c = control as Partial<Record<keyof PrivacyShieldControl, unknown>>;
  if (
    typeof c.isEnabled !== "function" ||
    typeof c.setEnabled !== "function" ||
    typeof c.stats !== "function"
  ) {
    return null;
  }
  return control as PrivacyShieldControl;
}

function count(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
}

/** Snapshot the control into the panel slice. Never throws. */
export function snapshotPrivacyShield(
  control: PrivacyShieldControl | null,
  sessionId?: string,
): ShieldPanelState {
  if (!control) return createInitialShieldPanelState();
  let enabled = false;
  let masked: number | null = null;
  let sessionMasked: number | null = null;
  try {
    enabled = control.isEnabled() === true;
  } catch {
    enabled = false;
  }
  try {
    const stats = control.stats(sessionId);
    masked = count(stats?.masked);
    sessionMasked = sessionId ? count(stats?.session?.masked) : null;
  } catch {
    masked = null;
  }
  const names = snapshotPrivacyNames(readPrivacyNamesControl(control));
  const uncovered = readUncovered(control);
  return { supported: true, enabled, masked, sessionMasked, uncovered, ...(names ? { names } : {}) };
}

/** The uncovered provider's id from `control.coverage`, or `null`. Never throws. */
function readUncovered(control: PrivacyShieldControl): string | null {
  if (typeof control.coverage !== "function") return null;
  try {
    const coverage = control.coverage();
    if (!coverage || coverage.shielded !== false) return null;
    return typeof coverage.provider === "string" && coverage.provider.length > 0 ? coverage.provider : "this provider";
  } catch {
    return null;
  }
}

/** The warning under "privacy shield on" when the active provider is not covered. */
export function shieldUncoveredLine(shield: ShieldPanelState): string | null {
  if (!shield.enabled || shield.uncovered === null) return null;
  return `Privacy Shield does not cover ${shield.uncovered}. Messages to it go as written.`;
}

const values = (n: number): string => `${n} ${n === 1 ? "value" : "values"}`;

/**
 * "masked 3 values in this chat · 7 since the agent started". Built only
 * from the agent's counter; `null` when it could not be read.
 */
export function shieldCounterLine(shield: ShieldPanelState): string | null {
  if (shield.masked === null) return null;
  if (shield.sessionMasked === null) return `masked ${values(shield.masked)} since the agent started`;
  return `masked ${values(shield.sessionMasked)} in this chat · ${shield.masked} since the agent started`;
}
