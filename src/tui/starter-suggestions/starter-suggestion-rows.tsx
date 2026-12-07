import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { MouseTarget, useMouseCommands } from "../mouse/mouse-context.js";
import { isPrimaryPress } from "../mouse/mouse-event.js";
import { theme } from "../theme/theme.js";
import type { StarterSuggestion } from "../../starter-suggestions/index.js";

export interface StarterSuggestionRowsProps {
  folderName: string;
  /** True when the rows came from this folder's names, not the fallback. */
  specific: boolean;
  items: readonly StarterSuggestion[];
  /** Highlighted row, `null` while the composer has the arrows. */
  cursor: number | null;
}

/**
 * The empty chat's three first tasks (ATO-4566), under the brand mark and
 * above the slash tips, numbered like Codex's and Claude Code's empty-state
 * suggestions. ↓ from the empty composer walks them, Enter or the number
 * fills the composer; a click fills it too, like the tips below. The
 * highlight is `accent` on `badgeBackground`, the pair the theme contrast
 * test checks for an accent badge.
 */
export function StarterSuggestionRows({
  folderName,
  specific,
  items,
  cursor,
}: StarterSuggestionRowsProps): ReactElement {
  const header = specific && folderName.length > 0 ? `Try in ${folderName}` : "Try";
  const hint = cursor === null ? "  ↓ to choose" : "  enter to use · esc to type";
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text color={theme.colors.muted}>{` ${header}`}</Text>
        <Text color={theme.colors.muted} dimColor>{hint}</Text>
      </Text>
      {items.map((item, index) => (
        <SuggestionRow key={item.id} item={item} index={index} selected={cursor === index} />
      ))}
    </Box>
  );
}

interface SuggestionRowProps {
  item: StarterSuggestion;
  index: number;
  selected: boolean;
}

function SuggestionRow({ item, index, selected }: SuggestionRowProps): ReactElement {
  const mouse = useMouseCommands();
  const row = selected ? (
    <Text wrap="truncate" color={theme.colors.accent} backgroundColor={theme.colors.badgeBackground}>
      {` ${theme.glyphs.chevronRight} ${index + 1}  ${item.title} `}
    </Text>
  ) : (
    <Text wrap="truncate">
      <Text color={theme.colors.muted}>{`   ${index + 1}  `}</Text>
      <Text>{item.title}</Text>
    </Text>
  );
  if (!mouse) return row;
  return (
    <MouseTarget
      flexShrink={0}
      onMouse={(hit) => {
        if (!isPrimaryPress(hit.event)) return false;
        // Same as the slash tips: put it in the composer, never send.
        if (mouse.getState().chatFocus !== "editor") {
          mouse.dispatch({ type: "chat_focus_set", focus: "editor" });
        }
        mouse.dispatch({ type: "input_changed", value: item.prompt });
        return true;
      }}
    >
      {row}
    </MouseTarget>
  );
}
