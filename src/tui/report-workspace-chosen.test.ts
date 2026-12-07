import { describe, expect, it } from "vitest";

import { workspaceChosenVia } from "./report-workspace-chosen.js";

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
