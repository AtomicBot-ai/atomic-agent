import { useMemo } from "react";

import { useMouseCommands } from "../mouse/mouse-context.js";
import type { ChatMessage, TuiState } from "../tui-state.js";
import { buildVersionSwitchers, type VersionSwitcher } from "./message-version-views.js";

const NONE: ReadonlyMap<string, VersionSwitcher> = new Map();

/**
 * ATO-3924: the switchers for the chat on screen. The versions are asked
 * for again whenever the transcript changes (the reducer hands a new
 * `messages` array then; a switch re-draws it from the session), and
 * never while a turn runs: the desktop draws no switcher then either,
 * and a switch would be refused.
 * Without the mouse layer (tests, `--no-mouse`) there is nothing to
 * click, so nothing is drawn.
 */
export function useVersionSwitchers(
  messages: readonly ChatMessage[],
  state: TuiState,
): ReadonlyMap<string, VersionSwitcher> {
  const mouse = useMouseCommands();
  const request = mouse?.callbacks.onMessageVersionsRequested;
  const idle = state.status === "idle";
  const cleared = state.clearedQuestions ?? 0;
  return useMemo(() => {
    if (!idle || request === undefined) return NONE;
    return buildVersionSwitchers(messages, request(), cleared);
  }, [request, idle, messages, cleared]);
}
