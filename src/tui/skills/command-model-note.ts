import { getConfig } from "../../config/index.js";
import { resolveLlmConfig } from "../../llm/provider/registry/index.js";
import { resolveCommandTurnModel } from "../../plugins/command-turn-model.js";
import { rememberCommandTurnModel } from "../../session/command-turn-models.js";

/**
 * Record which model the turn of `/name` runs on (ATO-2285) and say so.
 * A model the command cannot use is named with the reason, and the
 * command runs on the current model instead of failing.
 */
export function noteCommandTurnModel(
  input: { name: string; text: string; model: string | undefined; activeProviderId: () => string },
  say: (line: string, variant?: "warn") => void,
): void {
  if (input.model === undefined) {
    rememberCommandTurnModel(input.text, null);
    return;
  }
  const pick = resolveCommandTurnModel(input.model, resolveLlmConfig(getConfig()), input.activeProviderId());
  if (pick.kind === "pinned") {
    rememberCommandTurnModel(input.text, { providerId: pick.providerId, model: pick.model });
    say(`/${input.name} runs on ${pick.providerId}/${pick.model} for this message`);
    return;
  }
  rememberCommandTurnModel(input.text, null);
  if (pick.kind === "refused") {
    say(`/${input.name} asks for model ${JSON.stringify(input.model)}, which cannot be used: ${pick.reason}. It runs on the current model.`, "warn");
  }
}
