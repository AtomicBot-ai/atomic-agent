/**
 * "The server forgot our session" (ATO-4056).
 *
 * A Streamable HTTP server that restarted or timed out an idle session
 * answers any request carrying the old `Mcp-Session-Id` with HTTP 404.
 * The spec (2025-06-18, Session Management) says the client MUST then
 * start a new session with a fresh `initialize`; the server never ran
 * the request, so sending it once more on the new session is safe.
 * Precedent: Prime Agent's runtime client reinitialises and retries
 * once on exactly this answer (PrimeIntellect-ai/prime-agent#4372).
 *
 * The SDK raises a `StreamableHTTPError` whose `code` is the HTTP
 * status; matched by shape so this file needs no SDK import.
 */
export function isMcpSessionExpired(err: unknown, hadSession: boolean): boolean {
  if (!hadSession) return false;
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === 404
  );
}
