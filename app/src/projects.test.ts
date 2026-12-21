import { describe, expect, it } from "vitest";
import { chatCount, chatsFor, formatBytes, groupSources, nameInGroup, type Projects, type SourceRow } from "./projects";

const projects: Projects = {
  version: 1,
  projects: [{ id: "pfoi000001", name: "Orbital Industry", folder: "/w/FOI", instructions: "", createdAt: 0 }],
  chats: { a: "pfoi000001", b: "pfoi000001" },
};
const s = (id: string, title: string, updatedAt: number) => ({ id, title, updatedAt, turnCount: 1 });

describe("project chats", () => {
  const sessions = [s("a", "Cybersyn 2 transfer", 10), s("b", "**Elevator** fix", 30), s("c", "Loose chat", 20)];
  it("splits chats by project and sorts them", () => {
    expect(chatsFor(sessions, projects, "pfoi000001").map((r) => r.id)).toEqual(["b", "a"]);
    expect(chatsFor(sessions, projects, "pfoi000001", "", "oldest").map((r) => r.id)).toEqual(["a", "b"]);
    expect(chatsFor(sessions, projects, "pfoi000001", "", "name").map((r) => r.id)).toEqual(["a", "b"]);
    expect(chatsFor(sessions, projects, null).map((r) => r.id)).toEqual(["c"]);
    expect(chatCount(projects, "pfoi000001")).toBe(2);
  });
  it("searches titles without Markdown", () => {
    expect(chatsFor(sessions, projects, "pfoi000001", "elevator").map((r) => r.id)).toEqual(["b"]);
  });
});

describe("source groups", () => {
  const row = (name: string, bytes = 10, linked = false): SourceRow => ({ name, bytes, linked, pinned: false, unavailable: false });
  const files = [
    ...Array.from({ length: 300 }, (_, i) => row(`Imported-AB12CD/forgeworks-orbital-industry_0.15.0/scripts/f${i}.lua`)),
    row("Imported-ZZ99YY/core/info.json"),
    row("scripts/elevator.lua", 100, true),
    row("README.md", 5, true),
  ];
  it("folds each imported ZIP into one group", () => {
    const groups = groupSources(files);
    expect(groups.map((g) => [g.kind, g.label, g.files.length])).toEqual([
      ["zip", "core · import ZZ99YY", 1],
      ["zip", "forgeworks-orbital-industry_0.15.0 · import AB12CD", 300],
      ["folder", "scripts", 1],
      ["root", "Project folder", 1],
    ]);
    expect(groups[1].bytes).toBe(3000);
    expect(nameInGroup(groups[1].files[0], groups[1])).toBe("scripts/f0.lua");
    expect(nameInGroup(groups[2].files[0], groups[2])).toBe("elevator.lua");
  });
  it("formats sizes", () => {
    expect([formatBytes(10), formatBytes(2048), formatBytes(3 * 1024 * 1024)]).toEqual(["10 B", "2.0 KB", "3.0 MB"]);
  });
});
