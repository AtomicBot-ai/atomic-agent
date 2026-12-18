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
  /**
   * Whether the active chat provider is covered (ATO-3029) and which links
   * of its fallback chain are not (`uncovered`, ATO-3947); absent in older
   * agents, and `uncovered` absent in agents before ATO-3947.
   */
  coverage?(): { shielded: boolean; provider: string | null; uncovered?: string[] };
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
  /**
   * Fallback links the shield does not wrap behind a covered active
   * provider (ATO-3947): a failed turn falls over onto them unmasked.
   * Absent when there are none or the agent does not report them.
   */
  uncoveredFallbacks?: { active: string; links: string[] };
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
  const coverage = readUncovered(control);
  return { supported: true, enabled, masked, sessionMasked, ...coverage, ...(names ? { names } : {}) };
}

type CoverageSlice = Pick<ShieldPanelState, "uncovered" | "uncoveredFallbacks">;

const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/**
 * The uncovered active provider, else the uncovered fallback links, from
 * `control.coverage`. An agent before ATO-3947 has no `uncovered` list,
 * so `shielded: false` there still means the active provider. Never throws.
 */
function readUncovered(control: PrivacyShieldControl): CoverageSlice {
  if (typeof control.coverage !== "function") return { uncovered: null };
  try {
    const coverage = control.coverage();
    if (!coverage) return { uncovered: null };
    const provider = isId(coverage.provider) ? coverage.provider : null;
    const list = Array.isArray(coverage.uncovered) ? coverage.uncovered.filter(isId) : null;
    const activeUncovered = list === null ? coverage.shielded === false : provider !== null && list.includes(provider);
    if (activeUncovered) return { uncovered: provider ?? "this provider" };
    const links = (list ?? []).filter((id) => id !== provider);
    if (links.length === 0) return { uncovered: null };
    return { uncovered: null, uncoveredFallbacks: { active: provider ?? "the active provider", links } };
  } catch {
    return { uncovered: null };
  }
}

/**
 * The warning under "privacy shield on" when the active provider is not
 * covered, or when it is but a fallback link is not (ATO-3947).
 */
export function shieldUncoveredLine(shield: ShieldPanelState): string | null {
  if (!shield.enabled) return null;
  if (shield.uncovered !== null) {
    return `Privacy Shield does not cover ${shield.uncovered}. Messages to it go as written.`;
  }
  const gap = shield.uncoveredFallbacks;
  if (!gap || gap.links.length === 0) return null;
  const many = gap.links.length > 1;
  return (
    `Privacy Shield does not cover ${gap.links.join(", ")} (${many ? "fallbacks" : "fallback"}). ` +
    `If ${gap.active} fails, messages go to ${many ? "them" : "it"} unmasked.`
  );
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
