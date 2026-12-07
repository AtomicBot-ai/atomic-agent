import {
  captureLocalEngineFailed,
  type LocalEngineFailedContext,
} from "./analytics-events.js";
import { sendOneShotEvent, type OneShotEventOptions } from "./send-one-shot-event.js";

/**
 * Send `local_engine_failed` from a process that has no live runtime: a
 * one-shot `models start` / `models update` (the desktop app drives local
 * models through them). Never throws; a no-op while analytics is off.
 */
export async function reportLocalEngineFailed(
  options: OneShotEventOptions & { context: LocalEngineFailedContext },
): Promise<void> {
  await sendOneShotEvent(options, (client) =>
    captureLocalEngineFailed(client, options.context),
  );
}
