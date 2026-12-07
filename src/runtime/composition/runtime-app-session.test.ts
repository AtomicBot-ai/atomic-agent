import { describe, expect, it, vi } from "vitest";
import type { AnalyticsClient } from "../../analytics/index.js";
import { createRuntimeAppSession } from "./runtime-app-session.js";

function fakeClient() {
  return { capture: vi.fn() } as unknown as AnalyticsClient & { capture: ReturnType<typeof vi.fn> };
}

describe("runtime app session (ATO-4755)", () => {
  it.each(["quit", "ctrl_c", "window_closed", "signal"] as const)(
    "sends app_closed with how=%s once the host said so",
    (how) => {
      const client = fakeClient();
      let t = 0;
      const session = createRuntimeAppSession(() => client, () => t);
      session.noteAction("tab:models");
      session.beginTurn()("reply");
      session.beginTurn()("failed", "transport");
      t = 90_000;
      session.noteClosing(how);
      expect(client.capture).toHaveBeenCalledWith("app_closed", {
        session_minutes: 1.5,
        turns_in_session: 2,
        how,
        last_actions: ["tab:models", "turn:reply", "turn:failed/transport"],
      });
    },
  );

  it("fires once per process, and the first how wins", () => {
    const client = fakeClient();
    const session = createRuntimeAppSession(() => client);
    session.noteClosing("window_closed");
    session.noteClosing("quit");
    session.captureClosed();
    session.captureClosed();
    expect(client.capture).toHaveBeenCalledTimes(1);
    expect(client.capture.mock.calls[0]?.[1]).toMatchObject({ how: "window_closed" });
  });

  it("captures at the moment the host says how it ends, not at the flush", () => {
    const client = fakeClient();
    const session = createRuntimeAppSession(() => client);
    session.noteClosing("quit");
    expect(client.capture).toHaveBeenCalledTimes(1);
    session.captureClosed();
    expect(client.capture).toHaveBeenCalledTimes(1);
  });

  it("counts a turn still running at quit as a turn, ending the ring with turn:cancelled", () => {
    const client = fakeClient();
    const session = createRuntimeAppSession(() => client);
    session.beginTurn()("reply");
    const settle = session.beginTurn();
    session.noteClosing("ctrl_c");
    expect(client.capture.mock.calls[0]?.[1]).toMatchObject({
      turns_in_session: 2,
      last_actions: ["turn:reply", "turn:cancelled"],
    });
    settle("cancelled");
    session.captureClosed();
    expect(client.capture).toHaveBeenCalledTimes(1);
  });

  it("settles a turn only once", () => {
    const client = fakeClient();
    const session = createRuntimeAppSession(() => client);
    const settle = session.beginTurn();
    settle("reply");
    settle("reply");
    session.noteClosing("quit");
    expect(client.capture.mock.calls[0]?.[1]).toMatchObject({ turns_in_session: 1, last_actions: ["turn:reply"] });
  });

  it("a dropped turn is not counted and no longer counts as running", () => {
    const client = fakeClient();
    const session = createRuntimeAppSession(() => client);
    session.beginTurn()(null);
    session.noteClosing("quit");
    expect(client.capture.mock.calls[0]?.[1]).toMatchObject({ turns_in_session: 0, last_actions: [] });
  });

  it("tries again at the flush when the capture on the spot threw", () => {
    let fail = true;
    const capture = vi.fn(() => { if (fail) throw new Error("down"); });
    const session = createRuntimeAppSession(() => ({ capture }) as unknown as AnalyticsClient);
    session.noteClosing("quit");
    fail = false;
    session.captureClosed();
    session.captureClosed();
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it("sends nothing when the host never said how it ends", () => {
    const client = fakeClient();
    const session = createRuntimeAppSession(() => client);
    session.captureClosed();
    expect(client.capture).not.toHaveBeenCalled();
  });

  it("sends nothing while analytics is off", () => {
    const session = createRuntimeAppSession(() => null);
    session.noteClosing("quit");
    expect(() => session.captureClosed()).not.toThrow();
  });

  it("never throws out of shutdown when the client does", () => {
    const client = { capture: () => { throw new Error("down"); } } as unknown as AnalyticsClient;
    const session = createRuntimeAppSession(() => client);
    session.noteClosing("quit");
    expect(() => session.captureClosed()).not.toThrow();
  });
});
