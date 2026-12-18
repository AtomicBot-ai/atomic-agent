import { describe, expect, it } from "vitest";

import {
  isBareTuiLaunchFlag,
  nonInteractiveStdinError,
  parseTuiArgs,
  selfUpdateRelaunchArgs,
  TUI_HELP,
} from "./tui-args.js";

describe("nonInteractiveStdinError", () => {
  it("refuses a piped stdin with an actionable sentence", () => {
    const message = nonInteractiveStdinError({ isTTY: undefined });
    expect(message).toContain("needs an interactive terminal");
    expect(message).toContain("atomic-agent run");
  });

  it("stays silent on a real terminal", () => {
    expect(nonInteractiveStdinError({ isTTY: true })).toBeNull();
  });

  it("defaults to the real process.stdin", () => {
    // Vitest workers run with piped stdio, so the default argument is the
    // non-TTY case — the exact environment the guard exists for.
    expect(nonInteractiveStdinError()).not.toBeNull();
  });
});

describe("parseTuiArgs", () => {
  it("still reports unknown flags as usage errors", () => {
    expect(parseTuiArgs(["--definitely-not-a-flag"])).toHaveProperty("error");
  });
});

describe("parseTuiArgs mouse flags", () => {
  it("defers to the config by default", () => {
    const parsed = parseTuiArgs([]);
    expect(parsed).toMatchObject({ mouse: null });
  });

  it("--no-mouse turns reporting off for the run", () => {
    expect(parseTuiArgs(["--no-mouse"])).toMatchObject({ mouse: false });
  });

  it("--mouse forces reporting on even when the config disabled it", () => {
    expect(parseTuiArgs(["--mouse"])).toMatchObject({ mouse: true });
  });

  it("advertises both flags in --help", () => {
    expect(TUI_HELP).toContain("--no-mouse");
    expect(TUI_HELP).toContain("--mouse");
  });
});

describe("parseTuiArgs --fake-update", () => {
  it("stays off by default", () => {
    expect(parseTuiArgs([])).toMatchObject({ fakeUpdateVersion: null });
  });

  it("captures the pretended version", () => {
    expect(parseTuiArgs(["--fake-update", "9.9.9"])).toMatchObject({
      fakeUpdateVersion: "9.9.9",
    });
  });

  it("tolerates a v-prefixed version, since releases are tagged that way", () => {
    expect(parseTuiArgs(["--fake-update", "v9.9.9"])).toMatchObject({
      fakeUpdateVersion: "9.9.9",
    });
  });

  it("refuses a missing or flag-shaped value", () => {
    expect(parseTuiArgs(["--fake-update"])).toHaveProperty("error");
    expect(parseTuiArgs(["--fake-update", "--no-mouse"])).toHaveProperty(
      "error",
    );
  });

  it("advertises the flag in --help", () => {
    expect(TUI_HELP).toContain("--fake-update");
  });
});

describe("parseTuiArgs --onboarding", () => {
  it("is off by default", () => {
    expect(parseTuiArgs([])).toMatchObject({ onboarding: false });
  });

  it("asks for first-time setup on this launch", () => {
    expect(parseTuiArgs(["--onboarding"])).toMatchObject({ onboarding: true });
  });

  it("refuses to be combined with --skip-llama-setup", () => {
    expect(
      parseTuiArgs(["--onboarding", "--skip-llama-setup"]),
    ).toHaveProperty("error");
  });
});

describe("parseTuiArgs --session / --send", () => {
  it("stays off by default", () => {
    expect(parseTuiArgs([])).toMatchObject({ sessionId: null, send: null });
  });

  it("captures the chat to open and the message to send", () => {
    expect(
      parseTuiArgs(["--session", "s-abc", "--send", "- continue the task"]),
    ).toMatchObject({ sessionId: "s-abc", send: "- continue the task" });
  });

  it("refuses a missing value", () => {
    expect(parseTuiArgs(["--session"])).toHaveProperty("error");
    expect(parseTuiArgs(["--session", "--no-mouse"])).toHaveProperty("error");
    expect(parseTuiArgs(["--send"])).toHaveProperty("error");
    expect(parseTuiArgs(["--send", "  "])).toHaveProperty("error");
  });
});

describe("parseTuiArgs --models (ATO-2500)", () => {
  it("stays off by default", () => {
    expect(parseTuiArgs([])).toMatchObject({ models: null });
  });

  it("reads this session's favorites in order", () => {
    expect(parseTuiArgs(["--models", "openai/gpt-5,local-llama/qwen-3.5-4b"])).toMatchObject({
      models: [
        { provider: "openai", model: "gpt-5" },
        { provider: "local-llama", model: "qwen-3.5-4b" },
      ],
    });
  });

  it("refuses a missing value and an entry that is not provider/model", () => {
    expect(parseTuiArgs(["--models"])).toEqual({ error: expect.stringContaining("openai/gpt-6.2-sol") });
    expect(parseTuiArgs(["--models", "--no-mouse"])).toHaveProperty("error");
    expect(parseTuiArgs(["--models", "gpt-5"])).toEqual({ error: expect.stringContaining('"gpt-5"') });
  });

  it("may lead a bare launch; other flags may not", () => {
    expect(isBareTuiLaunchFlag("--models")).toBe(true);
    expect(isBareTuiLaunchFlag("--cwd")).toBe(false);
    expect(isBareTuiLaunchFlag(undefined)).toBe(false);
  });

  it("is in the help and survives a self-update relaunch", () => {
    expect(TUI_HELP).toContain("--models <list>");
    expect(selfUpdateRelaunchArgs(["/n", "/c.js"], ["--models", "openai/gpt-5"], false)).toEqual([
      "/c.js",
      "tui",
      "--models",
      "openai/gpt-5",
    ]);
  });
});

describe("selfUpdateRelaunchArgs", () => {
  // `atag handoff` opens the TUI in-process with these args (ATO-1413).
  const handoffArgv = ["/usr/bin/node", "/opt/atag/cli.js", "handoff", "--from", "claude"];
  const handoffTuiArgs = ["--cwd", "/work", "--session", "s-abc", "--send", "- continue the task"];

  it("relaunches into the saved chat instead of re-running the handoff", () => {
    expect(selfUpdateRelaunchArgs(handoffArgv, handoffTuiArgs, false)).toEqual([
      "/opt/atag/cli.js",
      "tui",
      "--cwd",
      "/work",
      "--session",
      "s-abc",
    ]);
  });

  it("drops the script slot under SEA", () => {
    const seaArgv = ["/usr/local/bin/atag", "/usr/local/bin/atag", "handoff", "--from", "claude"];
    expect(selfUpdateRelaunchArgs(seaArgv, handoffTuiArgs, true)).toEqual([
      "tui",
      "--cwd",
      "/work",
      "--session",
      "s-abc",
    ]);
  });

  it("keeps a plain tui launch as is, including a dash-led value", () => {
    expect(
      selfUpdateRelaunchArgs(
        ["/usr/bin/node", "/opt/atag/cli.js"],
        ["--cwd", "--send", "--fake-update", "9.9.9", "--no-mouse"],
        false,
      ),
    ).toEqual(["/opt/atag/cli.js", "tui", "--cwd", "--send", "--fake-update", "9.9.9", "--no-mouse"]);
  });
});
