import {
  ensureUserConfigFileSync,
  getConfig,
  resetConfigCache,
  writeUserConfigFileSync,
  type UserConfigFile,
} from "../config/index.js";
import { readLlmBlockOrDefault } from "../config/llm-provider-commands.js";
import { RunModePersistError } from "./persist-run-mode.js";

/**
 * Persist Fusion's "local or cloud" switch (`/runmode autoplace on|off`,
 * ATO-2817) in one write, without touching the mode or the legs, the way
 * `persist-fusion-role.ts` writes a role.
 *
 * - on: `llm.runMode.fusion.autoPlace: true`; with a provider, also
 *   `autoPlaceProvider` (refused here when it is not configured, since
 *   the parser would refuse the whole file on the next start).
 * - off: the `autoPlace` key is removed (off is the default). The target
 *   stays, so turning it on again goes where it went before.
 */
export function setFusionAutoPlaceInConfig(on: boolean, providerId?: string): void {
  const path = getConfig().paths.userConfigFile;
  const file = ensureUserConfigFileSync(path);
  const llm = readLlmBlockOrDefault(file);
  if (providerId !== undefined && !llm.providers.some((p) => p.id === providerId)) {
    const ids = llm.providers.map((p) => p.id).join(", ");
    throw new RunModePersistError(
      `provider "${providerId}" is not configured. Configured providers: ${ids || "none"}`,
    );
  }
  const fusion = {
    ...llm.runMode?.fusion,
    ...(providerId === undefined ? {} : { autoPlaceProvider: providerId }),
  };
  if (on) fusion.autoPlace = true;
  else delete fusion.autoPlace;
  const next: UserConfigFile = {
    ...file,
    llm: { ...llm, runMode: { ...llm.runMode, fusion } },
  };
  writeUserConfigFileSync(path, next);
  resetConfigCache();
}
