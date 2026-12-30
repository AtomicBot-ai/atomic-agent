import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { checkAtomicDesktopSource } from "./atomic-desktop-importer.js";

const ids = vi.hoisted(() => new Map<string, bigint>());
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    existsSync: (path: string) => ids.has(path) || fs.existsSync(path),
    statSync: (path: string, options?: { bigint?: boolean }) => {
      const ino = ids.get(path);
      if (ino === undefined) return fs.statSync(path, options);
      return {
        isDirectory: () => true,
        dev: options?.bigint ? 1n : 1,
        ino: options?.bigint ? ino : Number(ino),
      };
    },
  };
});

describe("import directory identity", () => {
  it("distinguishes real NTFS IDs that round to the same Number", () => {
    const source = resolve("fixture-source");
    const target = resolve("fixture-target");
    ids.set(source, 14073748839151604n);
    ids.set(target, 14073748839151605n);
    expect(Number(ids.get(source))).toBe(Number(ids.get(target)));
    expect(checkAtomicDesktopSource(source, target)).toBeNull();
    ids.set(target, ids.get(source)!);
    expect(checkAtomicDesktopSource(source, target)).toMatch(/is the target/);
  });
});
