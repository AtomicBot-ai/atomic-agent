import { OpenAiHttpError } from "../openai/openai-http.js";
import { parseRateLimitHeaders, type RateLimitWindow } from "../rate-limits.js";
import { errorWords } from "./chatgpt-error-words.js";
import { ChatgptSignInRequiredError, OAuthFlowError, SignInRequiredError } from "./oauth-errors.js";
import type { OAuthTokens } from "./oauth-types.js";

const MAX_ERROR_BODY = 2_000;

/** The parts of a non-2xx answer the error is built from. */
export interface ChatgptErrorResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/**
 * A non-2xx answer as a typed error, plus any rate-limit windows its
 * headers carried. Moved out of `subscription-oauth-provider.ts` unchanged.
 */
export async function chatgptHttpError(
  response: ChatgptErrorResponse,
  ctx: { url: string; providerId: string; now: number },
): Promise<{ error: OpenAiHttpError; limits: RateLimitWindow[] }> {
  let text = "";
  try {
    text = (await response.text()).slice(0, MAX_ERROR_BODY);
  } catch {
    text = "";
  }
  const retryAfter = Number(response.headers.get("retry-after"));
  const limits = parseRateLimitHeaders(response.headers, ctx.now);
  const error = new OpenAiHttpError(
    `ChatGPT answered ${response.status}${text ? `: ${errorWords(text)}` : ""}`,
    response.status,
    ctx.url,
    false,
    Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null,
    ctx.providerId,
  );
  return { error, limits };
}

/** Token reads and refreshes, with sign-in failures given one remedy. */
export async function readChatgptTokens(
  read: () => Promise<OAuthTokens>,
  providerId: string,
): Promise<OAuthTokens> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof SignInRequiredError) {
      throw new ChatgptSignInRequiredError(err.reason, { cause: err });
    }
    // Codex treats a 401 from the token endpoint as a refused refresh
    // token, whatever the body's `error` says (manager.rs
    // `request_chatgpt_token_refresh`).
    if (err instanceof OAuthFlowError && err.status === 401) {
      throw new ChatgptSignInRequiredError("refresh_unauthorized", { cause: err });
    }
    if (err instanceof OAuthFlowError) {
      throw new OpenAiHttpError(
        `Could not renew the ChatGPT sign-in (${err.code})`,
        err.status ?? null,
        "https://auth.openai.com/oauth/token",
        false,
        null,
        providerId,
      );
    }
    throw err;
  }
}

/** Read a response body to the end so its connection is released. */
export async function drainResponse(response: { text(): Promise<string> }): Promise<void> {
  try {
    await response.text();
  } catch {
    // nothing to release
  }
}
