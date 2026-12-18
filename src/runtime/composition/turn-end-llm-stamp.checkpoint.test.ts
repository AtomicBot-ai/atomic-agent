import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  assistantReplyTurn,
  userTurn,
} from "../../session/conversation-turn.js";
import { SESSION_LLM_METADATA_KEY, type SessionLlmStamp } from "../../session/session-llm.js";
import { createEmptySessionState, recordTurn, type SessionState } from "../../session/session-state.js";
import { SessionStore } from "../../session/session-store.js";
import type { TurnProgress } from "../../session/turn-progress.js";
import { pickTurnEndLlmStamp, readStoredLlmStamp } from "./turn-end-llm-stamp.js";

/**
 * ATO-3920, review round 2 (N1): a `/model` stamp saved while a turn runs
 * must survive the turn's later step checkpoints. Every completed step
 * writes the loop's copy of the session, read before the turn started and
 * still carrying the old stamp; without the stored stamp carried through
 * the checkpoint, the turn's end saw its start stamp again and wrote it
 * over the newer choice.
 */

const A: SessionLlmStamp = { providerId: "cloud-a", chatModel: "model-a" };
const B: SessionLlmStamp = { providerId: "cloud-b", chatModel: "model-b" };

function progressAt(step: number, at: number): TurnProgress {
  return {
    stepsDone: step + 1,
    lastStepIndex: step,
    request: "go",
    options: {},
    resumes: 0,
    startedAt: 1_000,
    updatedAt: at,
  } as TurnProgress;
}

describe("a mid-turn /model stamp across step checkpoints (ATO-3920)", () => {
  let dir: string;
  let store: SessionStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "turn-end-llm-ckpt-"));
    store = new SessionStore({ dbFile: join(dir, "sessions.sqlite") });
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the /model stamp when a step checkpoint lands after it", () => {
    const start = createEmptySessionState({
      id: "s1",
      workingDir: dir,
      metadata: { [SESSION_LLM_METADATA_KEY]: A },
    });
    store.save(start);

    // The turn starts: the loop holds the copy read now, stamped A.
    const storedAtStart = readStoredLlmStamp(store, "s1", start.metadata);
    expect(storedAtStart).toEqual(A);
    expect(store.beginTurn("s1", 1_000, progressAt(-1, 1_000))).toBe(true);
    let loopCopy: SessionState = recordTurn(start, userTurn("go", 1_001));

    // Step 1 completes and is checkpointed.
    loopCopy = recordTurn(loopCopy, assistantReplyTurn("step one", 1_002));
    expect(store.checkpointTurn(loopCopy, progressAt(0, 2_000))).toBe(true);

    // `/model` (Telegram, Discord) stamps the session's new choice.
    const row = store.load("s1")!;
    store.save({ ...row, metadata: { ...row.metadata, [SESSION_LLM_METADATA_KEY]: B } });

    // Step 2 completes: its checkpoint writes the loop's stale copy (A).
    loopCopy = recordTurn(loopCopy, assistantReplyTurn("step two", 1_003));
    expect(store.checkpointTurn(loopCopy, progressAt(1, 3_000))).toBe(true);
    expect(readStoredLlmStamp(store, "s1", undefined)).toEqual(B);
    expect(store.load("s1")!.turns).toHaveLength(3);

    // The turn's end, as runtime-turn-service.ts writes it.
    const endStamp = pickTurnEndLlmStamp({
      turnStamp: A,
      storedAtStart,
      storedAtEnd: readStoredLlmStamp(store, "s1", undefined),
    });
    store.finishTurn({
      ...loopCopy,
      status: "pending",
      metadata: { ...loopCopy.metadata, [SESSION_LLM_METADATA_KEY]: endStamp },
    });

    expect(readStoredLlmStamp(store, "s1", undefined)).toEqual(B);
  });

  it("still writes the turn's stamp when nothing changed it mid-turn", () => {
    const start = createEmptySessionState({
      id: "s2",
      workingDir: dir,
      metadata: { [SESSION_LLM_METADATA_KEY]: A },
    });
    store.save(start);
    const storedAtStart = readStoredLlmStamp(store, "s2", start.metadata);
    expect(store.beginTurn("s2", 1_000, progressAt(-1, 1_000))).toBe(true);
    const loopCopy = recordTurn(start, userTurn("go", 1_001));
    expect(store.checkpointTurn(loopCopy, progressAt(0, 2_000))).toBe(true);

    const turnStamp: SessionLlmStamp = { providerId: "cloud-c", chatModel: "model-c" };
    const endStamp = pickTurnEndLlmStamp({
      turnStamp,
      storedAtStart,
      storedAtEnd: readStoredLlmStamp(store, "s2", undefined),
    });
    expect(endStamp).toEqual(turnStamp);
  });
});
