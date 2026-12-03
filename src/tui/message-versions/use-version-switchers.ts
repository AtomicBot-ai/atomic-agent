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
 * Mouse only, as in the desktop: without the mouse layer (tests) or
 * while the terminal reports no clicks (`--no-mouse`, `/mouse off`)
 * there is nothing to click, so nothing is drawn, the same rule as any
 * other control that only a click can reach. `/mouse on|off` posts a
 * chat line, so the transcript changes and the switchers follow.
 */
export function useVersionSwitchers(
  messages: readonly ChatMessage[],
  state: TuiState,
): ReadonlyMap<string, VersionSwitcher> {
  const mouse = useMouseCommands();
  const request = mouse?.callbacks.onMessageVersionsRequested;
  const idle = state.status === "idle";
  const cleared = state.clearedQuestions ?? 0;
  const clickable = mouse?.callbacks.isMouseReportingOn?.() ?? true;
  return useMemo(() => {
    if (!idle || !clickable || request === undefined) return NONE;
    return buildVersionSwitchers(messages, request(), cleared);
  }, [request, idle, clickable, messages, cleared]);
}
