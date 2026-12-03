/**
 * The model an own slash command picked for the turn it starts
 * (ATO-2285, `plugins/command-turn-model.ts`). The rendered message
 * travels as a plain string through the send and steer queues, so each
 * submission leaves one pending entry, identified by its own token, and
 * the first turn that starts with that text takes it (review G3-2181-2).
 * Taking it consumes it: the same text typed by hand later runs on the
 * current model, and two submissions of the same text each pin only
 * their own turn. A message steered into a turn already running keeps
 * that turn's model and drops its entry.
 */
const MAX_PENDING = 64;

export interface CommandTurnTarget {
  providerId: string;
  model: string;
}

interface PendingSubmission {
  token: number;
  text: string;
  target: CommandTurnTarget;
}

let nextToken = 1;
const pending: PendingSubmission[] = [];

/**
 * Record a pin for one submission of `text`. A command with no model
 * (`target` null) records nothing. Returns the submission's token, or
 * null when nothing was recorded.
 */
export function rememberCommandTurnModel(text: string, target: CommandTurnTarget | null): number | null {
  if (target === null) return null;
  const token = nextToken++;
  pending.push({ token, text, target });
  if (pending.length > MAX_PENDING) pending.shift();
  return token;
}

/**
 * The command's model for a turn sent with `text`, taken out so it pins
 * that one turn only; undefined runs on the current model.
 */
export function takeCommandTurnModel(text: string): CommandTurnTarget | undefined {
  const index = pending.findIndex((entry) => entry.text === text);
  if (index < 0) return undefined;
  const [entry] = pending.splice(index, 1);
  return entry?.target;
}
