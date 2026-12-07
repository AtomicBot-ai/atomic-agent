import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listFolderNames } from "./list-folder-names.js";
import { isBroadFolder, suggestStartersForFolder } from "./suggest-starters-for-folder.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "starter-suggestions-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("isBroadFolder", () => {
  it("is true for home, a folder above home and a root; false inside home", () => {
    expect(isBroadFolder("/Users/ann", "/Users/ann")).toBe(true);
    expect(isBroadFolder("/Users/ann/", "/Users/ann")).toBe(true);
    expect(isBroadFolder("/Users", "/Users/ann")).toBe(true);
    expect(isBroadFolder("/", "/Users/ann")).toBe(true);
    expect(isBroadFolder("/Users/ann/Downloads", "/Users/ann")).toBe(false);
    // A sibling that shares a prefix is not above home.
    expect(isBroadFolder("/Users/an", "/Users/ann")).toBe(false);
  });

  it("treats a symlink to the home folder, or to a folder above it, as the home folder", () => {
    const root = tempDir();
    const home = join(root, "home", "ann");
    mkdirSync(home, { recursive: true });
    const toHome = join(root, "link-to-home");
    const toAbove = join(root, "link-to-above");
    symlinkSync(home, toHome);
    symlinkSync(join(root, "home"), toAbove);
    expect(isBroadFolder(toHome, home)).toBe(true);
    expect(isBroadFolder(toAbove, home)).toBe(true);
    // And the other way round: home reached through a link.
    expect(isBroadFolder(home, toHome)).toBe(true);
  });

  it("on Windows ignores case and separator style", () => {
    expect(isBroadFolder("c:/users/bob", "C:\\Users\\Bob", "win32")).toBe(true);
    expect(isBroadFolder("C:\\USERS", "c:\\users\\bob", "win32")).toBe(true);
    expect(isBroadFolder("c:\\users\\bob\\Downloads", "C:\\Users\\Bob", "win32")).toBe(false);
    expect(isBroadFolder("D:\\", "C:\\Users\\Bob", "win32")).toBe(true);
  });
});

describe("suggestStartersForFolder", () => {
  it("never lists the home folder", async () => {
    const list = vi.fn();
    const out = await suggestStartersForFolder({ dir: "/Users/ann", homeDir: "/Users/ann", list });
    expect(list).not.toHaveBeenCalled();
    expect(out.specific).toBe(false);
    expect(out.suggestions).toHaveLength(3);
  });

  it("builds folder-specific suggestions from a real folder's names", async () => {
    const dir = tempDir();
    for (let i = 0; i < 3; i += 1) writeFileSync(join(dir, `paper${i}.pdf`), "x");
    const out = await suggestStartersForFolder({ dir, homeDir: "/nowhere-home" });
    expect(out.specific).toBe(true);
    expect(out.suggestions[0]?.title).toBe("Summarise the 3 PDFs here");
  });

  it("never lists a folder that is a symlink to home", async () => {
    const root = tempDir();
    const home = join(root, "ann");
    mkdirSync(home);
    const link = join(root, "h");
    symlinkSync(home, link);
    const list = vi.fn();
    const out = await suggestStartersForFolder({ dir: link, homeDir: home, list });
    expect(list).not.toHaveBeenCalled();
    expect(out.specific).toBe(false);
  });

  it("sanitises the folder name it returns, so no escape or bidi mark reaches \"Try in\"", async () => {
    const out = await suggestStartersForFolder({
      dir: "/tmp/a\u001b]0;pwned\u0007b\u202ec",
      homeDir: "/nowhere-home",
      list: async () => ({ entries: [{ name: "package.json", kind: "file" }], truncated: false }),
    });
    expect(out.folderName).toBe("a]0;pwnedbc");
    expect(out.folderName).not.toMatch(/[\u0000-\u001f\u202a-\u202e]/u);
  });

  it("answers generic suggestions for a folder that cannot be read", async () => {
    const out = await suggestStartersForFolder({
      dir: "/does/not/exist/anywhere",
      homeDir: "/nowhere-home",
    });
    expect(out.specific).toBe(false);
  });
});

describe("listFolderNames", () => {
  it("reads names only, one level deep, and stops at the cap", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "deep.pdf"), "x");
    for (let i = 0; i < 5; i += 1) writeFileSync(join(dir, `f${i}.txt`), "x");
    const all = await listFolderNames(dir);
    expect(all.entries.map((e) => e.name)).not.toContain("deep.pdf");
    expect(all.entries.find((e) => e.name === "sub")?.kind).toBe("dir");
    expect(all.truncated).toBe(false);
    const capped = await listFolderNames(dir, 3);
    expect(capped.entries).toHaveLength(3);
    expect(capped.truncated).toBe(true);
  });
});
