import type { TurnOrigin } from "../../runtime/turn-controller.js";

/**
 * Origins whose turn nobody reads as it runs (ATO-2813, decision C): a
 * scheduled task, and worker turns another turn started. A question put
 * there waits for nobody, so an auto-place task with no cloud target
 * stays local with a warning instead of being asked about.
 */
const NOBODY_TO_ASK: ReadonlySet<TurnOrigin> = new Set<TurnOrigin>([
  "scheduler",
  "fusion",
  "subagent",
]);

/**
 * Whether the turn running on a session came from a person who reads its
 * reply: a chat, a channel message, an API call. Unknown (no turn
 * running, or no origin given): `false`, the side that guesses nothing.
 */
export function turnCanAsk(origin: TurnOrigin | undefined): boolean {
  return origin !== undefined && !NOBODY_TO_ASK.has(origin);
}
