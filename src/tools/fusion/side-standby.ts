import type { WorkerPricing } from "./worker-result.js";
import { worstCaseCostUsd, type EscalationComplete } from "./escalation.js";
import { quotaReason, type SwitchReason } from "./standby.js";

export type SideSwitch = {
  id:string; role:"judge"|"advisor"; from:string; to:string; model:string; cause:SwitchReason;
};
export type SideReserve = {
  providerId:string; model:string; pricing:WorkerPricing | undefined;
  active:()=>boolean; notify:(event:SideSwitch)=>void;
};

/** One non-streaming review only. Never rerun a worker, a tool or an operational advisor. */
export function withReserve(
  complete: EscalationComplete, reserve: SideReserve | undefined,
  role: SideSwitch["role"], id:string, change:(event:SideSwitch)=>void, maxUsd?:number,
): EscalationComplete {
  if (!reserve) return complete;
  return async call => {
    try {
      return await complete(call);
    } catch (error) {
      const cause = quotaReason(error instanceof Error ? error.message :
        typeof error === "string" ? error : undefined);
      if (!cause || call.providerId !== "claude-cli" || reserve.providerId !== "chatgpt-sub-2" ||
          !/^gpt-[a-z0-9._-]+$/i.test(reserve.model) ||
          (error && typeof error === "object" && ["usage","content","partial","toolCalls"].some(k => k in error)) ||
          call.signal.aborted || !reserve.active() ||
          (reserve.pricing && maxUsd !== undefined &&
            worstCaseCostUsd(call.prompt.length, call.maxOutputTokens, reserve.pricing) > maxUsd)) throw error;
      const event = {id,role,from:call.providerId,to:reserve.providerId,model:reserve.model,cause};
      change(event);
      reserve.notify(event);
      const answer = await complete({...call,providerId:reserve.providerId,model:reserve.model});
      return {...answer, used:{pricing:reserve.pricing}};
    }
  };
}
