import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { restrictWindowsAcl } from "../config/windows-acl.js";
import { ensureSecretKeyFile, readSecretKeyFile } from "../local-llm/server/managed-api-key.js";

/**
 * ATO-2336: the key another app or device sends to use the local model
 * through `serve`'s `/raw/v1` routes (route-raw-model.ts).
 *
 * It is its own key, apart from the serve API key and the named tokens:
 * the share key reaches the bare model only, never the agent, its tools or
 * its settings, and the agent's keys are not accepted on the raw routes.
 * Handing it to a phone or a second laptop therefore never hands out the
 * agent.
 *
 * Kept in `<stateDir>/model-share.key`, owner-only (0600, a restricted ACL
 * on Windows), written by the same code as the serve key and the managed
 * llama-server key (`ensureSecretKeyFile`), and listed among the state
 * secrets (`getStateSecretPaths`), so an agent tool that reads it asks.
 */

export const MODEL_SHARE_KEY_FILE = "model-share.key";

/** Where the share key lives. */
export function modelShareKeyPath(stateDir: string): string {
  return join(stateDir, MODEL_SHARE_KEY_FILE);
}

/** The share key, or `null` when none was made yet (or it is unreadable). */
export function readModelShareKey(stateDir: string): string | null {
  return readSecretKeyFile(modelShareKeyPath(stateDir));
}

/** The share key, generated on first use; `null` when it can be neither read nor written. */
export function ensureModelShareKey(stateDir: string): string | null {
  return ensureSecretKeyFile(modelShareKeyPath(stateDir));
}

// A Windows sharing violation can last over a second. Only the atomic
// replacement of the same, already restricted file may be retried.
const waits = [25, 50, 100, 200, 300, 450, 700, 1100] as const;
const httpWaits = [...waits, 1500, 2250] as const;

export function* replaceShareKey(
  tmp: string, path: string, move = renameSync, platform = process.platform,
  asyncRequest = false,
): Generator<number, void> {
  for (let attempt = 0; ; attempt++) {
    try {
      move(tmp, path);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      const delay = (asyncRequest ? httpWaits : waits)[attempt];
      if (platform !== "win32" || delay === undefined ||
        !["EPERM", "EACCES", "EBUSY"].includes(code ?? "")) throw error;
      yield delay;
    }
  }
}

function* rotation(stateDir: string, asyncRequest = false): Generator<number, string | null> {
  const path = modelShareKeyPath(stateDir);
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  let owned = false;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(tmp, `${randomBytes(32).toString("hex")}\n`, { encoding: "utf-8", mode: 0o600, flag: "wx" });
    owned = true;
    restrictWindowsAcl(tmp);
    yield* replaceShareKey(tmp, path, renameSync, process.platform, asyncRequest);
    owned = false;
  } catch {
    return null;
  } finally {
    if (owned) {
      try { unlinkSync(tmp); } catch { /* best effort */ }
    }
  }
  try {
    chmodSync(path, 0o600);
  } catch {
    /* best-effort on Windows */
  }
  return readModelShareKey(stateDir);
}

/** Rotate the share key synchronously for the CLI. Keep the old file on replacement failure. */
export function rotateModelShareKey(stateDir: string): string | null {
  const steps = rotation(stateDir);
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return step.value;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, step.value);
  }
}

/** Yield to unrelated HTTP requests between attempts. Closing the generator
 * before the next rename also releases its private file on disconnect. */
export async function rotateModelShareKeyAsync(
  stateDir: string, connected: () => boolean,
): Promise<string | null> {
  const steps = rotation(stateDir, true);
  while (connected()) {
    const step = steps.next();
    if (step.done) return step.value;
    const delay = step.value;
    await new Promise<void>((resume) => setTimeout(resume, delay));
  }
  steps.return(null);
  return null;
}
