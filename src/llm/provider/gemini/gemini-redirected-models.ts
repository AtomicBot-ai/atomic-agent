/**
 * Gemini models Google answers with another model (ATO-4600). Google AI
 * Studio changelog: from 2026-12-01 every request to `gemini-2.5-flash`
 * is served by `gemini-3.5-flash-lite` and every request to
 * `gemini-2.5-pro` by `gemini-3.8-flash`; from 2026-12-15 `gemini-4-argon`
 * by `gemini-4-carbon`. The request does not fail, so a saved entry keeps
 * working; what changes is the model that answers, and with it which
 * request fields that model accepts (`reasoning_effort: "none"` is a 2.5
 * value Gemini 3 and 4 refuse).
 *
 * The saved entry is left as written, as Google itself routes it; this
 * table only lets the request and the hint name the model that answers.
 * `gemini-2.5-flash-lite` is not redirected and stays out.
 *
 * Add a row when Google announces another redirect, with its date.
 */
export interface GeminiRedirect {
  /** The model Google serves instead. */
  readonly to: string;
  /** The day the redirect takes effect, `YYYY-MM-DD` (UTC). */
  readonly since: string;
}

export const GEMINI_REDIRECTED_MODELS: Readonly<Record<string, GeminiRedirect>> = {
  "gemini-2.5-flash": { to: "gemini-3.5-flash-lite", since: "2026-12-01" },
  "gemini-2.5-pro": { to: "gemini-3.8-flash", since: "2026-12-01" },
  "gemini-4-argon": { to: "gemini-4-carbon", since: "2026-12-15" },
};

export interface ActiveGeminiRedirect extends GeminiRedirect {
  /** The model the entry names. */
  readonly from: string;
}

/** The id without Google's `models/` resource prefix, lower-cased. */
function plainGeminiId(modelId: string): string {
  const trimmed = modelId.trim().toLowerCase();
  return trimmed.startsWith("models/") ? trimmed.slice("models/".length) : trimmed;
}

/** The redirect in effect for a model on `now`, or null. */
export function geminiRedirectFor(
  modelId: string,
  now: Date = new Date(),
): ActiveGeminiRedirect | null {
  const from = plainGeminiId(modelId);
  const redirect = GEMINI_REDIRECTED_MODELS[from];
  if (redirect === undefined) return null;
  if (now.toISOString().slice(0, 10) < redirect.since) return null;
  return { from, ...redirect };
}

/** The model that actually answers a request naming `modelId`. */
export function geminiServedModel(modelId: string, now: Date = new Date()): string {
  return geminiRedirectFor(modelId, now)?.to ?? modelId;
}

/**
 * The hint shown on a redirected model's row, or null. The panel row is
 * one line cut at the terminal width, so the model to pick comes first
 * and the reason after it.
 */
export function geminiRedirectHint(modelId: string, now: Date = new Date()): string | null {
  const redirect = geminiRedirectFor(modelId, now);
  if (redirect === null) return null;
  return `answered by ${redirect.to}, pick it (Google redirect since ${redirect.since})`;
}

/** The one-line notice logged when a provider entry names a redirected model. */
export function geminiRedirectNotice(
  entryId: string,
  modelId: string,
  now: Date = new Date(),
): string | null {
  const redirect = geminiRedirectFor(modelId, now);
  if (redirect === null) return null;
  return (
    `Google answers ${redirect.from} with ${redirect.to} since ${redirect.since}; ` +
    `provider "${entryId}" still names ${redirect.from}. Pick ${redirect.to} to name the model that answers.`
  );
}
