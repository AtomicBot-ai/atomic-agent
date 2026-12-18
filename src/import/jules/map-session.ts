import {
  assistantReplyTurn,
  userTurn,
  type ConversationTurn,
} from "../../session/conversation-turn.js";
import { macroTurnStartsFromTurns } from "../../session/macro-turn-starts.js";
import type { SessionState } from "../../session/session-state.js";
import type { JulesSession } from "./jules-source.js";

/** Prefix applied to imported session ids so they never collide with native ids. */
export const JULES_SESSION_ID_PREFIX = "jules:";

/**
 * A Jules session as a read-only chat of two turns: the task's prompt,
 * then the export's own `summary.md` (plan, code outputs, published
 * branch). `activities.json` is not replayed: its activity kinds are
 * undocumented, and Jules' tool calls ran in a cloud VM that no tool
 * here can stand in for. The patches stay in the export folder.
 */
export function mapJulesSession(
  session: JulesSession,
  fallbackWorkingDir: string,
): SessionState {
  const turns: ConversationTurn[] = [];
  const prompt = session.prompt.trim() || session.title.trim();
  if (prompt) turns.push(userTurn(prompt, session.createdAtMs));
  turns.push(
    assistantReplyTurn(summaryText(session), { at: session.completedAtMs }),
  );
  return {
    id: `${JULES_SESSION_ID_PREFIX}${session.id}`,
    workingDir: fallbackWorkingDir,
    status: "completed",
    knownFacts: [],
    latestResult: null,
    loadedSkills: [],
    loadedTools: [],
    worldSnapshot: null,
    stepCount: 0,
    turnCount: 1,
    macroTurnStarts: macroTurnStartsFromTurns(turns),
    turns,
    createdAt: session.createdAtMs,
    updatedAt: session.completedAtMs,
    lastError: null,
    metadata: {
      importedFrom: "jules",
      julesSessionId: session.id,
      ...(session.title ? { title: session.title } : {}),
    },
  };
}

function summaryText(session: JulesSession): string {
  if (session.summaryMd) return session.summaryMd.trim();
  const lines = [`Jules session ${session.id}`];
  if (session.repo) lines.push(`Repo: ${session.repo}`);
  if (session.status) lines.push(`Status: ${session.status}`);
  return lines.join("\n");
}
