/**
 * fake-home.mjs: the throwaway Windows profile the visual suite runs under.
 *
 * Windows reads the profile from USERPROFILE / APPDATA / LOCALAPPDATA, not
 * HOME, so each run gets its own copies inside the throwaway dir. Documents
 * is made too: Settings, Meetings reads app.getPath("documents"), which a
 * real profile always has. Its absence here is the suspected reason the
 * meetings list never rendered on the Windows visual run (ATO-4771).
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Creates <root>/home with AppData\Roaming, AppData\Local and Documents; returns the paths and the env that points at them. */
export function makeFakeWindowsHome(root) {
  const home = join(root, 'home');
  const appData = join(home, 'AppData', 'Roaming');
  const localAppData = join(home, 'AppData', 'Local');
  const documents = join(home, 'Documents');
  for (const d of [home, appData, localAppData, documents]) mkdirSync(d, { recursive: true });
  return {
    home, appData, localAppData, documents,
    env: { HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData },
  };
}
