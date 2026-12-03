/**
 * The model an own slash command picked for the turn it starts
 * (ATO-2285, `plugins/command-turn-model.ts`). The rendered message
 * travels as a plain string through the send and steer queues, so the
 * pick is looked up by that text when the turn starts, the same way
 * `rendered-command-texts.ts` recognises a command's typed arguments.
 * A message steered into a turn already running keeps that turn's model.
 */
const MAX_REMEMBERED = 64;

export interface CommandTurnTarget {
  providerId: string;
  model: string;
}

const targetsByText = new Map<string, CommandTurnTarget>();

export function rememberCommandTurnModel(text: string, target: CommandTurnTarget | null): void {
  targetsByText.delete(text);
  if (target === null) return;
  targetsByText.set(text, target);
  if (targetsByText.size > MAX_REMEMBERED) {
    const oldest = targetsByText.keys().next().value;
    if (oldest !== undefined) targetsByText.delete(oldest);
  }
}

/** The command's model for a turn sent with `text`, or undefined for the current one. */
export function commandTurnModelOf(text: string): CommandTurnTarget | undefined {
  return targetsByText.get(text);
}
