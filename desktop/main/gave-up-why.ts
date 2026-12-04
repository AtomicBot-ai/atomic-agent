/**
 * ATO-1751: why the local model server kept stopping, in a few plain words,
 * for the notice the supervisor sends when it stops restarting it
 * (daemon-supervisor.ts `gave_up`). The window shows it beside a Restart
 * button, as VS Code says "The extension host terminated unexpectedly 3 times
 * within the last 5 minutes" with its Restart button.
 *
 * The fault is the server log's failure line (server-fault-line.ts), which
 * can hold paths and model names: only the agent's word for it
 * (engine-exit-words.ts) becomes text here; the line itself stays a tooltip.
 *
 * Pure: no fs, no Electron.
 */

import { engineExitWordIn, type EngineExitWord } from "./engine-exit-words.js";

const WHY: Record<EngineExitWord, string> = {
  port_in_use: "another program is using its port",
  out_of_memory: "not enough memory for this model",
  model_file_missing: "the model file is missing",
  model_file_corrupt: "the model file is damaged",
  model_unsupported: "this model is too new for the engine",
  gpu_driver: "a graphics driver or engine library problem",   // also a library the engine loads, missing (engine-exit-words.ts)
};

/** The plain reason for a fault line, or null when the line names none the agent knows. */
export function gaveUpWhy(fault: string | null): string | null {
  const word = engineExitWordIn(fault);
  return word ? WHY[word] : null;
}
