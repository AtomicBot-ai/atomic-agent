import { assertPrivatePath } from "../../test-support/private-path.js";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Database } from "../native/load-better-sqlite3.js";
import { dataCommand } from "./data-command.js";

let root: string;
let state: string;
let out: string;
const write = (t: string): void => { out += t; };
const run = (args: string[]) => dataCommand(args, { stateDir: state, write, now: () => new Date("2026-10-27T10:00:00Z") });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "data-cmd-"));
  state = join(root, ".atomic-agent");
  mkdirSync(join(state, "models"), { recursive: true });
  mkdirSync(join(state, "browser-profile"));
  mkdirSync(join(state, "skills", "a"), { recursive: true });
  writeFileSync(join(state, "config.json"), '{"version":1}\n', { mode: 0o600 });
  writeFileSync(join(state, "models", "big.gguf"), "weights");
  writeFileSync(join(state, "browser-profile", "Cookies"), "secret");
  writeFileSync(join(state, "skills", "a", "SKILL.md"), "# a");
  const db = new Database(join(state, "sessions.sqlite"));
  db.pragma("journal_mode = WAL");
  db.exec("create table t(x); insert into t values (42)");
  db.close();
  out = "";
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("atag data (ATO-579)", () => {
  it("backup leaves out models and the browser profile; restore brings the rest back and keeps the models here", async () => {
    const archive = join(root, "b.tar.gz");
    expect(await run(["backup", archive])).toBe(0);
    assertPrivatePath(archive, 0o600);
    writeFileSync(join(state, "config.json"), '{"version":2}\n');

    expect(await run(["restore", archive])).toBe(2);
    expect(await run(["restore", archive, "--yes"])).toBe(0);
    expect(readFileSync(join(state, "config.json"), "utf8")).toBe('{"version":1}\n');
    expect(readFileSync(join(state, "skills", "a", "SKILL.md"), "utf8")).toBe("# a");
    expect(readFileSync(join(state, "models", "big.gguf"), "utf8")).toBe("weights");
    expect(existsSync(join(state, "browser-profile"))).toBe(false);
    const db = new Database(join(state, "sessions.sqlite"), { readonly: true });
    expect(db.prepare("select x from t").get()).toEqual({ x: 42 });
    db.close();
    expect(readdirSync(root).some((n) => n.startsWith(".atomic-agent.before-restore-"))).toBe(true);
  });

  it("a file that is not a backup is refused and nothing changes", async () => {
    const bogus = join(root, "x.tar.gz");
    writeFileSync(bogus, "not gzip");
    expect(await run(["restore", bogus, "--yes"])).toBe(1);
    expect(readFileSync(join(state, "config.json"), "utf8")).toBe('{"version":1}\n');
    expect(readdirSync(root).filter((n) => n.includes(".restore-"))).toEqual([]);
  });

  it("move puts the folder elsewhere and leaves a link at the old path", async () => {
    const target = join(root, "disk2", "atomic");
    expect(await run(["move", target])).toBe(0);
    expect(lstatSync(state).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(state, "config.json"), "utf8")).toBe('{"version":1}\n');
    expect(readFileSync(join(target, "config.json"), "utf8")).toBe('{"version":1}\n');
  });

  it("move refuses a folder that is not empty", async () => {
    mkdirSync(join(root, "full"));
    writeFileSync(join(root, "full", "f"), "x");
    expect(await run(["move", join(root, "full")])).toBe(2);
  });

  it("reset keeps the models and moves everything else aside", async () => {
    expect(await run(["reset", "--yes"])).toBe(2);
    expect(await run(["reset", "--keep-models"])).toBe(2);
    expect(await run(["reset", "--keep-models", "--yes"])).toBe(0);
    expect(readdirSync(state)).toEqual(["models"]);
    const aside = readdirSync(root).find((n) => n.startsWith(".atomic-agent.reset-"))!;
    expect(existsSync(join(root, aside, "config.json"))).toBe(true);
  });
});

describe("atag data, files that change during a backup", () => {
  it("a file appended to while backing up does not abort the backup", async () => {
    const big = join(state, "traces", "t.jsonl");
    mkdirSync(join(state, "traces"));
    writeFileSync(big, "x".repeat(1 << 20));
    const growing = setInterval(() => { try { writeFileSync(big, "y", { flag: "a" }); } catch { /* gone */ } }, 1);
    try {
      expect(await run(["backup", join(root, "b.tar.gz")])).toBe(0);
    } finally {
      clearInterval(growing);
    }
  });
});

describe("atag data backup --with-models, models moved to another folder (ATO-2503)", () => {
  it("takes the moved folder too, and a restore points the config back at the default folder", async () => {
    const usb = join(root, "USB", "models");
    mkdirSync(join(usb, "qwen-a"), { recursive: true });
    writeFileSync(join(usb, "qwen-a", "q.gguf"), "moved weights");
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, localModels: { managed: { modelsDirOverride: usb } } }));
    const archive = join(root, "m.tar.gz");
    expect(await run(["backup", archive, "--with-models"])).toBe(0);

    expect(await run(["restore", archive, "--yes"])).toBe(0);
    expect(readFileSync(join(state, "models", "models", "qwen-a", "q.gguf"), "utf8")).toBe("moved weights");
    const config = JSON.parse(readFileSync(join(state, "config.json"), "utf8")) as { localModels?: { managed?: Record<string, unknown> } };
    expect(config.localModels?.managed?.modelsDirOverride).toBeUndefined();
    // The moved folder itself is left alone.
    expect(readFileSync(join(usb, "qwen-a", "q.gguf"), "utf8")).toBe("moved weights");
  });

  it("refuses --with-models while the moved folder's disk is not connected", async () => {
    const gone = join(root, "Volumes", "USB", "models");
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, localModels: { managed: { modelsDirOverride: gone } } }));
    expect(await run(["backup", join(root, "m.tar.gz"), "--with-models"])).toBe(1);
    expect(out).toContain("is its disk connected?");
    expect(existsSync(join(root, "m.tar.gz"))).toBe(false);
  });

  it("refuses --with-models when a data folder of its own is set too, and keeps the moved folder found without it", async () => {
    const usb = join(root, "USB", "models");
    mkdirSync(join(usb, "qwen-a"), { recursive: true });
    writeFileSync(join(usb, "qwen-a", "q.gguf"), "moved weights");
    const config = { version: 1, localModels: { managed: { dataDirOverride: join(root, "elsewhere"), modelsDirOverride: usb } } };
    writeFileSync(join(state, "config.json"), JSON.stringify(config));
    expect(await run(["backup", join(root, "m.tar.gz"), "--with-models"])).toBe(1);
    expect(out).toContain("dataDirOverride is set");
    expect(existsSync(join(root, "m.tar.gz"))).toBe(false);

    out = "";
    expect(await run(["backup", join(root, "m.tar.gz")])).toBe(0);
    expect(await run(["restore", join(root, "m.tar.gz"), "--yes"])).toBe(0);
    const restored = JSON.parse(readFileSync(join(state, "config.json"), "utf8")) as { localModels?: { managed?: Record<string, unknown> } };
    expect(restored.localModels?.managed?.modelsDirOverride).toBe(usb);
  });

  it("without --with-models leaves the moved folder out", async () => {
    const usb = join(root, "USB", "models");
    mkdirSync(join(usb, "qwen-a"), { recursive: true });
    writeFileSync(join(usb, "qwen-a", "q.gguf"), "moved weights");
    writeFileSync(join(state, "config.json"), JSON.stringify({ version: 1, localModels: { managed: { modelsDirOverride: usb } } }));
    expect(await run(["backup", join(root, "m.tar.gz")])).toBe(0);
    expect(await run(["restore", join(root, "m.tar.gz"), "--yes"])).toBe(0);
    expect(existsSync(join(state, "models", "models", "qwen-a"))).toBe(false);
    const config = JSON.parse(readFileSync(join(state, "config.json"), "utf8")) as { localModels?: { managed?: Record<string, unknown> } };
    expect(config.localModels?.managed?.modelsDirOverride).toBe(usb);
  });
});
