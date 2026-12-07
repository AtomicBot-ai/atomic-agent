import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LAST_WORKSPACE_FILE,
  workspaceChosenToReport,
  workspaceChosenVia,
} from "./report-workspace-chosen.js";

describe("workspaceChosenVia (ATO-4571)", () => {
  const home = "/home/me";

  it("names the flag, the restored folder and the shell's folder", () => {
    expect(workspaceChosenVia(["--cwd", "/p"], { workingDir: "/p", restored: false }, home)).toBe("flag");
    expect(workspaceChosenVia(["--working-dir", "/p"], { workingDir: "/p", restored: false }, home)).toBe("flag");
    expect(workspaceChosenVia([], { workingDir: "/home/me/proj", restored: true }, home)).toBe("restored");
    expect(workspaceChosenVia([], { workingDir: "/home/me/proj", restored: false }, home)).toBe("shell");
  });

  it("sends nothing for a launch that stays in the home folder", () => {
    expect(workspaceChosenVia([], { workingDir: "/home/me", restored: false }, home)).toBeNull();
  });
});

describe("workspace_chosen only when the folder changed (ATO-4571)", () => {
  let stateDir: string;
  beforeEach(() => { stateDir = mkdtempSync(join(tmpdir(), "last-workspace-")); });
  afterEach(() => { rmSync(stateDir, { recursive: true, force: true }); });

  const launch = (dir: string) =>
    workspaceChosenToReport([], { workingDir: dir, restored: false }, "/home/me", stateDir);

  it("the same folder twice sends one event", () => {
    expect(launch("/home/me/proj")).toBe("shell");
    expect(launch("/home/me/proj")).toBeNull();
  });

  it("a different folder sends a second event", () => {
    expect(launch("/home/me/proj")).toBe("shell");
    expect(launch("/home/me/other")).toBe("shell");
    expect(launch("/home/me/proj")).toBe("shell");
  });

  it("remembers a hash, never the path", () => {
    launch("/home/me/secret-project");
    const stored = readFileSync(join(stateDir, LAST_WORKSPACE_FILE), "utf8");
    expect(stored).not.toContain("secret");
    expect(stored.trim()).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a home launch sends nothing but still counts as the last folder", () => {
    expect(launch("/home/me/proj")).toBe("shell");
    expect(launch("/home/me")).toBeNull();
    expect(launch("/home/me/proj")).toBe("shell");
  });
});
