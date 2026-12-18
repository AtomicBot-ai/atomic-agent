import { SUBSCRIPTION_CLI_KIND } from "../config/provider-auth-mode.js";
import { catalogForProvider, modelsDevEntryForProvider } from "../llm/provider/catalog-for-provider.js";
import type { LlmProviderConfigEntry } from "../llm/provider/registry/provider-types.js";

/**
 * The model aliases the Claude CLI resolves itself (`claude --model
 * sonnet`). Claude Code commands in `~/.claude/commands` carry them as
 * `model: haiku`, which only a Claude CLI entry understands.
 */
const CLAUDE_CLI_ALIASES = new Set(["haiku", "sonnet", "opus", "sonnet[1m]", "opusplan", "default"]);

/**
 * Whether `entry` is known to serve `model` (ATO-2285, review G3-2181-1).
 * A command's `model:` pins its turn, and a pinned turn never falls
 * over, so a model the provider does not serve would fail the whole
 * turn where the command used to run on the current model. Known means
 * listed somewhere the agent already trusts for that provider: the
 * entry's own default model, its `userModels`, the bundled aggregator
 * catalog, the models.dev snapshot for its service, or, on a Claude CLI
 * entry, the CLI's own aliases and `claude-*` ids.
 */
export function providerServesModel(entry: LlmProviderConfigEntry, model: string): boolean {
  const wanted = model.trim();
  const lower = wanted.toLowerCase();
  if (entry.defaultChatModel?.trim().toLowerCase() === lower) return true;
  if (entry.model?.trim().toLowerCase() === lower) return true;
  if (entry.userModels?.some((m) => m.kind === "chat" && m.id.trim().toLowerCase() === lower)) return true;
  if (entry.kind === SUBSCRIPTION_CLI_KIND && entry.subscriptionCli?.cli === "claude") {
    return CLAUDE_CLI_ALIASES.has(lower) || lower.startsWith("claude-");
  }
  const catalog = catalogForProvider(entry);
  if (catalog.has(wanted)) return true;
  if ([...catalog.keys()].some((id) => id.toLowerCase() === lower)) return true;
  return modelsDevEntryForProvider(entry, wanted) !== undefined;
}
