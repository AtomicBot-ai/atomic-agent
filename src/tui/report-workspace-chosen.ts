import { resolve } from "node:path";

import type { WorkspaceChosenVia } from "../analytics/index.js";
import type { StartupWorkingDir } from "./startup-working-dir.js";

const FOLDER_FLAGS = new Set(["--cwd", "--working-dir"]);

/**
 * How the TUI's working folder was chosen at launch, for
 * `workspace_chosen` (ATO-4571; the desktop sends it when a folder is
 * picked in its chooser). `flag`: `--cwd` / `--working-dir`. `restored`:
 * the last session's folder, reopened from home (ATO-5). `shell`: the
 * folder the shell was in. A launch that stays in the home folder chose
 * no folder and returns `null`. Only the word leaves the machine, never
 * the path.
 */
export function workspaceChosenVia(
  args: readonly string[],
  startup: StartupWorkingDir,
  homeDir: string,
): WorkspaceChosenVia | null {
  if (startup.restored) return "restored";
  if (args.some((arg) => FOLDER_FLAGS.has(arg))) return "flag";
  if (resolve(startup.workingDir) === resolve(homeDir)) return null;
  return "shell";
}
