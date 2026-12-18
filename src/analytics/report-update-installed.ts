import {
  captureUpdateInstalled,
  type UpdateInstalledContext,
} from "./capture-update-installed.js";
import { sendOneShotEvent, type OneShotEventOptions } from "./send-one-shot-event.js";

/**
 * Send `update_installed` from `atomic-agent update`, which has no live
 * runtime. Never throws; a no-op while analytics is off.
 */
export async function reportUpdateInstalled(
  options: OneShotEventOptions & { context: UpdateInstalledContext },
): Promise<void> {
  await sendOneShotEvent(options, (client) =>
    captureUpdateInstalled(client, options.context),
  );
}
