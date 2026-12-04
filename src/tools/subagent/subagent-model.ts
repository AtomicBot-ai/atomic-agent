import type { TaskLeg, WorkerLegRef } from "../fusion/role-models.js";

/**
 * A subagent on another connected model (ATO-4179).
 *
 * A `subagent.run` task may name where it runs: `model` (a configured
 * provider's id, its chat model, or one of its `userModels`), and
 * optionally `provider` (a configured provider id) to say which entry
 * asks for that model. Nothing named: the task runs on the caller's own
 * model, as before. Precedent: Claude Code's Task tool `model` argument
 * and OpenBot v1.2.11 ("subagents on another connected model").
 *
 * The pick is checked here against the configured providers before
 * anything starts; a name nothing configured answers to refuses the
 * whole call, listing what is connected and where to connect more. The
 * picked leg then runs exactly like a Fusion worker leg: every turn of
 * the subagent is pinned to that provider (`RunTurnOptions.providerId`)
 * and never falls over to another one.
 *
 * Review round 1: a `provider` with a `model` is held to that entry's
 * configured models too (its chat model or its `userModels`), so a
 * subagent never runs on an id the person never set up and that has no
 * price. In run mode Local a cloud pick is refused outright: Local mode
 * promises the work stays on this computer, and the brief quotes the
 * request. Precedent: Claude Code's Task tool takes only the model
 * aliases the account has; LM Studio's offline mode never reaches out.
 */

/** One configured provider, as the picker sees it. */
export interface ConnectedModel {
  providerId: string;
  /** The entry's own chat model (`defaultChatModel ?? model ?? id`). */
  model: string;
  /** Other model ids the entry knows (`userModels`). */
  models?: readonly string[];
  /** A llama-server entry or one on a local server URL. */
  local: boolean;
}

/** What a task asked for, as parsed (`parseSubagentArgs`). */
export interface SubagentModelPick {
  model?: string;
  provider?: string;
}

export type SubagentModelLegs =
  | { ok: true; legs: Map<string, TaskLeg> }
  | { ok: false; error: string; reason: "unknown-model" | "local-mode" };

/** Where the user connects another model, named in every refusal. */
/** Why a cloud pick is refused in run mode Local. */
export function localModeRefusal(model: string): string {
  return `Local mode keeps work on this computer; switch to Cloud or Fusion to use ${model}`;
}

export const CONNECT_MODEL_HINT =
  "Connect it first (terminal: Manage > LLM; desktop: Settings > Models), or leave `model` out to use the current model.";

function describeConnected(
  sessionLeg: WorkerLegRef,
  connected: readonly ConnectedModel[],
): string {
  const names = [`\`${sessionLeg.model}\` (${sessionLeg.providerId}, current)`];
  for (const c of connected) {
    if (c.providerId === sessionLeg.providerId) continue;
    names.push(`\`${c.model}\` (${c.providerId})`);
  }
  return names.join(", ");
}

function knows(entry: ConnectedModel, model: string): boolean {
  return entry.model === model || (entry.models ?? []).includes(model);
}

/**
 * The leg for one pick, or a refusal reason. `turnModel` is set only when
 * the pick is not the entry's own chat model, so a plain provider pick
 * asks its provider for what it is configured with.
 */
function pickLeg(
  pick: SubagentModelPick,
  sessionLeg: WorkerLegRef,
  connected: readonly ConnectedModel[],
): { leg: { providerId: string; model: string; turnModel?: string; local: boolean } } | { reason: string } {
  const sessionEntry = connected.find((c) => c.providerId === sessionLeg.providerId);
  if (pick.provider !== undefined) {
    const entry = connected.find((c) => c.providerId === pick.provider);
    if (entry === undefined) {
      return { reason: `provider "${pick.provider}" is not connected` };
    }
    const model = pick.model ?? entry.model;
    if (!knows(entry, model)) {
      const allowed = [entry.model, ...(entry.models ?? [])].map((m) => `\`${m}\``).join(", ");
      return {
        reason: `model "${model}" is not one of provider "${entry.providerId}"'s configured models (allowed: ${allowed})`,
      };
    }
    return {
      leg: {
        providerId: entry.providerId,
        model,
        ...(model === entry.model ? {} : { turnModel: model }),
        local: entry.local,
      },
    };
  }
  const name = pick.model!;
  // The caller's own model, by its label or its provider id.
  if (name === sessionLeg.model || name === sessionLeg.providerId) {
    return {
      leg: {
        providerId: sessionLeg.providerId,
        model: sessionLeg.model,
        ...(sessionLeg.turnModel === undefined ? {} : { turnModel: sessionLeg.turnModel }),
        local: sessionEntry?.local ?? false,
      },
    };
  }
  const byId = connected.find((c) => c.providerId === name);
  if (byId !== undefined) {
    return { leg: { providerId: byId.providerId, model: byId.model, local: byId.local } };
  }
  const matches = connected.filter((c) => knows(c, name));
  if (matches.length === 0) {
    return { reason: `model "${name}" is not connected` };
  }
  // The caller's provider first: it already serves this chat.
  const own = matches.find((c) => c.providerId === sessionLeg.providerId);
  if (own === undefined && matches.length > 1) {
    return {
      reason: `model "${name}" is served by ${matches.map((m) => m.providerId).join(" and ")}; name one as \`provider\``,
    };
  }
  const entry = own ?? matches[0]!;
  return {
    leg: {
      providerId: entry.providerId,
      model: name,
      ...(name === entry.model ? {} : { turnModel: name }),
      local: entry.local,
    },
  };
}

/**
 * Legs for the tasks that named a model or provider, keyed by task id.
 * Tasks absent from `picks` are left to the usual resolution. Pure.
 *
 * `localOnly` (run mode Local) refuses any pick that is not local.
 *
 * A second local model (a llama-server entry other than the caller's,
 * while the caller is local too) needs its own server and memory this
 * process cannot measure; as in Fusion, without `mixLocalModels` such a
 * task runs on the caller's model and its row says why.
 */
export function resolveSubagentModels(
  picks: ReadonlyMap<string, SubagentModelPick>,
  sessionLeg: WorkerLegRef,
  connected: readonly ConnectedModel[],
  options: { mixLocalModels?: boolean; localOnly?: boolean } = {},
): SubagentModelLegs {
  const legs = new Map<string, TaskLeg>();
  const problems: string[] = [];
  const localRefusals: string[] = [];
  const sessionLocal =
    connected.find((c) => c.providerId === sessionLeg.providerId)?.local ?? false;
  const sessionDefault = (note?: string): TaskLeg => ({
    providerId: sessionLeg.providerId,
    model: sessionLeg.model,
    ...(sessionLeg.turnModel === undefined ? {} : { turnModel: sessionLeg.turnModel }),
    isWorkerLeg: true,
    ...(note === undefined ? {} : { note }),
  });
  for (const [taskId, pick] of picks) {
    if (pick.model === undefined && pick.provider === undefined) continue;
    const picked = pickLeg(pick, sessionLeg, connected);
    if ("reason" in picked) {
      problems.push(`task "${taskId}": ${picked.reason}`);
      continue;
    }
    const { leg } = picked;
    if (options.localOnly === true && !leg.local) {
      localRefusals.push(`task "${taskId}": ${localModeRefusal(leg.model)}`);
      continue;
    }
    if (
      leg.providerId === sessionLeg.providerId &&
      (leg.turnModel ?? "") === (sessionLeg.turnModel ?? "")
    ) {
      legs.set(taskId, sessionDefault());
      continue;
    }
    if (
      leg.local &&
      sessionLocal &&
      leg.providerId !== sessionLeg.providerId &&
      options.mixLocalModels !== true
    ) {
      legs.set(
        taskId,
        sessionDefault(
          `${leg.model} is a second local model and this machine is not marked to hold two (llm.runMode.fusion.mixLocalModels); ran on the current model ${sessionLeg.model}`,
        ),
      );
      continue;
    }
    legs.set(taskId, {
      providerId: leg.providerId,
      model: leg.model,
      ...(leg.turnModel === undefined ? {} : { turnModel: leg.turnModel }),
      isWorkerLeg: false,
    });
  }
  if (problems.length > 0) {
    return {
      ok: false,
      reason: "unknown-model",
      error: `validation: ${[...problems, ...localRefusals].join("; ")}. Connected models: ${describeConnected(sessionLeg, connected)}. ${CONNECT_MODEL_HINT}`,
    };
  }
  if (localRefusals.length > 0) {
    return {
      ok: false,
      reason: "local-mode",
      error: `${localRefusals.join("; ")}. Leave \`model\` out, or name a local model, to run here.`,
    };
  }
  return { ok: true, legs };
}
