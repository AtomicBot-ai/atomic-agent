import { describe, expect, it, vi } from "vitest";

import { STARTER_LOCAL_MODEL_ID } from "../../local-llm/index.js";
import { makeTuiEventBus } from "../make-event-bus.js";
import type { TuiAction } from "../tui-action.js";
import { StarterAutostart } from "./starter-autostart-controller.js";
import { STARTER_MESSAGE_WAITS, STARTER_READY_LINE } from "./starter-autostart.js";

type Bus = ReturnType<typeof makeTuiEventBus>;

function setup(opts: { cloudReady?: boolean; backendReady?: boolean } = {}) {
  const bus = makeTuiEventBus();
  const actions: TuiAction[] = [];
  bus.subscribe((a) => actions.push(a));
  let backend = opts.backendReady ?? true;
  let finishEngine: () => void = () => undefined;
  const models = {
    pullModel: vi.fn(async () => undefined),
    pullBackend: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishEngine = () => {
            backend = true;
            resolve();
          };
        }),
    ),
    cancelPull: vi.fn(async () => undefined),
  };
  const starter = new StarterAutostart(bus, models, {
    cloudReady: () => opts.cloudReady ?? false,
    backendReady: () => backend,
  });
  const queue: string[] = [];
  const park = (text: string, atFront: boolean) => {
    if (atFront) queue.unshift(text);
    else queue.push(text);
  };
  return { bus, actions, models, starter, queue, park, finishEngine: () => finishEngine() };
}

const lines = (actions: readonly TuiAction[]) =>
  actions.flatMap((a) => (a.type === "system_message" ? [a.text] : []));

const weightsStarted = (bus: Bus, modelId: string = STARTER_LOCAL_MODEL_ID) => {
  bus.emit({
    type: "local_models_pull_started",
    pull: { kind: "chat", modelId: modelId as never, label: modelId, percent: 0, transferredBytes: 0, totalBytes: 0, error: null },
  });
};
const progress = (bus: Bus, kind: "chat" | "backend" = "chat") =>
  bus.emit({ type: "local_models_pull_progress", kind, percent: 5, transferredBytes: 5, totalBytes: 100 });
const tick = () => new Promise((r) => setImmediate(r));

describe("StarterAutostart (ATO-4564)", () => {
  it("starts the starter pull without the notify prompt and says so in one line", async () => {
    const { actions, models, starter } = setup();
    starter.begin(STARTER_LOCAL_MODEL_ID);
    await tick();
    expect(models.pullBackend).not.toHaveBeenCalled();
    expect(models.pullModel).toHaveBeenCalledWith(STARTER_LOCAL_MODEL_ID, "with-mmproj", { askNotify: false, trigger: "first_run" });
    expect(lines(actions)).toEqual(["Downloading the starter model (1.3 GB). esc to pick another."]);
    expect(starter.phase).toBe("downloading");
  });

  it("fetches the engine first on a fresh install, then the weights", async () => {
    const { models, starter, finishEngine } = setup({ backendReady: false });
    starter.begin(STARTER_LOCAL_MODEL_ID);
    await tick();
    expect(models.pullBackend).toHaveBeenCalledOnce();
    expect(models.pullModel).not.toHaveBeenCalled();
    finishEngine();
    await tick();
    expect(models.pullModel).toHaveBeenCalledOnce();
  });

  it("parks a message sent before the model is ready, in typing order, and says so once", () => {
    const { actions, starter, queue, park } = setup();
    starter.begin(STARTER_LOCAL_MODEL_ID);
    expect(starter.holdMessage("first", false, park)).toBe(true);
    expect(starter.holdMessage("second", false, park, 1)).toBe(true);
    // A queued message drained early goes back to the head.
    queue.shift();
    expect(starter.holdMessage("first", true, park)).toBe(true);
    expect(queue).toEqual(["first", "second"]);
    const notices = actions.filter((a) => a.type === "composer_notice");
    expect(notices).toEqual([{ type: "composer_notice", text: STARTER_MESSAGE_WAITS }]);
  });

  it("keeps typing order while the server starts: a new message parks behind the parked ones", () => {
    const { bus, starter, queue, park } = setup();
    starter.begin(STARTER_LOCAL_MODEL_ID);
    starter.holdMessage("A", false, park, 0);
    starter.holdMessage("B", false, park, 1);
    bus.emit({ type: "local_models_pull_finished", kind: "chat" });
    expect(starter.phase).toBe("installing");
    expect(starter.holdMessage("C", false, park, queue.length)).toBe(true);
    expect(queue).toEqual(["A", "B", "C"]);
  });

  it("holds nothing before begin, once the weights landed with nothing parked, or on a cloud route", () => {
    const idle = setup();
    expect(idle.starter.holdMessage("hi", false, idle.park)).toBe(false);

    const landed = setup();
    landed.starter.begin(STARTER_LOCAL_MODEL_ID);
    landed.bus.emit({ type: "local_models_pull_finished", kind: "chat" });
    expect(landed.starter.holdMessage("hi", false, landed.park, 0)).toBe(false);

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

  it("Esc during the engine download: the starter's weights never start, and a re-picked starter is not cancelled", async () => {
    const { bus, models, starter, finishEngine } = setup({ backendReady: false });
    starter.begin(STARTER_LOCAL_MODEL_ID);
    await tick();
    progress(bus, "backend");
    expect(starter.pickAnother(() => undefined)).toBe(true);
    finishEngine();
    await tick();
    expect(models.pullModel).not.toHaveBeenCalled();
    // The person picks the starter in the picker: its own pull runs on.
    weightsStarted(bus);
    progress(bus);
    expect(models.cancelPull).not.toHaveBeenCalled();
  });

  it("Esc between the weights' start and their first progress stops them there, unless the person picks a model", () => {
    const first = setup();
    first.starter.begin(STARTER_LOCAL_MODEL_ID);
    weightsStarted(first.bus);
    first.starter.pickAnother(() => undefined);
    expect(first.models.cancelPull).not.toHaveBeenCalled();
    progress(first.bus);
    expect(first.models.cancelPull).toHaveBeenCalledOnce();

    const picked = setup();
    picked.starter.begin(STARTER_LOCAL_MODEL_ID);
    weightsStarted(picked.bus);
    picked.starter.pickAnother(() => undefined);
    picked.starter.noteUserPick();
    progress(picked.bus);
    expect(picked.models.cancelPull).not.toHaveBeenCalled();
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
