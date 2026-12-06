import type { AnalyticsClient } from "./analytics-client.js";

/** The event name, shared with the desktop app's own `update_installed`. */
export const UPDATE_INSTALLED_EVENT = "update_installed";

/** Where a terminal update was started. */
export type UpdateInstalledVia = "tui" | "cli";

const UPDATE_INSTALLED_VIA: readonly UpdateInstalledVia[] = ["tui", "cli"];

/** A bare `1.2.3` style version, nothing else. */
const PLAIN_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?$/;

/** What one successful terminal self-update installed. */
export interface UpdateInstalledContext {
  /** The version installed, with or without a leading `v`; omitted when unknown. */
  version?: string | null;
  via: UpdateInstalledVia;
}

/**
 * Emit `update_installed` after the terminal's own updater finished
 * (`runAppUpdate` re-ran the installer and it succeeded). An update
 * downloads the same release archive a new install does, so the metrics
 * digest subtracts these from the GitHub download count. The desktop
 * already sends an event of this name; `surface` (stamped on every event)
 * tells them apart. `app_version` on the event is the version updated
 * FROM, because the running process is still the old binary.
 *
 * Fixed words and version strings only. No-ops when analytics is off.
 */
export function captureUpdateInstalled(
  client: AnalyticsClient | null,
  context: UpdateInstalledContext,
): void {
  if (!client || !UPDATE_INSTALLED_VIA.includes(context.via)) return;
  const version = (context.version ?? "").trim().replace(/^v/i, "");
  client.capture(UPDATE_INSTALLED_EVENT, {
    via: context.via,
    ...(PLAIN_VERSION.test(version) ? { version } : {}),
  });
}
