// Unit tests for the screens added in ATO-3923 (test/visual/screens-*.mjs,
// fixtures.mjs, seed.mjs, second-window.mjs) and the settings-models camera
// fix. Pure parts only; the screens themselves run on the second Mac.
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compareFiles } from "./visual/compare.mjs";
import { BOARD_CARDS, LOGBOOK_DAY, MCP_AUTH_SERVER, MCP_FIXTURE_SERVER, PHONE_STATE, UI_RENDER_FRAME, USAGE_REPORT } from "./visual/fixtures.mjs";
import { globalsPresentExpr } from "./visual/screen-helpers.mjs";
import { globalsNeeded, hooksNeeded, partitionByHooks, SCREENS } from "./visual/screens.mjs";
import { MODELS_SETTLED, openModelsPane } from "./visual/screens-settings.mjs";
import { pickTarget } from "./visual/second-window.mjs";
import { meetingsFolder, seedFiles } from "./visual/seed.mjs";
import { PLACEHOLDER_STATE_DIR, scrubPaths } from "./visual/stabilize.mjs";

const NEW_SCREENS = [
  "settings-fusion-roles", "settings-usage-empty", "settings-usage", "settings-phone", "settings-logbook", "logbook-day",
  "settings-meetings", "settings-my-apps", "settings-privacy", "settings-privacy-hosts",
  "mcp-empty", "mcp-catalog", "mcp-catalog-no-match", "mcp-catalog-url", "mcp-custom", "mcp-custom-url",
  "mcp-needs-auth", "mcp-remove-confirm", "wizard-key-error",
  "preview-parquet", "preview-compare", "project-tree", "chat-ui-render", "chat-mcp-app", "task-board",
  "trash-chat", "danger-confirm", "chat-window",
];

test("every new screen is in the list, once, with a run and a known phase", () => {
  const ids = SCREENS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of NEW_SCREENS) assert.ok(ids.includes(id), id);
  for (const s of SCREENS) {
    assert.equal(typeof s.run, "function", s.id);
    assert.ok(s.phase === "app" || s.phase === "onboarding", s.id);
    for (const g of s.globals || []) assert.match(g, /^[A-Za-z_$][\w$]*$/, `${s.id}: ${g}`);
  }
});

test("the empty MCP list is shot before any screen adds a server", () => {
  const ids = SCREENS.map((s) => s.id);
  assert.ok(ids.indexOf("mcp-empty") < ids.indexOf("mcp-needs-auth"));
  assert.ok(ids.indexOf("mcp-empty") < ids.indexOf("mcp-remove-confirm"));
});

test("a screen whose renderer global is gone is left out, named", () => {
  const present = new Set([...hooksNeeded(SCREENS), ...globalsNeeded(SCREENS)].filter((n) => n !== "WB"));
  const { dropped } = partitionByHooks(SCREENS, present);
  assert.deepEqual(dropped.map((d) => d.id), ["task-board"]);
  assert.match(dropped[0].reason, /\bWB\b/);
  assert.doesNotMatch(dropped[0].reason, /window\.WB/);
});

test("the globals check never writes a name that is not an identifier", () => {
  const expr = globalsPresentExpr(["FZROLE", "x); alert(1", "US"]);
  assert.match(expr, /typeof FZROLE/);
  assert.match(expr, /typeof US/);
  assert.doesNotMatch(expr, /alert/);
});

test("settings-models waits for the sections that paint late (PR #2160 flake)", () => {
  const s = SCREENS.find((x) => x.id === "settings-models");
  assert.equal(s.run, openModelsPane);
  for (const part of ["FIT.probing", "MSH.askedAt", "LSV.phase", "LLMP.foundBusy"]) assert.ok(MODELS_SETTLED.includes(part), part);
});

test("the state dir path has its own placeholder", () => {
  const dir = "/var/folders/ab/T/atag-visual-state-x1y2";
  assert.equal(scrubPaths(`On: 2 lines of rules in ${dir}/guard.md`, [dir], PLACEHOLDER_STATE_DIR),
    "On: 2 lines of rules in /tmp/atag-visual-state/guard.md");
  assert.equal(scrubPaths("Working in /tmp/atag-visual-ws-abc", ["/tmp/atag-visual-ws-abc"]), "Working in /tmp/atag-visual-ws");
});

test("the second window is picked by url, page targets only", () => {
  const list = [
    { id: "1", type: "page", url: "file:///x/renderer/index.html" },
    { id: "2", type: "service_worker", url: "file:///x/renderer/mini-chat.html" },
    { id: "3", type: "page", url: "file:///x/renderer/mini-chat.html?window=chat" },
  ];
  assert.equal(pickTarget(list, /mini-chat\.html/).id, "3");
  assert.equal(pickTarget(list, /pet\.html/), null);
  assert.equal(pickTarget(null, /x/), null);
});

test("fixtures are well formed and fixed", () => {
  for (const c of BOARD_CARDS) assert.match(c.task.id, /^[\w.-]{1,64}$/);
  assert.deepEqual([...new Set(BOARD_CARDS.map((c) => c.lane))].sort(), ["blocked", "doing", "done", "review", "todo"]);
  const sum = (k) => USAGE_REPORT.days.reduce((n, d) => n + d[k], 0);
  assert.equal(USAGE_REPORT.total.localTokens, sum("localTokens"));
  assert.equal(USAGE_REPORT.total.cloudTokens, sum("cloudTokens"));
  assert.equal(PHONE_STATE.pairing.expiresAt, "2026-11-27T12:05:00.000Z");
  assert.ok(UI_RENDER_FRAME.ui.options.length >= 2);
  assert.ok(JSON.parse(MCP_AUTH_SERVER.json).mcpServers.monid);
  assert.ok(JSON.parse(MCP_FIXTURE_SERVER.json).mcpServers[MCP_FIXTURE_SERVER.name]);
});

test("seedFiles writes what the disk-backed screens read", () => {
  const root = mkdtempSync(join(tmpdir(), "atag-visual-seed-test-"));
  try {
    const stateDir = join(root, "state");
    const workspace = join(root, "ws");
    seedFiles({ stateDir, workspace });
    const day = readFileSync(join(stateDir, "logbook", `${LOGBOOK_DAY}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(day.length >= 3 && day.every((e) => typeof e.at === "string" && typeof e.text === "string"));
    // A past day is pruned by the agent's 14-day retention on its first tick, and the day feed comes up empty.
    assert.ok(LOGBOOK_DAY > new Date().toISOString().slice(0, 10), "the seeded logbook day lies ahead of the clock");
    assert.ok(existsSync(join(stateDir, "guard.md")));
    const app = JSON.parse(readFileSync(join(stateDir, "apps", "currency-converter", "app.json"), "utf8"));
    assert.equal(app.id, "currency-converter");
    const prefs = JSON.parse(readFileSync(join(stateDir, ".chromium-profile", "meetings.json"), "utf8"));
    assert.equal(prefs.folder, meetingsFolder(workspace));
    assert.ok(existsSync(join(meetingsFolder(workspace), "Meeting 2026-11-26 14-05 transcript.txt")));
    assert.ok(existsSync(join(workspace, "people.parquet")));
    assert.ok(existsSync(join(workspace, "src", "util", "format.ts")));
    assert.ok(!existsSync(join(stateDir, "config.json")), "no config.json: it would change every other screen");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a shot with no baseline is new, never a crash, even before anything is read", () => {
  const root = mkdtempSync(join(tmpdir(), "atag-visual-cmp-test-"));
  try {
    const r = compareFiles({ baseline: join(root, "none.png"), actual: join(root, "also-none.png"), diff: join(root, "d.png"),
      thresholds: { pixelThreshold: 0.1, maxDiffRatio: 0.001 } });
    assert.equal(r.status, "new");
    assert.equal(r.wroteDiff, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
