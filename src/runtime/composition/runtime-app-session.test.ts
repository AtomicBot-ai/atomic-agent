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
      session.noteMessageSent("reply");
      session.noteMessageSent("cancelled");
      t = 90_000;
      session.noteClosing(how);
      session.captureClosed();
      expect(client.capture).toHaveBeenCalledWith("app_closed", {
        session_minutes: 1.5,
        turns_in_session: 2,
        how,
        last_actions: ["tab:models", "msg:reply", "msg:cancelled"],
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
