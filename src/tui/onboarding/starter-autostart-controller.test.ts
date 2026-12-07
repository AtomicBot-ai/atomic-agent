import { describe, expect, it, vi } from "vitest";

import { STARTER_LOCAL_MODEL_ID } from "../../local-llm/index.js";
import { makeTuiEventBus } from "../make-event-bus.js";
import type { TuiAction } from "../tui-action.js";
import { StarterAutostart } from "./starter-autostart-controller.js";
import { STARTER_MESSAGE_WAITS, STARTER_READY_LINE } from "./starter-autostart.js";

function setup(opts: { cloudReady?: boolean } = {}) {
  const bus = makeTuiEventBus();
  const actions: TuiAction[] = [];
  bus.subscribe((a) => actions.push(a));
  const models = {
    pullModel: vi.fn(async () => undefined),
    cancelPull: vi.fn(async () => undefined),
  };
  const starter = new StarterAutostart(bus, models, () => opts.cloudReady ?? false);
  const queue: string[] = [];
  const park = (text: string, atFront: boolean) => {
    if (atFront) queue.unshift(text);
    else queue.push(text);
  };
  return { bus, actions, models, starter, queue, park };
}

const lines = (actions: readonly TuiAction[]) =>
  actions.flatMap((a) => (a.type === "system_message" ? [a.text] : []));

const weightsStarted = (bus: ReturnType<typeof makeTuiEventBus>, modelId: string = STARTER_LOCAL_MODEL_ID) => {
  bus.emit({
    type: "local_models_pull_started",
    pull: { kind: "chat", modelId: modelId as never, label: modelId, percent: 0, transferredBytes: 0, totalBytes: 0, error: null },
  });
};
const progress = (bus: ReturnType<typeof makeTuiEventBus>, kind: "chat" | "backend" = "chat") =>
  bus.emit({ type: "local_models_pull_progress", kind, percent: 5, transferredBytes: 5, totalBytes: 100 });

describe("StarterAutostart (ATO-4564)", () => {
  it("starts the starter pull without the notify prompt and says so in one line", () => {
    const { actions, models, starter } = setup();
    starter.begin(STARTER_LOCAL_MODEL_ID);
    expect(models.pullModel).toHaveBeenCalledWith(STARTER_LOCAL_MODEL_ID, "with-mmproj", { askNotify: false });
    expect(lines(actions)).toEqual(["Downloading the starter model (1.3 GB). Esc to pick another."]);
    expect(starter.phase).toBe("downloading");
  });

  it("parks a message sent before the model is ready, in typing order, and says so once", () => {
    const { actions, starter, queue, park } = setup();
    starter.begin(STARTER_LOCAL_MODEL_ID);
    expect(starter.holdMessage("first", false, park)).toBe(true);
    expect(starter.holdMessage("second", false, park)).toBe(true);
    // A queued message drained early goes back to the head.
    queue.shift();
    expect(starter.holdMessage("first", true, park)).toBe(true);
    expect(queue).toEqual(["first", "second"]);
    const notices = actions.filter((a) => a.type === "composer_notice");
    expect(notices).toEqual([{ type: "composer_notice", text: STARTER_MESSAGE_WAITS }]);
  });

  it("holds nothing before begin, after the weights land, or on a cloud route", () => {
    const idle = setup();
    expect(idle.starter.holdMessage("hi", false, idle.park)).toBe(false);

    const landed = setup();
    landed.starter.begin(STARTER_LOCAL_MODEL_ID);
    landed.bus.emit({ type: "local_models_pull_finished", kind: "chat" });
    expect(landed.starter.phase).toBe("installing");
    expect(landed.starter.holdMessage("hi", false, landed.park)).toBe(false);

    const cloud = setup({ cloudReady: true });
    cloud.starter.begin(STARTER_LOCAL_MODEL_ID);
    expect(cloud.starter.holdMessage("hi", false, cloud.park)).toBe(false);
  });

  it("says when the model answers, once", () => {
    const { bus, actions, starter } = setup();
    starter.begin(STARTER_LOCAL_MODEL_ID);
    bus.emit({ type: "local_models_pull_finished", kind: "chat" });
    starter.noteDaemonReady();
    starter.noteDaemonReady();
    expect(lines(actions).filter((l) => l === STARTER_READY_LINE)).toHaveLength(1);
    expect(starter.phase).toBe("ready");
  });

  it("reports a failed download (weights or engine) and stops holding", () => {
    for (const kind of ["chat", "backend"] as const) {
      const { bus, actions, starter, park } = setup();
      starter.begin(STARTER_LOCAL_MODEL_ID);
      bus.emit({ type: "local_models_pull_failed", kind, error: "offline" });
      expect(starter.phase).toBe("failed");
      expect(lines(actions).at(-1)).toContain("could not be downloaded: offline");
      expect(starter.holdMessage("hi", false, park)).toBe(false);
    }
  });

  it("Esc stops the running starter download and opens the picker", () => {
    const { bus, models, starter } = setup();
    starter.begin(STARTER_LOCAL_MODEL_ID);
    weightsStarted(bus);
    progress(bus);
    const open = vi.fn();
    expect(starter.pickAnother(open)).toBe(true);
    expect(models.cancelPull).toHaveBeenCalledWith("chat");
    expect(open).toHaveBeenCalledOnce();
    expect(starter.phase).toBeNull();
  });

  it("Esc during the engine download stops the starter's weights when they start, not another model", () => {
    const first = setup();
    first.starter.begin(STARTER_LOCAL_MODEL_ID);
    progress(first.bus, "backend");
    expect(first.starter.pickAnother(() => undefined)).toBe(true);
    expect(first.models.cancelPull).not.toHaveBeenCalled();
    weightsStarted(first.bus);
    progress(first.bus);
    expect(first.models.cancelPull).toHaveBeenCalledOnce();

    const other = setup();
    other.starter.begin(STARTER_LOCAL_MODEL_ID);
    other.starter.pickAnother(() => undefined);
    weightsStarted(other.bus, "gemma-4-e4b");
    progress(other.bus);
    expect(other.models.cancelPull).not.toHaveBeenCalled();
  });

  it("leaves Esc alone when no starter download is in play", () => {
    const { bus, starter } = setup();
    const open = vi.fn();
    expect(starter.pickAnother(open)).toBe(false);
    starter.begin(STARTER_LOCAL_MODEL_ID);
    bus.emit({ type: "local_models_pull_finished", kind: "chat" });
    starter.noteDaemonReady();
    expect(starter.pickAnother(open)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
