// The three arms of the local-first cascade bench (ATO-2434): the same task
// set run local only, cloud only, and local-first with escalation. Pure: the
// runner writes what this returns into a fresh per-run state dir.

import { buildAgentConfig } from "../small-models/lib/agent.mjs";

export const ARMS = ["local", "cloud", "cascade"];

export const LOCAL_PROVIDER_ID = "local-llama";
export const CLOUD_PROVIDER_ID = "cloud";

/** "local,cascade" or "all" -> ordered, de-duplicated arm list. */
export function parseArms(spec = "all") {
  const parts = String(spec)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (part === "all") out.push(...ARMS);
    else if (ARMS.includes(part)) out.push(part);
    else throw new Error(`unknown arm '${part}' (known: ${ARMS.join(", ")}, all)`);
  }
  if (out.length === 0) throw new Error("no arm selected");
  return ARMS.filter((a) => out.includes(a));
}

function positiveOrUndefined(name, value) {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number of USD, got '${value}'`);
  return n;
}

/**
 * The cloud link: an OpenRouter model by default (key in OPENROUTER_API_KEY,
 * never in the config file), or any OpenAI-compatible endpoint.
 */
export function cloudProviderEntry({ kind = "openrouter", model, baseUrl, apiKeyEnvVar }) {
  if (!model) throw new Error("--cloud-model is required for the cloud and cascade arms");
  const entry = { id: CLOUD_PROVIDER_ID, kind, defaultChatModel: model };
  if (kind === "openai-compatible") {
    if (!baseUrl) throw new Error("--cloud-base-url is required with --cloud-kind openai-compatible");
    entry.baseUrl = baseUrl;
  }
  if (apiKeyEnvVar) entry.apiKeyEnvVar = apiKeyEnvVar;
  return entry;
}

/**
 * `<stateDir>/config.json` for one arm. Every arm sees the same local
 * server and the same cloud model, so only the routing differs:
 *  - local: the local link is the active provider, no cloud link at all
 *    (a local failure cannot fall over and blur the arm);
 *  - cloud: the cloud link is active and the chain holds nothing else
 *    (`appendLocal: false`, so a cloud failure stays a failure);
 *  - cascade: the cloud link is active and `localFirst` starts each turn on
 *    the local link; a provider error or a weak local answer moves the turn
 *    to the cloud (`localFirstEscalate: true`), under the optional
 *    per-turn and per-day USD ceilings.
 */
export function buildArmConfig(arm, { serverUrl, thinking, maxSteps, cloud, turnUsd, dayUsd }) {
  const localUrl = serverUrl.replace(/\/v1\/?$/, "");
  const local = { id: LOCAL_PROVIDER_ID, kind: "llama-server", url: localUrl };
  let llm;
  if (arm === "local") {
    llm = {
      activeTextProvider: LOCAL_PROVIDER_ID,
      providers: [local],
      fallback: { chain: [LOCAL_PROVIDER_ID], appendLocal: false, localFirst: false },
    };
  } else if (arm === "cloud") {
    llm = {
      activeTextProvider: CLOUD_PROVIDER_ID,
      providers: [local, cloudProviderEntry(cloud ?? {})],
      fallback: { chain: [CLOUD_PROVIDER_ID], appendLocal: false, localFirst: false },
    };
  } else if (arm === "cascade") {
    const turn = positiveOrUndefined("--turn-usd", turnUsd);
    const day = positiveOrUndefined("--day-usd", dayUsd);
    llm = {
      activeTextProvider: CLOUD_PROVIDER_ID,
      providers: [local, cloudProviderEntry(cloud ?? {})],
      fallback: {
        chain: [CLOUD_PROVIDER_ID],
        appendLocal: false,
        localFirst: true,
        localFirstEscalate: true,
        ...(turn === undefined ? {} : { localFirstMaxTurnUsd: turn }),
        ...(day === undefined ? {} : { localFirstMaxDayUsd: day }),
      },
    };
  } else {
    throw new Error(`unknown arm '${arm}'`);
  }
  return buildAgentConfig({ serverUrl: localUrl, thinking, maxSteps, overrides: { llm } });
}
