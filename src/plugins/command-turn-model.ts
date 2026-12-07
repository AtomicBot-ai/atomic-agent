import { perTurnModelRefusal } from "../runtime/per-turn-model.js";
import { providerServesModel } from "./command-model-served.js";
import type { ResolvedLlmConfig } from "../llm/provider/registry/provider-types.js";

/**
 * What an own slash command's frontmatter `model:` means for the turn it
 * starts (ATO-2285). The precedent is Claude Code's custom commands: the
 * field picks the model for that command's turn only, `inherit` (or no
 * field) keeps the current one, and nothing is saved as the default.
 *
 * The value is read like `/model` in the chat channels
 * (`channels/model-command.ts`): `<provider>/<model-id>` when the part
 * before the first slash is a configured provider id, otherwise a model
 * id on the provider the agent is using now. That second form is what a
 * Claude Code command carries (`model: claude-haiku-4-5`) and is right
 * whenever the active provider serves that id.
 *
 * The turn runs as a per-turn model (ATO-1148): pinned to that provider,
 * on a copy of it built for the model, with the same refusals. A local
 * llama.cpp link serves the one model it loaded, so a command cannot
 * pick a model there; it is refused and the command runs on the current
 * model, with the reason shown, rather than failing.
 *
 * The same holds for a model the provider is not known to serve
 * (`command-model-served.ts`): a Claude Code command's `model: haiku`
 * under OpenRouter or Groq would otherwise pin a turn that can only
 * fail, since a pinned turn never falls over.
 */
export type CommandTurnModel =
  | { kind: "current" }
  | { kind: "pinned"; providerId: string; model: string }
  | { kind: "refused"; reason: string };

export function resolveCommandTurnModel(
  field: string | undefined,
  resolved: ResolvedLlmConfig,
  activeProviderId: string,
): CommandTurnModel {
  const value = field?.trim() ?? "";
  if (value.length === 0 || value.toLowerCase() === "inherit") return { kind: "current" };
  const slash = value.indexOf("/");
  const named = slash > 0
    ? resolved.providers.find((p) => p.id.toLowerCase() === value.slice(0, slash).toLowerCase())
    : undefined;
  const providerId = named?.id ?? activeProviderId;
  const model = named ? value.slice(slash + 1).trim() : value;
  if (model.length === 0) return { kind: "refused", reason: `"${value}" names no model` };
  const refusal = perTurnModelRefusal(resolved, providerId, model);
  if (refusal !== null) return { kind: "refused", reason: refusal };
  const entry = resolved.providers.find((p) => p.id === providerId);
  if (entry !== undefined && !providerServesModel(entry, model)) {
    return { kind: "refused", reason: `"${providerId}" does not list a model "${model}"` };
  }
  return { kind: "pinned", providerId, model };
}
