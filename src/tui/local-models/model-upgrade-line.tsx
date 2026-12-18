import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { theme } from "../theme/theme.js";
import { modelUpgradeKeys, modelUpgradeQuestion, type ModelUpgradePrompt } from "./model-upgrade-prompt.js";

/**
 * ATO-4567: one quiet line above the composer, no border: the composer
 * stays live under it and the answers are chords (the post-reply offer
 * line's look, ATO-4569/4570).
 */
export function ModelUpgradeLine(props: { prompt: ModelUpgradePrompt }): ReactElement {
  const { prompt } = props;
  return (
    <Box paddingX={1}>
      <Text wrap="truncate-end">
        <Text color={theme.colors.accent}>{modelUpgradeQuestion(prompt)}</Text>
        <Text color={theme.colors.muted}>{`  ${modelUpgradeKeys(prompt)}`}</Text>
      </Text>
    </Box>
  );
}
