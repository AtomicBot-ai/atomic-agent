import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { stepRef, type VersionSwitcher } from "../message-versions/message-version-views.js";
import { isPrimaryPress } from "../mouse/mouse-event.js";
import { MouseTarget, useMouseCommands } from "../mouse/mouse-context.js";
import { theme } from "../theme/theme.js";

interface ChatVersionSwitcherProps {
  readonly switcher: VersionSwitcher;
}

/**
 * ATO-3924: "‹ 2/3 ›" on a question with edited versions or under an
 * answer with other answers, as the desktop draws it (ATO-2470) and as
 * ChatGPT and Claude.ai do. A click on an arrow puts that version in the
 * chat (`onMessageVersionSwitchRequested`); the chat is then drawn again
 * from the session, so the switcher reads its new place from there.
 *
 * Both arrows stay at the ends, just dimmed and inert, so the footer row
 * never shifts: the desktop's rule. Same muted grey as `[copy]` and
 * `[try again]`, on their row, so the message's height does not change.
 */
export function ChatVersionSwitcher({ switcher }: ChatVersionSwitcherProps): ReactElement {
  const mouse = useMouseCommands();
  const { view } = switcher;
  const go = (dir: -1 | 1): boolean => {
    const ref = stepRef(view, dir);
    if (ref === null || !mouse) return false;
    mouse.callbacks.onMessageVersionSwitchRequested?.({
      priorQuestions: switcher.priorQuestions,
      ref,
      ...(switcher.expectText !== undefined ? { expectText: switcher.expectText } : {}),
    });
    return true;
  };
  const arrow = (dir: -1 | 1, glyph: string): ReactElement => {
    const live = stepRef(view, dir) !== null;
    const label = (
      <Text color={theme.colors.muted} dimColor={!live}>
        {glyph}
      </Text>
    );
    if (!mouse || !live) return label;
    return (
      <MouseTarget
        flexShrink={0}
        onMouse={(hit) => {
          if (!isPrimaryPress(hit.event)) return false;
          go(dir);
          return true;
        }}
      >
        {label}
      </MouseTarget>
    );
  };
  return (
    <Box flexDirection="row" flexShrink={0} marginRight={1}>
      {arrow(-1, "‹")}
      <Text color={theme.colors.muted}>{` ${view.pos}/${view.total} `}</Text>
      {arrow(1, "›")}
    </Box>
  );
}
