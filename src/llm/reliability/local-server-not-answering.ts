import { TransportError } from "./llm-failures.js";

/**
 * ATO-4038: a turn on Ollama or LM Studio running on this machine whose
 * server refused the connection. Before, the outage wait showed
 * "no connection" and the turn ended on `fetch failed`, the same words a
 * dead network gets, with nothing saying which program to start. This
 * names the server, its address and how to start it, during the wait
 * (the `provider_waiting` reason) and after it.
 *
 * The wait itself is unchanged: an external server is the operator's to
 * run and may come back on its own (`local-engine-state.ts`). Modelled on
 * `AtomicChatNotRunningError` / `LocalEngineDownError`: still a
 * `transport` failure, the refusal kept on `cause`. Precedent: OpenClaw's
 * local service diagnostics (591ab3558a), which say Ollama is not
 * answering and how to fix it.
 */

export const LOCAL_SERVER_NOT_ANSWERING_CODE = "local_server_not_answering";

/** A local server we know how to start. */
export type LocalServerApp = "ollama" | "lmstudio";

export interface LocalServerIdentity {
  readonly app: LocalServerApp;
  /** The address the turn was sent to, as configured. */
  readonly url: string;
}

const APP_NAME: Record<LocalServerApp, string> = { ollama: "Ollama", lmstudio: "LM Studio" };

/** The sentence every surface shows. */
export function localServerNotAnsweringMessage(server: LocalServerIdentity): string {
  return `${APP_NAME[server.app]} isn't answering at ${server.url}. Open ${APP_NAME[server.app]}, or start it with: atomic-agent local-servers start ${server.app}`;
}

export class LocalServerNotAnsweringError extends TransportError {
  readonly reasonCode = LOCAL_SERVER_NOT_ANSWERING_CODE;

  constructor(
    readonly providerId: string | undefined,
    readonly server: LocalServerIdentity,
    cause?: unknown,
  ) {
    super(localServerNotAnsweringMessage(server), null, server.url, cause === undefined ? undefined : { cause });
    this.name = "LocalServerNotAnsweringError";
  }
}

export function isLocalServerNotAnswering(err: unknown): err is LocalServerNotAnsweringError {
  return err instanceof LocalServerNotAnsweringError;
}
