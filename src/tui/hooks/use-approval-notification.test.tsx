import { render } from "ink-testing-library";
import { Text } from "ink";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useApprovalNotification } from "./use-approval-notification.js";

type Approval = { approvalId: string; tool: string; category?: "shell" } | null;

const NOTIFY = { enabled: true, minDurationMs: 30_000 };

function harness(isTTY: boolean) {
  const writes: string[] = [];
  const raised: unknown[] = [];
  // Stable across renders, as tui-app's memoised `notify` is.
  const deps = { write: (chunk: string) => writes.push(chunk), raise: (note: unknown) => raised.push(note) };
  function Probe({ approval }: { approval: Approval }) {
    useApprovalNotification({ approval, notify: NOTIFY, workingDir: "/w/app", isTTY, deps });
    return <Text>probe</Text>;
  }
  return { writes, raised, Probe };
}

describe("useApprovalNotification (ATO-4568)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("raises the note after the grace while an approval waits on a terminal", () => {
    const { writes, raised, Probe } = harness(true);
    const app = render(<Probe approval={{ approvalId: "a1", tool: "os.shell.run", category: "shell" }} />);
    vi.advanceTimersByTime(29_999);
    expect(writes).toEqual([]);
    // A re-render of the same prompt does not restart the wait.
    app.rerender(<Probe approval={{ approvalId: "a1", tool: "os.shell.run", category: "shell" }} />);
    vi.advanceTimersByTime(1);
    expect(writes.join("")).toContain("os.shell.run");
    expect(raised).toHaveLength(1);
    app.unmount();
  });

  it("stays quiet when the prompt is answered before the grace", () => {
    const { writes, raised, Probe } = harness(true);
    const app = render(<Probe approval={{ approvalId: "a1", tool: "os.shell.run" }} />);
    vi.advanceTimersByTime(10_000);
    app.rerender(<Probe approval={null} />);
    vi.advanceTimersByTime(60_000);
    expect(writes).toEqual([]);
    expect(raised).toEqual([]);
    app.unmount();
  });

  it("stays quiet without a terminal on stderr", () => {
    const { writes, raised, Probe } = harness(false);
    const app = render(<Probe approval={{ approvalId: "a1", tool: "os.shell.run" }} />);
    vi.advanceTimersByTime(60_000);
    expect(writes).toEqual([]);
    expect(raised).toEqual([]);
    app.unmount();
  });
});
