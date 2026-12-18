import type { LlmProvider } from "../llm-provider.js";
import type { ProviderFactoryContext } from "./provider-types.js";

/**
 * Build one provider entry. A broken entry that is NOT the active text
 * provider (say, a half-finished "add provider" flow that saved a
 * base URL but no model yet) is skipped with a warning instead of
 * taking the whole agent down at boot: the other providers still work,
 * and switching to the broken one later fails with "not configured".
 * The active provider still throws, since there is nothing to run on.
 */
export async function buildOrSkip(
  build: () => LlmProvider | Promise<LlmProvider>,
  id: string,
  isActive: boolean,
  logger: ProviderFactoryContext["logger"],
): Promise<LlmProvider | undefined> {
  try {
    return await build();
  } catch (err) {
    if (isActive) throw err;
    logger.warn("llm: provider skipped (invalid config entry)", {
      id,
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}
