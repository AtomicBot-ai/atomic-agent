// ATO-2769: main/config-repair.ts, against the built output (npm run build first).
// A settings file the agent refuses: the field it named is read from its lines,
// and Repair keeps a dated copy, then removes only that value.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const C = require("../out/main/config-repair.js");

test("the newest 'invalid config' line names the field and the reason", () => {
  const lines = [
    "!invalid config: tui.mouse: expected boolean",
    "!serve failed: ConfigValidationError: invalid config: llm.providers[1].baseUrl: expected non-empty string",
  ];
  assert.deepEqual(C.invalidConfigFieldOf(lines), { field: "llm.providers[1].baseUrl", reason: "expected non-empty string" });
  assert.equal(C.invalidConfigFieldOf(["!EADDRINUSE"]), null);
});

test("the card names the field", () => {
  assert.match(C.invalidConfigSentence({ field: "tui.mouse", reason: "expected boolean" }), /invalid value at tui\.mouse \(expected boolean\)/);
});

test("paths with array indexes split into keys and numbers; odd ones are refused", () => {
  assert.deepEqual(C.configPathSegments("llm.providers[2].baseUrl"), ["llm", "providers", 2, "baseUrl"]);
  assert.deepEqual(C.configPathSegments("mcp.servers[0]"), ["mcp", "servers", 0]);
  assert.equal(C.configPathSegments("a..b"), null);
  assert.equal(C.configPathSegments("a[x]"), null);
});

test("only the named value is removed", () => {
  const tree = { tui: { mouse: "yes", theme: "dark" }, llm: { providers: [{ id: "a" }, { id: "b", baseUrl: "" }] } };
  assert.equal(C.removeConfigPath(tree, "tui.mouse"), true);
  assert.deepEqual(tree.tui, { theme: "dark" });
  assert.equal(C.removeConfigPath(tree, "llm.providers[1].baseUrl"), true);
  assert.deepEqual(tree.llm.providers[1], { id: "b" });
  assert.equal(C.removeConfigPath(tree, "llm.providers[5]"), false);
  assert.equal(C.removeConfigPath(tree, "nope.deeper"), false);
});

test("repair keeps a dated copy of the file, then writes it without the value", () => {
  const dir = mkdtempSync(join(tmpdir(), "cfgfix-"));
  const path = join(dir, "config.json");
  const before = JSON.stringify({ version: 70, tui: { mouse: "yes", theme: "dark" } });
  writeFileSync(path, before);
  const at = new Date(2026, 11, 3, 14, 15, 2);
  const res = C.repairConfigFile(path, "tui.mouse", at);
  assert.equal(res.ok, true);
  assert.equal(res.backup, `${path}.broken-20261203-141502`);
  assert.equal(readFileSync(res.backup, "utf8"), before);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 70, tui: { theme: "dark" } });
});

test("a file that is not JSON, or has no such value, is left untouched", () => {
  const dir = mkdtempSync(join(tmpdir(), "cfgfix-"));
  const path = join(dir, "config.json");
  writeFileSync(path, "{ not json");
  assert.deepEqual(C.repairConfigFile(path, "tui.mouse"), { ok: false, reason: "not_json" });
  assert.equal(readFileSync(path, "utf8"), "{ not json");
  writeFileSync(path, "{}");
  assert.deepEqual(C.repairConfigFile(path, "tui.mouse"), { ok: false, reason: "no_such_value" });
  assert.equal(C.repairConfigFile(join(dir, "missing.json"), "a").ok, false);
  assert.equal(existsSync(join(dir, "missing.json")), false);
});
