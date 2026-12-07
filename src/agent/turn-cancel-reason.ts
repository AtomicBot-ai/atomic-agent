/**
 * Who stopped a turn (ATO-4565), carried on the abort itself.
 *
 * A host that stops a turn aborts the `AbortController` it passed as
 * `RunTurnOptions.signal`. Aborting with a {@link TurnCancelledError}
 * says who asked: the person's own stop (`user`), the app quitting
 * (`app`), the terminal window closing (`window_closed`) or another
 * signal from outside the app (`signal`). `message_sent` reports it as
 * `cancel_by`, the same property the desktop's `chat_turn_ui` uses
 * (ATO-1026; there it is `user` / `app`).
 *
 * The reason is an `Error` named `AbortError` with "aborted" in its
 * message, so every place that rethrows `signal.reason` still
 * classifies the failure as `cancelled` (`classifyFailure`), exactly as
 * a bare `abort()` did.
 */

export const TURN_CANCEL_BY = ["user", "app", "window_closed", "signal"] as const;
export type TurnCancelBy = (typeof TURN_CANCEL_BY)[number];

export class TurnCancelledError extends Error {
  override readonly name = "AbortError";
  constructor(readonly by: TurnCancelBy) {
    super(`turn aborted (${by})`);
  }
}

/** Who stopped the turn behind `signal`, when the host said so. */
export function turnCancelBy(signal: AbortSignal | undefined): TurnCancelBy | undefined {
  if (!signal?.aborted) return undefined;
  const reason: unknown = signal.reason;
  return reason instanceof TurnCancelledError ? reason.by : undefined;
}

/**
 * The `cancel_by` a quit caused by `signal` reports: SIGHUP is the
 * terminal window closing; any other signal came from outside the app.
 */
export function cancelByForSignal(signal: string | undefined): TurnCancelBy {
  return signal === "SIGHUP" ? "window_closed" : "signal";
}
