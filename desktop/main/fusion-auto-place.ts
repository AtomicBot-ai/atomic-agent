/**
 * ATO-2818 — Fusion's "Send tasks too big for this machine to the cloud".
 *
 * The agent reads `llm.runMode.fusion.autoPlace` (true, or absent = off)
 * and `llm.runMode.fusion.autoPlaceProvider` (the one cloud model such a
 * task may go to; never a guess, ATO-2813 decision C), see
 * src/config/llm-run-mode-config.ts and src/tools/fusion/auto-place.ts.
 *
 * The pure half: what the window may ask for, and the plan that sets or
 * removes the keys on a config read under the config lock. The write
 * itself is in fusion-auto-place-ipc.ts, the same one compare-and-swap
 * write the workers' reasoning level uses (fusion-reasoning.ts). Off
 * REMOVES `autoPlace` (off is the default); "no cloud model" removes
 * `autoPlaceProvider`. Turning the switch off keeps the provider, so
 * turning it on again sends tasks where they went before.
 */

/** One change: the switch, the provider, or both. */
export interface AutoPlaceChoice {
  on?: boolean;
  /** A configured provider id, or null for none (the person is asked). */
  providerId?: string | null;
}

export interface AutoPlaceState {
  on: boolean;
  providerId: string | null;
}

/** The slice of the config the plan reads and writes. */
export interface AutoPlaceConfig {
  llm?: {
    providers?: ReadonlyArray<{ id?: unknown; kind?: unknown }>;
    runMode?: { fusion?: Record<string, unknown> };
  };
}

export interface AutoPlaceVerdict {
  write: boolean;
  before: AutoPlaceState;
  after: AutoPlaceState;
  refusal?: string;
}

/** The IPC argument as a choice, or null when it is not one. */
export function parseAutoPlaceChoice(v: unknown): AutoPlaceChoice | null {
  if (v === null || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const out: AutoPlaceChoice = {};
  if (o.on !== undefined) {
    if (typeof o.on !== "boolean") return null;
    out.on = o.on;
  }
  if (o.providerId !== undefined) {
    if (o.providerId !== null && (typeof o.providerId !== "string" || o.providerId.length === 0)) return null;
    out.providerId = o.providerId;
  }
  return out.on === undefined && out.providerId === undefined ? null : out;
}

export function autoPlaceStateOf(cfg: AutoPlaceConfig): AutoPlaceState {
  const fz = cfg.llm?.runMode?.fusion ?? {};
  const pid = fz["autoPlaceProvider"];
  return { on: fz["autoPlace"] === true, providerId: typeof pid === "string" && pid.length > 0 ? pid : null };
}

/**
 * Apply `choice` to `cfg` (mutated, as the other Fusion planners do).
 * Nothing moves when the file already says the same. A provider the
 * config does not list is refused: the agent would refuse the whole file.
 */
export function planAutoPlace(cfg: AutoPlaceConfig, choice: AutoPlaceChoice): AutoPlaceVerdict {
  const before = autoPlaceStateOf(cfg);
  const after: AutoPlaceState = {
    on: choice.on ?? before.on,
    providerId: choice.providerId === undefined ? before.providerId : choice.providerId,
  };
  if (!cfg.llm) {
    return { write: false, before, after: before, refusal: "no provider is configured yet. Add one in Settings › Models" };
  }
  const providers = Array.isArray(cfg.llm.providers) ? cfg.llm.providers : [];
  if (choice.providerId && !providers.some((p) => p && p.id === choice.providerId)) {
    return { write: false, before, after: before, refusal: `provider "${choice.providerId}" is not set up. Add it in Settings › Models` };
  }
  if (after.on === before.on && after.providerId === before.providerId) return { write: false, before, after };
  const fusion: Record<string, unknown> = { ...(cfg.llm.runMode?.fusion ?? {}) };
  if (after.on) fusion["autoPlace"] = true;
  else delete fusion["autoPlace"];
  if (after.providerId === null) delete fusion["autoPlaceProvider"];
  else fusion["autoPlaceProvider"] = after.providerId;
  const llm = cfg.llm;
  cfg.llm = { ...llm, runMode: { ...llm.runMode, fusion } };
  return { write: true, before, after };
}
