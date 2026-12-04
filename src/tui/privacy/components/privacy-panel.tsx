import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { formatApprovalCategory } from "../../../approval/approval-level.js";
import type { SessionGrantsSnapshot } from "../../../approval/approval-gate.js";
import { theme } from "../../theme/theme.js";
import type { PrivacyPanelState } from "../privacy-panel-state.js";
import { offlineEgressLine, type OfflinePanelState } from "../offline-mode.js";
import { shieldCounterLine, shieldUncoveredLine, type ShieldPanelState } from "../privacy-shield.js";
import { PrivacyNamesSection } from "./privacy-names-section.js";

export interface PrivacyPanelProps {
  panel: PrivacyPanelState;
}

export function PrivacyPanel({ panel }: PrivacyPanelProps): ReactElement {
  return (
    <Box flexDirection="column">
      <OfflineSection offline={panel.offline} busy={panel.busy} />
      <ShieldSection shield={panel.shield} busy={panel.busy} />
      <Box marginTop={1}>
        <Text bold color={theme.colors.accentSoft}>
          Analytics
        </Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.colors.muted}>{"   "}anonymous usage </Text>
        <Text
          color={
            panel.analyticsEnabled
              ? theme.colors.accentSoft
              : theme.colors.muted
          }
        >
          {panel.analyticsEnabled ? "on" : "off"}
        </Text>
        {panel.busy ? <Text color={theme.colors.muted}>{"  "}…</Text> : null}
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text color={theme.colors.muted}>
          {"   "}Product analytics + crash reports, fully anonymous. No message
          content, paths, args, or IP ever leave this machine — only an install
          id and coarse counters.
        </Text>
      </Box>
      <Box marginTop={1}>
        <Text bold color={theme.colors.accentSoft}>
          Session grants
        </Text>
      </Box>
      <Box marginTop={1} flexDirection="column">
        {sessionGrantLines(panel.sessionGrants).map((line) => (
          <Text key={line} color={theme.colors.muted}>
            {"   "}
            {line}
          </Text>
        ))}
      </Box>
      {panel.message ? (
        <Box marginTop={1}>
          <Text color={theme.colors.accentSoft}>
            {"   "}
            {panel.message}
          </Text>
        </Box>
      ) : null}
      {panel.lastError ? (
        <Box marginTop={1}>
          <Text color={theme.colors.error}>
            {"   "}
            {panel.lastError}
          </Text>
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text color={theme.colors.muted}>
          {panel.offline.supported
            ? `o: offline ${panel.offline.enabled ? "off" : "on"} · `
            : ""}
          {panel.shield.supported
            ? `m: shield ${panel.shield.enabled ? "off" : "on"} · `
            : ""}
          {panel.shield.names
            ? `n: names ${panel.shield.names.enabled ? "off" : "on"} · `
            : ""}
          a: analytics {panel.analyticsEnabled ? "off" : "on"} · r: refresh
        </Text>
      </Box>
    </Box>
  );
}

/**
 * Offline mode (ATO-1087). Every value comes from the agent's kill switch
 * (ATO-1084): an agent without it gets a plain "not available" line and no
 * toggle; the counter line is the agent's own number, never a stand-in.
 */
function OfflineSection({
  offline,
  busy,
}: {
  offline: OfflinePanelState;
  busy: boolean;
}): ReactElement {
  if (!offline.supported) {
    return (
      <Box flexDirection="column">
        <Text bold color={theme.colors.accentSoft}>
          Offline mode
        </Text>
        <Box marginTop={1}>
          <Text color={theme.colors.muted}>
            {"   "}not available in this agent build
          </Text>
        </Box>
      </Box>
    );
  }
  const egress = offlineEgressLine(offline.egress);
  return (
    <Box flexDirection="column">
      <Text bold color={theme.colors.accentSoft}>
        Offline mode
      </Text>
      <Box marginTop={1}>
        <Text color={theme.colors.muted}>{"   "}offline mode </Text>
        <Text
          color={offline.enabled ? theme.colors.accentSoft : theme.colors.muted}
        >
          {offline.enabled ? "on" : "off"}
        </Text>
        {busy ? <Text color={theme.colors.muted}>{"  "}…</Text> : null}
      </Box>
      <Box>
        <Text color={theme.colors.muted}>
          {"   "}
          {egress ?? "could not read the outbound counter from the agent"}
        </Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.colors.muted}>
          {"   "}When on, the agent blocks network requests to anything but this
          computer. The count above is what the agent sent to other hosts.
        </Text>
      </Box>
    </Box>
  );
}

/**
 * Privacy Shield (ATO-1082). On/off and the agent's own "masked N"
 * counter; an agent without the control gets a plain line and no toggle.
 */
function ShieldSection({
  shield,
  busy,
}: {
  shield: ShieldPanelState;
  busy: boolean;
}): ReactElement {
  const header = (
    <Box marginTop={1}>
      <Text bold color={theme.colors.accentSoft}>
        Privacy Shield
      </Text>
    </Box>
  );
  if (!shield.supported) {
    return (
      <Box flexDirection="column">
        {header}
        <Box marginTop={1}>
          <Text color={theme.colors.muted}>
            {"   "}not available in this agent build
          </Text>
        </Box>
      </Box>
    );
  }
  const counter = shieldCounterLine(shield);
  const uncovered = shieldUncoveredLine(shield);
  return (
    <Box flexDirection="column">
      {header}
      <Box marginTop={1}>
        <Text color={theme.colors.muted}>{"   "}privacy shield </Text>
        <Text color={shield.enabled ? theme.colors.accentSoft : theme.colors.muted}>
          {shield.enabled ? "on" : "off"}
        </Text>
        {busy ? <Text color={theme.colors.muted}>{"  "}…</Text> : null}
      </Box>
      {uncovered ? (
        <Box>
          <Text color={theme.colors.warn}>
            {"   "}
            {uncovered}
          </Text>
        </Box>
      ) : null}
      <Box>
        <Text color={theme.colors.muted}>
          {"   "}
          {counter ?? "could not read the masked counter from the agent"}
        </Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.colors.muted}>
          {"   "}When on, emails, phone numbers, card numbers, IBANs and keys are
          replaced with placeholders before a request goes to a cloud model, and
          put back in the answer on this computer. Local models see the real text.
        </Text>
      </Box>
      <PrivacyNamesSection shield={shield} busy={busy} />
    </Box>
  );
}

/**
 * Read-only summary of the active session's point grants (`[s]` / `[a]`
 * in the approval prompt). In-memory, cleared when the session is
 * switched / restarted, never persisted — spelled out so the operator can
 * see what is currently allowed without waiting for a prompt to go silent.
 */
function sessionGrantLines(grants: SessionGrantsSnapshot): string[] {
  const { categories, shapes } = grants;
  const sites = grants.sites ?? [];
  if (categories.length === 0 && shapes.length === 0 && sites.length === 0) {
    return [
      "none active — grants you make with [s] / [a] at a prompt appear here for this session",
    ];
  }
  const lines: string[] = [];
  if (categories.length > 0) {
    lines.push(
      `categories: ${categories.map(formatApprovalCategory).join(", ")}`,
    );
  }
  if (shapes.length > 0) {
    lines.push(`shell commands: ${shapes.join(", ")}`);
  }
  if (sites.length > 0) {
    lines.push(
      `sites: ${sites.map((g) => `${formatApprovalCategory(g.category)} on ${g.host}`).join(", ")}`,
    );
  }
  lines.push("cleared when you switch or start a session; never persisted");
  return lines;
}
