/**
 * ATO-4069: whether the installed engine can load a catalog model.
 *
 * A model whose architecture is newer than the engine fails at launch with
 * `model_unsupported` (`server/engine-exit-reason.ts`), after a download
 * that can run to tens of gigabytes. A catalog entry that needs a newer
 * engine names the upstream llama.cpp build its architecture landed in
 * (`LocalModelDef.minEngineBuild`), and the places that offer models check
 * it here first. The same rule Atomic Core's embedding module uses for its
 * stock llama.cpp builds (`CORE_EMBEDDING_MIN_BUILD`).
 *
 * The TurboQuant releases are tagged `b<upstream build>-<semver>`
 * (`b10298-2.1.0` is upstream b10298), and the Core engine's version
 * record ends in that same tag (`Atomic Core <version> · <tag>`). A tag
 * that carries no build (`dev-latest`, the legacy `turboquant-<sha>`
 * nightlies) or no engine at all counts as too old: a model is offered
 * when it is known to load, never on a guess.
 */

import type { LocalModelDef } from "./models-catalog.js";

type EngineGated = Pick<LocalModelDef, "minEngineBuild">;

/** `b10298-2.1.0`, `Atomic Core 0.4.0 · b10298-2.1.0`, `b12969` → the build; anything else → undefined. */
export function engineUpstreamBuild(tag: string | null | undefined): number | undefined {
  if (!tag) return undefined;
  const match = /(?:^|[\s·])b(\d+)(?=-\d|\s|$)/.exec(tag.trim());
  return match ? Number(match[1]) : undefined;
}

/** True when the engine tagged `engineTag` can load `def`. */
export function engineRunsModel(def: EngineGated, engineTag: string | null | undefined): boolean {
  if (def.minEngineBuild === undefined) return true;
  const build = engineUpstreamBuild(engineTag);
  return build !== undefined && build >= def.minEngineBuild;
}

/**
 * Whether a model list shows `def`. A model already on disk, or the active
 * one, stays listed whatever the engine, so it can still be removed or
 * switched away from.
 */
export function isOfferedOnEngine(
  def: EngineGated,
  engineTag: string | null | undefined,
  present: boolean,
): boolean {
  return present || engineRunsModel(def, engineTag);
}

/** The refusal a pull of `def` gets on an engine that cannot load it. */
export function engineTooOldMessage(
  def: EngineGated & Pick<LocalModelDef, "name">,
  engineTag: string | null | undefined,
): string {
  const have = engineTag ? `the installed engine is ${engineTag}` : "no engine is installed yet";
  return `${def.name} needs an engine based on llama.cpp b${def.minEngineBuild} or newer; ${have}. Update the engine (atomic-agent models update) and try again once a newer engine is released.`;
}

/**
 * Review round 1: in external server mode the engine is the person's own
 * llama-server, whose build this process cannot read. Such a model is
 * shown, not hidden, with this note on what it needs; `undefined` for a
 * model with no minimum.
 */
export function engineRequirementNote(def: EngineGated): string | undefined {
  if (def.minEngineBuild === undefined) return undefined;
  return `needs an engine based on llama.cpp b${def.minEngineBuild} or newer`;
}
