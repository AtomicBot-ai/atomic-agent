import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import { estimateUsageCostUsd } from "../../llm/provider/usage-cost.js";
import type { EscalationComplete } from "./escalation.js";
import { requireEvidence as check, type Plan } from "./review-contract.js";
import { strata } from "./review-local.js";
import { TransportFailure, type Channel } from "./review-phases.js";

// The local-only contract has no external route. To opt in to distinct
// reviewers, both operator pins must also match the active Fusion bindings.
export function reviewChannels(plan: Plan, mode: ResolvedRunMode, complete?: EscalationComplete): Channel {
  const worker = strata(plan);
  const routes = plan.reviewers;
  if (!routes) return worker;
  function channel(phase: "Judge" | "Review"): Channel {
    const pin = routes![phase];
    if (pin.provider === worker.provider && pin.model === worker.model) return worker;
    const target = phase === "Judge" ? mode.judge : mode.roles?.byRole.review;
    check(
      complete && target && target.providerId === pin.provider && target.model === pin.model,
      "required reviewer unavailable",
    );
    const invoke = complete;
    return {
      ...pin,
      async send({ prompt, schema, limit, signal }) {
        check(schema, "missing response schema");
        try {
          const reply = await invoke({
            providerId: pin.provider,
            model: pin.model,
            signal,
            prompt,
            maxOutputTokens: limit,
            sessionId: plan.session,
            taskId: plan.cycleId,
            phase: "review",
            judgeFormat: { grammar: "", responseFormat: { name: "fusion_review", strict: true, schema } },
          });
          const u = reply.usage;
          return {
            content: reply.content,
            model: reply.modelId,
            stop: reply.invalid === "truncated" ? "length" : reply.invalid === "refused" ? "refusal" : "stop",
            input: u?.promptTokens,
            output: u?.completionTokens,
            cache: u?.cachedTokens,
            costUsd: u && reply.used?.pricing ? estimateUsageCostUsd(u, reply.used.pricing) : undefined,
          };
        } catch (e) {
          const status = (e as { status?: unknown } | null)?.status;
          if (status === 429) throw new TransportFailure(429, "busy");
          throw e;
        }
      },
    };
  }
  return { ...worker, reviewers: { Judge: channel("Judge"), Review: channel("Review") } };
}
