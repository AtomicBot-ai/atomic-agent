import type { ResolvedFallbackChain } from "./fallback-config.js";
import type { PartitionState } from "./partition-state.js";

/**
 * The fallback chain's live resolver, re-read each turn so config
 * hot-swaps take effect. `primary`, when given, stands in for the active
 * provider as the chain's head (a running turn's frozen primary,
 * ATO-3920).
 */
export type ChainResolver = (primary?: string) => ResolvedFallbackChain;

/**
 * Freeze `partitionKey`'s primary to `providerId` for the turn about to
 * run; null unfreezes it (ATO-3920). The chain is then resolved as if
 * `providerId` were the active provider, whatever the active provider
 * becomes before the turn ends, so the turn keeps the primary it
 * started on while its fallback links still answer for it. Unlike
 * `setTurnPrimary` this moves nothing: between turns the frozen id is
 * the live active one, so the override and breakers carry on as they
 * always did across a switch.
 */
export function freezePartitionPrimary(
  partitions: ReadonlyMap<string, PartitionState>,
  partition: (key: string) => PartitionState,
  partitionKey: string,
  providerId: string | null,
): void {
  if (providerId === null && !partitions.has(partitionKey)) return;
  partition(partitionKey).frozenPrimaryId = providerId;
}

/**
 * The live chain as `p` runs it: resolved around its frozen primary,
 * its turn head first when one is set.
 */
export function partitionChain(resolve: ChainResolver, p: PartitionState): readonly string[] {
  const { chain } = resolve(p.frozenPrimaryId ?? undefined);
  const head = p.turnPrimaryId;
  if (head === null) return chain;
  return [head, ...chain.filter((id) => id !== head)];
}
