import { homedir } from "node:os";
import { useEffect } from "react";
import {
  suggestStartersForFolder,
  type StarterSuggestionsResult,
} from "../../starter-suggestions/index.js";
import type { TuiAction } from "../tui-action.js";

export type StarterSuggestionsLoader = (dir: string) => Promise<StarterSuggestionsResult>;

/** The real loader: names at the top of `dir` only, never the home folder. */
export const loadStarterSuggestions: StarterSuggestionsLoader = (dir) =>
  suggestStartersForFolder({ dir, homeDir: homedir() });

/**
 * Builds the empty chat's suggestions for `workingDir` once per mount of
 * the splash (it mounts whenever the chat is empty: start, `/new`, a
 * session switch) and hands them to the state. Without `dispatch` (most
 * render tests) nothing is read.
 */
export function useStarterSuggestions(
  workingDir: string,
  dispatch: ((action: TuiAction) => void) | undefined,
  load: StarterSuggestionsLoader = loadStarterSuggestions,
): void {
  useEffect(() => {
    if (!dispatch || workingDir.length === 0) return;
    let live = true;
    load(workingDir).then(
      (result) => {
        if (!live) return;
        dispatch({
          type: "starter_suggestions_loaded",
          view: {
            // The session's own spelling, so the staleness check compares like with like.
            dir: workingDir,
            folderName: result.folderName,
            specific: result.specific,
            items: result.suggestions,
          },
        });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [workingDir, dispatch, load]);
}
