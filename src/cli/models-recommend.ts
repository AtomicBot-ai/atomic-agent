/**
 * `models recommend [--json]` and `models upgrade [--json] [--dry-run]`
 * (ATO-1043, ATO-15).
 *
 * `recommend` says what this machine has and names three models for it:
 * fast, balanced, quality. `upgrade` decides whether the quality one is
 * worth fetching over the active model and, if so, starts it as a
 * background download (the detached worker `models pull --background`
 * uses), so it keeps going after the terminal or the TUI closes. It
 * never switches the model: the switch is offered by whoever shows the
 * progress (the desktop bar, the TUI), once the weights are on disk.
 *
 * The desktop reads `--json` of both. Their shape is a contract: fields
 * are only ever added.
 */

import { catalogCompatibility } from "../local-llm/catalog/external-catalog.js";
import {
  modelDownloadGb,
  type MachineForModels,
  type ModelUpgradeDecision,
} from "../local-llm/catalog/model-upgrade.js";
import {
  listLocalModels,
  modelDisplayName,
  modelMemoryNeedWords,
  type LocalModelDef,
} from "../local-llm/index.js";
import { hasDedicatedGpuMemory } from "../local-llm/catalog/moe-split-fit.js";
import {
  readRecommendSnapshot,
  startModelUpgrade,
  type RecommendSnapshot,
} from "../local-llm/model-upgrade-runner.js";

export { readRecommendSnapshot, startModelUpgrade, type RecommendSnapshot };

/** Bumped only on a breaking change; additions keep it. */
export const RECOMMEND_JSON_VERSION = 1;

interface ModelJson {
  id: string;
  name: string;
  /** ATO-1410: the name both clients print ("Gemma 4 E4B"). */
  displayName: string;
  sizeLabel: string;
  downloadGb: number;
  description: string;
  supportsVision: boolean;
  /** ATO-1410: the catalogue's two memory figures, so a client need not keep its own copy. */
  minRamGb: number;
  recommendedRamGb: number;
  /** ATO-2455: "Fits well", "Fits, experts in RAM", "Tight fit" or "Too big". */
  fitLabel: string;
  /** ATO-2455: runs with some experts in system RAM (`--n-cpu-moe`). */
  expertsInRam: boolean;
  /** `~25 tok/s, estimate`; `null` when nothing honest can be said. */
  speed: string | null;
}

function modelJson(def: LocalModelDef | null, machine: MachineForModels): ModelJson | null {
  if (!def) return null;
  const compat = catalogCompatibility(def, machine);
  return {
    id: def.id,
    name: def.name,
    displayName: modelDisplayName(def),
    sizeLabel: def.sizeLabel,
    downloadGb: Math.round(modelDownloadGb(def) * 100) / 100,
    description: def.description,
    supportsVision: def.supportsVision === true,
    minRamGb: def.minRamGb,
    recommendedRamGb: def.recommendedRamGb,
    fitLabel: compat.fit.label,
    expertsInRam: compat.fit.placement === "split",
    speed: compat.speed?.label ?? null,
  };
}

/**
 * ATO-2455: what a tier row adds when the model runs with experts in
 * RAM, `  (experts partly in RAM, ~15 tok/s, estimate)`; empty otherwise.
 */
export function expertsInRamNote(def: LocalModelDef, machine: MachineForModels): string {
  const compat = catalogCompatibility(def, machine);
  if (compat.fit.placement !== "split") return "";
  return `  (experts partly in RAM${compat.speed ? `, ${compat.speed.label}` : ""})`;
}

/**
 * ATO-2455: every listed model that fits this machine only with experts
 * in RAM, so a client that cannot see the GPU (the desktop) can say so
 * on its own rows. Empty on a CPU-only machine or with cpuMoe off; on a
 * Mac it lists the models past the GPU's share of RAM that RAM still holds.
 */
export function expertsInRamModels(
  machine: MachineForModels,
  catalog: readonly LocalModelDef[] = listLocalModels(),
): { id: string; fitLabel: string; tier: string; speed: string | null }[] {
  return catalog.flatMap((def) => {
    const compat = catalogCompatibility(def, machine);
    if (compat.fit.placement !== "split") return [];
    return [{ id: def.id, fitLabel: compat.fit.label, tier: compat.fit.tier, speed: compat.speed?.label ?? null }];
  });
}

export function recommendJson(
  snap: RecommendSnapshot,
  catalog?: readonly LocalModelDef[],
): Record<string, unknown> {
  const d = snap.decision;
  return {
    version: RECOMMEND_JSON_VERSION,
    machine: {
      ramGb: snap.machine.ramGb,
      gpuBudgetGb: round1(snap.machine.gpuBudgetGb),
      freeDiskGb: round1(snap.machine.freeDiskGb),
      cpuOnly: snap.machine.cpuOnly,
      // ATO-2455: the GPU has memory of its own (experts can go to RAM).
      dedicatedGpu: !snap.machine.cpuOnly && hasDedicatedGpuMemory(snap.machine.bandwidth),
      cpuMoe: snap.machine.cpuMoe ?? "auto",
    },
    expertsInRam: expertsInRamModels(snap.machine, catalog),
    tiers: {
      fast: modelJson(snap.tiers.fast, snap.machine),
      balanced: modelJson(snap.tiers.balanced, snap.machine),
      quality: modelJson(snap.tiers.quality, snap.machine),
    },
    activeModelId: snap.activeModelId,
    upgrade:
      d.action === "none"
        ? { action: "none", why: d.why, model: null }
        : { action: d.action, why: null, model: modelJson(d.model, snap.machine) },
  };
}

function round1(n: number | null): number | null {
  return n === null ? null : Math.round(n * 10) / 10;
}

/** `models recommend [--json]`. */
export async function runModelsRecommend(args: readonly string[]): Promise<number> {
  const snap = await readRecommendSnapshot();
  if (args.includes("--json")) {
    process.stdout.write(`${JSON.stringify(recommendJson(snap))}\n`);
    return 0;
  }
  process.stdout.write(describeRecommendation(snap));
  return 0;
}

export function describeRecommendation(snap: RecommendSnapshot): string {
  const m = snap.machine;
  const gpu = m.cpuOnly
    ? "no GPU (runs on the CPU)"
    : m.gpuBudgetGb === null
      ? "GPU memory unknown"
      : `${m.gpuBudgetGb.toFixed(1)} GB for the model on the GPU`;
  const disk = m.freeDiskGb === null ? "free disk unknown" : `${m.freeDiskGb.toFixed(0)} GB free on disk`;
  const lines = [`this machine: ${m.ramGb} GB RAM, ${gpu}, ${disk}`, ""];
  const row = (label: string, def: LocalModelDef | null) =>
    `  ${label.padEnd(9)} ${def ? `${modelDisplayName(def).padEnd(24)} ${def.sizeLabel.padEnd(8)} ${modelMemoryNeedWords(def).padEnd(13)} ${def.description} (${def.id})${expertsInRamNote(def, m)}` : "none fits this machine"}`;
  lines.push(
    row("fast", snap.tiers.fast),
    row("balanced", snap.tiers.balanced),
    row("quality", snap.tiers.quality),
    "",
  );
  const d = snap.decision;
  if (d.action === "download") {
    lines.push(`upgrade: ${d.model.id} is better than what runs now — 'atomic-agent models upgrade' fetches it in the background`);
  } else if (d.action === "switch") {
    lines.push(`upgrade: ${d.model.id} is already on disk — 'atomic-agent models use ${d.model.id}' switches to it`);
  } else {
    lines.push(`upgrade: none (${NONE_WORDS[d.why]})`);
  }
  return `${lines.join("\n")}\n`;
}

const NONE_WORDS: Record<Extract<ModelUpgradeDecision, { action: "none" }>["why"], string> = {
  already_best: "the active model is already the best this machine carries",
  nothing_fits: "no catalog model runs comfortably here",
  not_managed: "local models are served by your own server, not the built-in engine",
  not_wanted: "a cloud model is active",
  own_choice: "the active model is one you added yourself",
};

/**
 * `models upgrade [--json] [--dry-run]`: start the background download
 * of the big model when the decision says so. Exit 0 whether or not
 * there was anything to do; the JSON says which.
 */
export async function runModelsUpgrade(args: readonly string[]): Promise<number> {
  const json = args.includes("--json");
  const dryRun = args.includes("--dry-run");
  const { snapshot: snap, job } = await startModelUpgrade({ dryRun });
  const out = recommendJson(snap);
  const d = snap.decision;
  if (json) {
    process.stdout.write(`${JSON.stringify({ ...out, job })}\n`);
    return 0;
  }
  if (d.action === "download") {
    process.stdout.write(
      dryRun
        ? `would download ${d.model.id} (${d.model.sizeLabel}) in the background\n`
        : `${job?.started ? "downloading" : "already downloading"} ${d.model.id} (${d.model.sizeLabel}) in the background\n` +
            `  progress: atomic-agent models downloads\n` +
            `  when done: atomic-agent models use ${d.model.id}\n`,
    );
  } else if (d.action === "switch") {
    process.stdout.write(`${d.model.id} is already on disk — 'atomic-agent models use ${d.model.id}' switches to it\n`);
  } else {
    process.stdout.write(`nothing to upgrade: ${NONE_WORDS[d.why]}\n`);
  }
  return 0;
}
