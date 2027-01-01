import { requireEvidence as check, sha } from "./review-contract.js";
import type { Plan } from "./review-contract.js";
import { ContextLimit, TransportFailure } from "./review-phases.js";
import type { Channel } from "./review-phases.js";

// Opt-in, operator-created local review only. Never resolve a URL, a model
// alias or credentials from the task, an attachment, or a redirect.
export const localModel = "qwen3.8-flash-next-unsloth-ud-iq4_xs";
const origin = "http://127.0.0.1:9933/v1";
export function strata(plan: Plan): Channel {
  check(
    plan.source === "runtime" &&
      (plan.provider === "strata" || plan.provider === "strata-flash-next") &&
      plan.model === localModel,
    "plan does not authorise local Strata",
  );
  return {
    provider: plan.provider,
    model: localModel,
    resource: "strata.9933",
    configSha256: sha(
      JSON.stringify({
        origin,
        model: localModel,
        temperature: 0,
        thinking: false,
        stream: false,
        reasoning: "none",
      }),
    ),
    server: "127.0.0.1:9933",
    async send({ prompt, schema, limit, signal }) {
      const abort = AbortSignal.any([signal, AbortSignal.timeout(900000)]);
      async function call(path: string, body?: object) {
        const res = await fetch(origin + path, {
          signal: abort,
          redirect: "error",
          ...(body
            ? {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
              }
            : {}),
        });
        if (!res.ok) {
          const error = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
          throw new TransportFailure(res.status, error?.error?.code ?? "http");
        }
        return await res.json();
      }
      const state = (await call("/status")) as {
        loaded: boolean;
        model: string;
        context: { max_positions: number };
        structured_output?: { formats: string[] };
      };
      check(
        state.loaded &&
          state.model === localModel &&
          (!schema || state.structured_output?.formats.includes("json_schema")),
        "local service unavailable",
      );
      const body = {
        model: localModel,
        messages: [{ role: "user", content: prompt }],
        temperature: 0,
        stream: false,
        max_tokens: limit,
        reasoning_effort: "none",
        chat_template_kwargs: { enable_thinking: false },
        ...(schema
          ? {
              response_format: {
                type: "json_schema",
                json_schema: { name: "fusion_review", schema, strict: true },
              },
            }
          : {}),
      };
      const count = (await call("/messages/count_tokens", body)) as { input_tokens: number };
      check(
        Number.isSafeInteger(count.input_tokens) &&
          count.input_tokens > 0 &&
          Number.isSafeInteger(state.context.max_positions) &&
          state.context.max_positions > 0,
        "invalid context metadata",
      );
      const reserved = limit + 512;
      if (count.input_tokens + reserved > state.context.max_positions)
        throw new ContextLimit(count.input_tokens, reserved, state.context.max_positions);
      const result = (await call("/chat/completions", body)) as {
        model: string;
        choices: { message: { content?: string; refusal?: string }; finish_reason: string }[];
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
        };
      };
      const c = result.choices[0];
      check(c && result.model && c.finish_reason, "incomplete response");
      return {
        content: c.message.content ?? "",
        stop: c.message.refusal ? "refusal" : c.finish_reason,
        input: result.usage?.prompt_tokens,
        output: result.usage?.completion_tokens,
        cache: result.usage?.prompt_tokens_details?.cached_tokens,
        model: result.model,
      };
    },
  };
}
