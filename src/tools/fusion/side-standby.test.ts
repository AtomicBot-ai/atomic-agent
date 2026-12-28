import { describe,it,expect } from "vitest";
import { parseLlmRunModeConfig,scrubRunModeProviderPins } from "../../config/llm-run-mode-config.js";
import { withReserve, type SideReserve,type SideSwitch } from "./side-standby.js";
import type { EscalationComplete } from "./escalation.js";

const chat="chatgpt-sub-2",claude="claude-cli";
const refs=[{id:chat,kind:"subscription-oauth"},{id:claude,kind:"subscription-cli"}];
const base={judges:2,advisors:1,standby:[],total:4};
function setup(err:unknown, opts:Partial<SideReserve>={}, failBoth=false){
  const events:SideSwitch[]=[],calls:Parameters<EscalationComplete>[0][]=[];
  const reserve:SideReserve={providerId:chat,model:"gpt-6.3-astra",pricing:undefined,
    notify:e=>events.push(e),active:()=>true,...opts};
  const controller=new AbortController();
  const call={providerId:claude,model:"claude-opus-5-6",signal:controller.signal,prompt:"same",maxOutputTokens:700};
  const complete:EscalationComplete=async c=>{
    calls.push(c); if(err && (calls.length===1 || failBoth)) throw err;return {content:"ok"};
  };
  return {events,calls,call,complete,reserve,controller};
}
describe("Claude-only review quota reserve",()=>{
  for (const role of ["judge","advisor"] as const) {
    it(role+" is a separate opt-in",()=>{
      const key=role+"Standby",control={...base,[key]:chat};
      const mode=parseLlmRunModeConfig({fusion:{control}},refs,"mode");
      expect(mode.fusion?.control).toEqual(control);
      for(const id of [chat,claude])expect(scrubRunModeProviderPins(mode,id)?.fusion?.control).toEqual(base);
      expect(()=>parseLlmRunModeConfig({fusion:{control}},refs.slice(1),"mode")).toThrow();
      expect(()=>parseLlmRunModeConfig({fusion:{control:{...base,[key]:claude}}},refs,"mode")).toThrow();
    });
    it.each(["HTTP 429","quota exhausted"])(role+" redirects once on %s",async msg=>{
      const a=setup(Error(msg));
      const ans=await withReserve(a.complete,a.reserve,role,"id",()=>{})(a.call);
      expect(ans.content).toBe("ok");
      expect(a.calls).toEqual([a.call,{...a.call,providerId:chat,model:a.reserve.model}]);
      expect(a.events).toHaveLength(1);
      expect(a.events[0]).toMatchObject({role,from:claude,to:chat});
    });
  }
  it.each(["401 quota exceeded","quota exhausted budget","timed out HTTP 429","cancelled 429","network",
    Object.assign(Error("HTTP 429"),{partial:true}),Object.assign(Error("HTTP 429"),{usage:{}})])("keeps original failure %s",async err=>{
    const a=setup(err);
    await expect(withReserve(a.complete,a.reserve,"judge","id",()=>{})(a.call)).rejects.toBe(err);
    expect(a.calls.length).toBe(1);
  });
  it.each(["disabled","aborted","cap","stopped","other","wrongTarget","wrongModel","both"])("guard %s",async test=>{
    const a=setup(Error("quota exhausted"),{},test==="both");
    if(test==="aborted")a.controller.abort();
    if(test==="cap")a.reserve.pricing={input:99,output:99};
    if(test==="stopped")a.reserve.active=()=>false;
    if(test==="other")a.call.providerId="strata";
    if(test==="wrongTarget")a.reserve.providerId="other";
    if(test==="wrongModel")a.reserve.model="claude";
    await expect(withReserve(a.complete,test==="disabled"?undefined:a.reserve,"advisor","id",()=>{},0.001)(a.call)).rejects.toThrow("quota exhausted");
    expect(a.calls.length).toBe(test==="both"?2:1);
  });
  it("keeps the original successful answer",async()=>{
    const a=setup(null);
    expect(await withReserve(a.complete,a.reserve,"judge","id",()=>{})(a.call)).toEqual({content:"ok"});
    expect(a.calls.length).toBe(1);
  });
});
