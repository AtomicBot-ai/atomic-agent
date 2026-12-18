/**
 * ATO-4564: whether this launch downloads the starter model by itself.
 *
 * The desktop has done this since 26.10 (`desktop/main/starter-model.ts`,
 * ATO-1041): a launch with nothing to answer on, no chat model on disk and
 * no cloud key, fetches the 1.3 GB starter model and opens the chat at once
 * instead of asking the person to pick. The terminal used to open the
 * first-run picker in that case, and a third of new terminal users never
 * got a single answer. Nadya 07.12.2026: the terminal fetches it too, with
 * one line in the chat and Esc as the way to pick something else.
 *
 * Anyone who already has a backend is left alone: the decision rides on
 * `decideOnboarding`, which only says `fresh_install` when no cloud
 * provider is ready, no managed model was picked and no custom server URL
 * was typed. A first-run screen asked for by name (`--onboarding`) or
 * skipped by flag keeps its own meaning.
 */

import { getConfig } from "../../config/index.js";
import {
  isModelDownloaded,
  LOCAL_MODELS_CATALOG,
  STARTER_LOCAL_MODEL_ID,
  type LocalModelDef,
  type LocalModelId,
} from "../../local-llm/index.js";
import { decideOnboarding, type OnboardingDecision } from "./needs-onboarding.js";

export interface StarterAutostartInputs {
  /** What `decideOnboarding` says for this launch. */
  onboarding: OnboardingDecision;
  /** `--onboarding`: the person asked for the first-run screen by name. */
  onboardingRequested: boolean;
  /** `--skip-llama-setup` / `ATOMIC_AGENT_TUI_SKIP_LLAMA_SETUP=1`: a harness or a person opted out. */
  setupSkipped: boolean;
  /** Ids of the catalog chat models whose weights are on disk. */
  downloadedChatModels: readonly string[];
  /** Ids the catalog knows; an older catalog without the starter fetches nothing. */
  catalogIds: readonly string[];
}

export type StarterAutostartVerdict =
  | { fetch: true; modelId: LocalModelId }
  | {
      fetch: false;
      why: "onboarded" | "requested" | "skipped" | "has_model" | "not_in_catalog";
    };

/** Pure: the same rules as the desktop's `starterVerdict`, in terminal terms. */
export function decideStarterAutostart(i: StarterAutostartInputs): StarterAutostartVerdict {
  if (i.onboardingRequested) return { fetch: false, why: "requested" };
  if (i.setupSkipped) return { fetch: false, why: "skipped" };
  // Completed, skipped, or a backend configured (cloud key, picked model,
  // own server): the person already made a choice.
  if (!i.onboarding.needed) return { fetch: false, why: "onboarded" };
  // A model on disk that config does not name yet (a copied data dir, a
  // pull that landed before a crash): the picker shows it, nothing to fetch.
  if (i.downloadedChatModels.length > 0) return { fetch: false, why: "has_model" };
  if (!i.catalogIds.includes(STARTER_LOCAL_MODEL_ID)) return { fetch: false, why: "not_in_catalog" };
  return { fetch: true, modelId: STARTER_LOCAL_MODEL_ID };
}

/** Reads the live facts for `decideStarterAutostart` (config and disk, no network). */
export function readStarterAutostartInputs(flags: {
  onboardingRequested: boolean;
  setupSkipped: boolean;
  catalog?: readonly LocalModelDef[];
}): StarterAutostartInputs {
  const catalog = flags.catalog ?? LOCAL_MODELS_CATALOG;
  const dataDir = getConfig().paths.localModelsDataDir;
  return {
    onboarding: decideOnboarding(),
    onboardingRequested: flags.onboardingRequested,
    setupSkipped: flags.setupSkipped,
    downloadedChatModels: catalog.filter((def) => isModelDownloaded(dataDir, def)).map((def) => def.id),
    catalogIds: catalog.map((def) => def.id),
  };
}

/** The line the chat shows when the download starts (wording: Nadya, 07.12.2026). */
export function starterDownloadingLine(sizeLabel: string): string {
  return `Downloading the starter model (${sizeLabel}). esc to pick another.`;
}

export const STARTER_MESSAGE_WAITS =
  "Your message waits for the starter model and goes out as soon as it is ready.";

export const STARTER_READY_LINE =
  "Ready: chats run on the starter model on this computer. /onboarding adds a cloud key or a bigger model.";

export function starterFailedLine(error: string): string {
  return (
    `The starter model could not be downloaded: ${error}. ` +
    "esc to pick another model or add a cloud key; a message you sent stays in the queue (/queue)."
  );
}
