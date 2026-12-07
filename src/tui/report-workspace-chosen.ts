import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { WorkspaceChosenVia } from "../analytics/index.js";
import type { StartupWorkingDir } from "./startup-working-dir.js";

const FOLDER_FLAGS = new Set(["--cwd", "--working-dir"]);

/**
 * Where the folder of the previous TUI launch is remembered: a sha256 of
 * its absolute path, never the path. Local only; neither the path nor the
 * hash is ever sent.
 */
export const LAST_WORKSPACE_FILE = "tui-last-workspace";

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

/**
 * Whether this launch's folder differs from the previous terminal
 * launch's, and remember this one. Relaunching in the same folder is not
 * a choice, so `workspace_chosen` is sent only on a change (coordinator
 * decision, wave 13): a terminal starts in a folder on every launch, the
 * desktop only when a person picks one. Every launch is remembered, the
 * home folder included. A file that cannot be read counts as a change; a
 * failed write is ignored (the next launch counts once more).
 */
export function workspaceChangedSinceLastLaunch(
  stateDir: string,
  workingDir: string,
): boolean {
  const file = join(stateDir, LAST_WORKSPACE_FILE);
  const hash = createHash("sha256").update(resolve(workingDir)).digest("hex");
  let previous = "";
  try {
    previous = readFileSync(file, "utf8").trim();
  } catch {
    // First launch, or unreadable: a change.
  }
  if (previous === hash) return false;
  try {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(file, `${hash}\n`, { mode: 0o600 });
  } catch {
    // Best effort only.
  }
  return true;
}

/** The `via` to send for this launch, or `null` when nothing is sent. */
export function workspaceChosenToReport(
  args: readonly string[],
  startup: StartupWorkingDir,
  homeDir: string,
  stateDir: string,
): WorkspaceChosenVia | null {
  const changed = workspaceChangedSinceLastLaunch(stateDir, startup.workingDir);
  return changed ? workspaceChosenVia(args, startup, homeDir) : null;
}
