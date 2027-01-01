import { assertPrivatePath } from "../../test-support/private-path.js";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { USER_CONFIG_DEFAULTS, type AtomicAgentConfig } from "../config/index.js";
import { doctorCommand } from "./doctor-command.js";
import type { EngineProbes } from "./doctor-engine-checks.js";
import type { OcrProbes } from "./doctor-ocr-check.js";

let dir: string;
let out: string;
const write = (t: string): void => { out += t; };
const cfgPath = (): string => join(dir, "config.json");
const save = (tree: unknown): void => { writeFileSync(cfgPath(), JSON.stringify(tree, null, 2)); chmodSync(cfgPath(), 0o600); };
const read = (): Record<string, any> => JSON.parse(readFileSync(cfgPath(), "utf8"));
const run = (args: string[], findOnPath = (_: string) => true) =>
  doctorCommand(args, { stateDir: dir, write, engine: null, context: { findOnPath } });

function withBrokenActiveProvider(): Record<string, any> {
  const tree = structuredClone(USER_CONFIG_DEFAULTS) as Record<string, any>;
  tree.llm = {
    ...tree.llm,
    activeTextProvider: "gone",
    providers: [{ id: "local-llama", kind: "llama-server", url: "http://127.0.0.1:19091" }],
  };
  return tree;
}

function withMcp(command: string): Record<string, any> {
  const tree = structuredClone(USER_CONFIG_DEFAULTS) as Record<string, any>;
  tree.mcp = { servers: [{ name: "files", enabled: true, transport: { kind: "stdio", command } }] };
  return tree;
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "doctor-")); out = ""; });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("atag doctor (ATO-577)", () => {
  it("a valid config is ok and exits 0", async () => {
    save(USER_CONFIG_DEFAULTS);
    expect(await run([])).toBe(0);
    expect(out).toMatch(/ok +config: .* is valid/);
  });

  it("broken JSON fails with no fix and is left alone", async () => {
    writeFileSync(cfgPath(), "{ not json");
    expect(await run(["--fix"])).toBe(1);
    expect(out).toMatch(/FAIL {2}config: .*not valid JSON/);
    expect(readFileSync(cfgPath(), "utf8")).toBe("{ not json");
  });

  it("an unknown active provider is offered a fix, which --fix applies with a backup that --undo restores", async () => {
    save(withBrokenActiveProvider());
    expect(await run([])).toBe(1);
    expect(out).toContain('set llm.activeTextProvider to "local-llama"');
    expect(read().llm.activeTextProvider).toBe("gone");

    out = "";
    expect(await run(["--fix"])).toBe(0);
    expect(read().llm.activeTextProvider).toBe("local-llama");
    expect(out).toMatch(/backed up config.json to .*doctor-backups/);
    assertPrivatePath(cfgPath(), 0o600);

    out = "";
    expect(await run(["--undo"])).toBe(0);
    expect(read().llm.activeTextProvider).toBe("gone");
    expect(await run(["--undo"])).toBe(1);
  });

  it("an enabled MCP server whose command is missing is turned off by --fix", async () => {
    save(withMcp("definitely-not-installed-cmd"));
    expect(await run([], () => false)).toBe(0);
    expect(out).toMatch(/warn {2}mcp: files: command "definitely-not-installed-cmd" is not installed/);
    await run(["--fix"], () => false);
    expect(read().mcp.servers[0].enabled).toBe(false);
  });

  it("an installed MCP command is ok and nothing is written", async () => {
    save(withMcp("npx"));
    const before = readFileSync(cfgPath(), "utf8");
    await run(["--fix"], (c) => c === "npx");
    expect(readFileSync(cfgPath(), "utf8")).toBe(before);
    expect(out).toContain("mcp: files: npx found");
  });

  it.skipIf(process.platform === "win32")("a config readable by others is chmod 600 by --fix", async () => {
    save(USER_CONFIG_DEFAULTS);
    chmodSync(cfgPath(), 0o644);
    await run([]);
    expect(out).toMatch(/warn {2}config-mode: config.json is mode 644/);
    await run(["--fix"]);
    assertPrivatePath(cfgPath(), 0o600);
  });

  it("an unknown option is a usage error", async () => {
    expect(await run(["--fxi"])).toBe(2);
  });
});

describe("atag doctor --json", () => {
  it("--fix --json prints only the findings on stdout", async () => {
    save(withBrokenActiveProvider());
    let err = "";
    await doctorCommand(["--fix", "--json"], { stateDir: dir, write, engine: null, writeErr: (t) => { err += t; }, context: { findOnPath: () => true } });
    expect(Array.isArray(JSON.parse(out))).toBe(true);
    expect(err).toMatch(/backed up config.json/);
  });

  it("a server already off as \"false\" is not reported", async () => {
    const tree = withMcp("definitely-not-installed-cmd");
    tree.mcp.servers[0].enabled = "false";
    save(tree);
    await run([], () => false);
    expect(out).not.toContain("not installed");
  });
});

describe("atag doctor support id (ATO-1466)", () => {
  const ID = "11111111-2222-4333-8444-555555555555";

  it("ends the text output with the support id", async () => {
    save(USER_CONFIG_DEFAULTS);
    await doctorCommand([], { stateDir: dir, write, engine: null, context: { findOnPath: () => true }, supportId: () => ID });
    expect(out).toContain(`support id: ${ID}`);
  });

  it("says none yet without an id, and keeps --json to the findings alone", async () => {
    save(USER_CONFIG_DEFAULTS);
    await doctorCommand([], { stateDir: dir, write, engine: null, context: { findOnPath: () => true }, supportId: () => null });
    expect(out).toContain("support id: none yet");
    out = "";
    await doctorCommand(["--json"], { stateDir: dir, write, engine: null, context: { findOnPath: () => true }, supportId: () => ID });
    expect(out).not.toContain(ID);
    expect(Array.isArray(JSON.parse(out))).toBe(true);
  });
});

describe("atag doctor ocr line (ATO-2502 review round 1)", () => {
  const cfg = {
    paths: { localModelsDataDir: "/models" },
    vision: { enabled: true, autoDetect: true, maxImageBytes: 1024, maxImagesPerCall: 4, indexFiles: true },
  } as unknown as AtomicAgentConfig;
  const fail = async (): Promise<never> => { throw new Error("probe broke"); };
  const brokenEngine: EngineProbes = {
    daemonStatus: fail,
    backendInstalled: () => { throw new Error("probe broke"); },
    modelDownloaded: () => { throw new Error("probe broke"); },
    minRamGb: () => { throw new Error("probe broke"); },
    totalRamGb: () => { throw new Error("probe broke"); },
    portFree: fail,
    reachable: fail,
    verifyKey: fail,
  };
  const ocr: OcrProbes = {
    location: () => ({ root: "/opt/atomic-agent", sea: true }),
    installed: () => false,
    data: (dir) => ({ dir, missing: [], unknown: [], missingBytes: 0 }),
  };

  it("keeps the ocr finding when the engine checks throw", async () => {
    save(USER_CONFIG_DEFAULTS);
    await doctorCommand(["--json"], {
      stateDir: dir,
      write,
      engine: brokenEngine,
      loadConfig: () => cfg,
      ocr,
      context: { findOnPath: () => true },
    });
    const findings = JSON.parse(out) as Array<{ check: string; status: string; message: string }>;
    expect(findings).toContainEqual(expect.objectContaining({ check: "engine", status: "warn" }));
    expect(findings).toContainEqual(
      expect.objectContaining({ check: "ocr", status: "warn", message: expect.stringContaining("npm install --no-save --prefix") }),
    );
  });
});
