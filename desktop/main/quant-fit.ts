/**
 * ATO-450 — a fit badge, a speed estimate and the pick for every quant
 * the Hugging Face lookup offers.
 *
 * A VENDORED PORT, like huggingface.ts and for the same reason (the
 * desktop compiles CommonJS from main/** only): the rules are the
 * agent's, copied from
 *
 *   src/local-llm/catalog/quant-fit.ts          → fit, forecast, pick
 *   src/local-llm/backend/memory-bandwidth.ts   → the Apple chip table
 *
 * and they drift when those change. One departure: the agent reads the
 * GPU from the engine's device table; this process does not run the
 * engine, so off a Mac the GPU is unknown here. The fit then goes by RAM
 * alone, and no speed is forecast, because a guess at a card we cannot
 * see would be a number with nothing behind it.
 *
 * ATO-2455: the agent does see the card, and says so in `models recommend
 * --json` (moe-fit.ts). With those facts (`withDedicatedGpu`) a
 * mixture-of-experts quant that overflows the card fits with its experts
 * partly in RAM, the agent's src/local-llm/catalog/moe-split-fit.ts rule
 * copied rule for rule. ATO-3939 (core #2206): on Apple silicon too, past
 * the share of RAM Metal keeps for the GPU, when the whole model still
 * fits RAM minus the headroom the launch leaves the system.
 */

import { cpus, totalmem } from "node:os";

import type { HuggingFaceGgufChoice, HuggingFaceRepoChoices } from "./huggingface.js";
import type { MoeFitFacts } from "./moe-fit.js";

export interface QuantMachine {
  /** Physical RAM, decimal GB. */
  ramGb: number;
  /** GPU memory the weights load into, decimal GB; `null` when unknown. */
  gpuBudgetGb: number | null;
  /** Apple Silicon shared-pool bandwidth, GB/s; `null` when unknown. */
  unifiedGbPerSec: number | null;
  /**
   * ATO-2455: a GPU with memory of its own, as the agent read it
   * (`withDedicatedGpu`): its memory for the weights, decimal GB. Absent
   * on a Mac and when the agent did not say.
   */
  dedicatedGpuGb?: number;
  /**
   * ATO-3939: Apple silicon with an agent that may keep experts in RAM
   * (`withDedicatedGpu`, core #2206). Absent off a Mac, with cpuMoe off,
   * and when the agent did not say.
   */
  unifiedSplit?: true;
}

export interface QuantFit {
  tier: "fits" | "tight" | "too-big";
  label: "Fits well" | "Fits, experts in RAM" | "Tight fit" | "Too big";
  placement: "gpu" | "split" | "ram" | "disk";
}

export interface SpeedForecast {
  tokPerSec: number;
  label: string;
}

export interface RatedChoice extends HuggingFaceGgufChoice {
  bits: number | null;
  fit: QuantFit;
  speed: SpeedForecast | null;
  recommended: boolean;
}

/** model-upgrade.ts GPU_WEIGHTS_SHARE. */
const GPU_WEIGHTS_SHARE = 0.85;
/** gpu-memory-budget.ts MAC_UNIFIED_GPU_FRACTION. */
const MAC_UNIFIED_GPU_FRACTION = 0.75;
const UNIFIED_DECODE_EFFICIENCY = 0.6;
/** quant-fit.ts CPU_DECODE_EFFICIENCY: the experts the CPU reads on a Mac split. */
const CPU_DECODE_EFFICIENCY = 0.5;
/** context-size.ts UNIFIED_MEMORY_HEADROOM_MIN_MIB (4 GiB) in decimal GB, and _SHARE. */
const UNIFIED_HEADROOM_MIN_GB = (4 * 1024 ** 3) / 1e9;
const UNIFIED_HEADROOM_SHARE = 0.25;
/** moe-split-fit.ts UNIFIED_SPLIT_EXTRA_GB: cache and compute a Mac split keeps room for. */
const UNIFIED_SPLIT_EXTRA_GB = 2;
const MOE_ROUTING_EFFICIENCY = 0.6;
export const PLEASANT_TOK_PER_SEC = 20;
const MIN_AUTO_PICK_BITS = 4;
const BYTES_PER_GB = 1_000_000_000;

const APPLE_TIER_DEFAULT: Record<"base" | "pro" | "max" | "ultra", number> = {
  base: 100,
  pro: 150,
  max: 300,
  ultra: 800,
};
const APPLE_GB_PER_SEC: Record<string, number> = {
  "1-base": 68, "1-pro": 200, "1-max": 400, "1-ultra": 800,
  "2-base": 100, "2-pro": 200, "2-max": 400, "2-ultra": 800,
  "3-base": 100, "3-pro": 150, "3-max": 300, "3-ultra": 800,
  "4-base": 120, "4-pro": 273, "4-max": 410,
  "5-base": 153,
};

export function appleChipBandwidth(cpuModel: string | undefined): number | null {
  const match = /apple\s+m(\d+)(?:\s+(pro|max|ultra))?/i.exec(cpuModel ?? "");
  if (!match) return null;
  const tier = (match[2]?.toLowerCase() ?? "base") as keyof typeof APPLE_TIER_DEFAULT;
  return APPLE_GB_PER_SEC[`${match[1]}-${tier}`] ?? APPLE_TIER_DEFAULT[tier];
}

/** This machine, as far as the main process can see it without the engine. */
export function quantMachine(
  platform: NodeJS.Platform = process.platform,
  ramBytes: number = totalmem(),
  cpuModel: string | undefined = cpus()[0]?.model,
): QuantMachine {
  const ramGb = Math.max(1, Math.floor(ramBytes / BYTES_PER_GB));
  const apple = platform === "darwin" ? appleChipBandwidth(cpuModel) : null;
  return {
    ramGb,
    gpuBudgetGb: apple !== null ? (ramBytes * MAC_UNIFIED_GPU_FRACTION) / BYTES_PER_GB : null,
    unifiedGbPerSec: apple,
  };
}

export function quantBitsFromName(path: string): number | null {
  const name = (path.split("/").pop() ?? path).toLowerCase();
  const q = /(?:^|[-_.])(?:ud-)?i?q(\d)(?:_|[-.]|$)/.exec(name);
  if (q) return Number(q[1]);
  const tq = /(?:^|[-_.])tq(\d)_/.exec(name);
  if (tq) return Number(tq[1]);
  const fp = /(?:^|[-_.])mxfp(\d)(?:[-_.]|$)/.exec(name);
  if (fp) return Number(fp[1]);
  if (/(?:^|[-_.])(?:bf16|f16|fp16)(?:[-_.]|$)/.test(name)) return 16;
  return null;
}

export function activeShareFromName(name: string): number {
  const m = /(\d+(?:\.\d+)?)b[-_]a(\d+(?:\.\d+)?)b/i.exec(name);
  if (!m) return 1;
  const total = Number(m[1]);
  const active = Number(m[2]);
  if (!(total > 0) || !(active > 0) || active >= total) return 1;
  return active / total;
}

/** The agent's GPU facts on this machine, when it gave them and experts may go to RAM. */
export function withDedicatedGpu(machine: QuantMachine, facts: MoeFitFacts | null): QuantMachine {
  if (!facts || facts.cpuMoe === "off") return machine;
  // ATO-3939: a Mac's GPU share is known here (quantMachine); the agent's facts say experts may go to RAM.
  if (machine.unifiedGbPerSec !== null) return machine.gpuBudgetGb !== null ? { ...machine, unifiedSplit: true } : machine;
  if (!facts.dedicatedGpu || facts.gpuBudgetGb === null) return machine;
  return { ...machine, dedicatedGpuGb: facts.gpuBudgetGb };
}

/** moe-split-fit.ts moeSplitFor, rule for rule; `null`: no split. */
export function moeSplitFor(weightsGb: number, activeShare: number, machine: QuantMachine): QuantFit | null {
  if (machine.unifiedSplit && machine.gpuBudgetGb !== null) {
    // Apple silicon: both parts sit in the same RAM, so the whole model must fit it.
    if (!(activeShare > 0 && activeShare < 1)) return null;
    const share = machine.gpuBudgetGb * GPU_WEIGHTS_SHARE;
    if (!(share > 0) || !(weightsGb > share) || weightsGb * activeShare > share) return null;
    const headroomGb = Math.max(UNIFIED_HEADROOM_MIN_GB, machine.ramGb * UNIFIED_HEADROOM_SHARE);
    return weightsGb + UNIFIED_SPLIT_EXTRA_GB <= machine.ramGb - headroomGb
      ? { tier: "fits", label: "Fits, experts in RAM", placement: "split" }
      : null;
  }
  const card = machine.dedicatedGpuGb;
  if (card === undefined || !(activeShare > 0 && activeShare < 1)) return null;
  const gpu = card * GPU_WEIGHTS_SHARE;
  if (!(gpu > 0) || !(weightsGb > gpu) || weightsGb * activeShare > gpu) return null;
  const ramPartGb = weightsGb - gpu;
  if (Math.ceil(ramPartGb * 1.5) + 2 <= machine.ramGb) {
    return { tier: "fits", label: "Fits, experts in RAM", placement: "split" };
  }
  if (Math.ceil(ramPartGb * 1.2) <= machine.ramGb) return { tier: "tight", label: "Tight fit", placement: "split" };
  return null;
}

export function quantFitFor(weightsGb: number, machine: QuantMachine, activeShare = 1): QuantFit {
  const split = moeSplitFor(weightsGb, activeShare, machine);
  if (split) return split;
  if (machine.gpuBudgetGb !== null && weightsGb <= machine.gpuBudgetGb * GPU_WEIGHTS_SHARE) {
    return { tier: "fits", label: "Fits well", placement: "gpu" };
  }
  if (machine.gpuBudgetGb === null && Math.ceil(weightsGb * 1.5) + 2 <= machine.ramGb) {
    return { tier: "fits", label: "Fits well", placement: "ram" };
  }
  if (Math.ceil(weightsGb * 1.2) <= machine.ramGb) {
    return { tier: "tight", label: "Tight fit", placement: "ram" };
  }
  return { tier: "too-big", label: "Too big", placement: "disk" };
}

export function formatSpeedEstimate(tokPerSec: number): string {
  if (tokPerSec < 1) return "under 1 tok/s, estimate";
  const t = tokPerSec;
  const rounded = t < 10 ? Math.round(t) : t < 100 ? Math.round(t / 5) * 5 : Math.round(t / 10) * 10;
  return `~${rounded} tok/s, estimate`;
}

/** Apple Silicon only, see the module comment. */
export function forecastDecodeSpeed(
  weightsGb: number,
  activeShare: number,
  machine: QuantMachine,
  fit: QuantFit,
): SpeedForecast | null {
  if (machine.unifiedGbPerSec === null || !(weightsGb > 0) || fit.placement === "disk") return null;
  const perTokenGb = activeShare < 1 ? (weightsGb * activeShare) / MOE_ROUTING_EFFICIENCY : weightsGb;
  // ATO-3939: with experts in RAM the part past the GPU's share is read by the CPU from the same pool.
  const gpuFraction = fit.placement === "split" && machine.gpuBudgetGb !== null
    ? Math.min(1, (machine.gpuBudgetGb * GPU_WEIGHTS_SHARE) / weightsGb)
    : 1;
  const secondsPerToken = (perTokenGb * gpuFraction) / (machine.unifiedGbPerSec * UNIFIED_DECODE_EFFICIENCY)
    + (perTokenGb * (1 - gpuFraction)) / (machine.unifiedGbPerSec * CPU_DECODE_EFFICIENCY);
  const tokPerSec = 1 / secondsPerToken;
  return { tokPerSec: Math.round(tokPerSec * 10) / 10, label: formatSpeedEstimate(tokPerSec) };
}

/**
 * quant-fit.ts pickBestQuant, rule for rule: the quants that fit fully
 * first; experts in RAM only when none does, and there an unknown speed
 * (always, off a Mac) does not count as pleasant.
 */
export function pickBestQuant(rated: readonly RatedChoice[]): number | null {
  type Entry = { r: RatedChoice; index: number };
  const eligible: Entry[] = rated
    .map((r, index) => ({ r, index }))
    .filter(({ r }) => r.bits !== null && r.bits >= MIN_AUTO_PICK_BITS);
  const smallest = (list: Entry[]) =>
    list.reduce((best, cur) => (cur.r.sizeBytes < best.r.sizeBytes ? cur : best)).index;
  const mostPrecise = (list: Entry[]) =>
    list.reduce((best, cur) =>
      cur.r.bits! > best.r.bits! || (cur.r.bits === best.r.bits && cur.r.sizeBytes > best.r.sizeBytes) ? cur : best,
    ).index;
  const pickAmong = (list: Entry[], unknownIsPleasant: boolean): number | null => {
    if (list.length === 0) return null;
    const pleasant = list.filter(({ r }) =>
      r.speed === null ? unknownIsPleasant : r.speed.tokPerSec >= PLEASANT_TOK_PER_SEC,
    );
    return pleasant.length > 0 ? mostPrecise(pleasant) : smallest(list);
  };
  const fits = eligible.filter(({ r }) => r.fit.tier === "fits");
  const full = pickAmong(fits.filter(({ r }) => r.fit.placement !== "split"), true);
  if (full !== null) return full;
  const split = pickAmong(fits.filter(({ r }) => r.fit.placement === "split"), false);
  if (split !== null) return split;
  const tight = eligible.filter(({ r }) => r.fit.tier === "tight");
  return tight.length > 0 ? smallest(tight) : null;
}

/**
 * Every choice rated, and the pick moved to the front so the list opens
 * on it. A one-file lookup (the reference named the file) is rated but
 * never reordered or marked.
 */
export function rateRepoChoices(
  repo: HuggingFaceRepoChoices,
  machine: QuantMachine,
): HuggingFaceRepoChoices & { choices: readonly RatedChoice[] } {
  const rated: RatedChoice[] = repo.choices.map((choice) => {
    const weightsGb = choice.sizeBytes / BYTES_PER_GB;
    const share = activeShareFromName(`${repo.repoId} ${choice.path}`);
    const fit = quantFitFor(weightsGb, machine, share);
    return {
      ...choice,
      bits: quantBitsFromName(choice.path),
      fit,
      speed: forecastDecodeSpeed(weightsGb, share, machine, fit),
      recommended: false,
    };
  });
  const best = rated.length > 1 ? pickBestQuant(rated) : null;
  if (best === null) return { ...repo, choices: rated };
  return {
    ...repo,
    choices: [{ ...rated[best]!, recommended: true }, ...rated.filter((_, i) => i !== best)],
  };
}
