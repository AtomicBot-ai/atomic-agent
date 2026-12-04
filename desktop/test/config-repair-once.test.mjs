// ATO-2769 review round 1: main/config-repair.ts, config-refusal.ts and
// config-repair-handler.ts, against the built output (npm run build first).
// Repair runs once per refusal, only while the file still holds the refused
// value, and never overwrites an earlier backup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const C = require("../out/main/config-repair.js");
const { ConfigRefusalTracker } = require("../out/main/config-refusal.js");
const { createRepairConfigHandler } = require("../out/main/config-repair-handler.js");

const FIELD = "llm.fallback.chain[1]";
const LINE = `!serve failed: ConfigValidationError: invalid config: ${FIELD}: expected string`;
const AT = new Date(2026, 11, 3, 14, 15, 2);

function chainFile(chain) {
  const dir = mkdtempSync(join(tmpdir(), "cfgonce-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ llm: { fallback: { chain } } }));
  return path;
}
const chainOf = (path) => JSON.parse(readFileSync(path, "utf8")).llm.fallback.chain;

test("a second repair of the same refused value is a no-op and keeps the next entry", () => {
  const path = chainFile(["a", 5, "b"]);
  const expected = C.configValueSnapshot(JSON.parse(readFileSync(path, "utf8")), FIELD);
  assert.equal(expected, "5");
  const first = C.repairConfigFile(path, FIELD, AT, expected);
  assert.equal(first.ok, true);
  assert.deepEqual(chainOf(path), ["a", "b"]);
  assert.deepEqual(C.repairConfigFile(path, FIELD, AT, expected), { ok: false, reason: "changed" });
  assert.deepEqual(chainOf(path), ["a", "b"]);
  assert.deepEqual(JSON.parse(readFileSync(first.backup, "utf8")).llm.fallback.chain, ["a", 5, "b"]);
});

test("a file fixed by hand since the refusal is left alone", () => {
  const path = chainFile(["a", "b"]);
  const before = readFileSync(path, "utf8");
  assert.deepEqual(C.repairConfigFile(path, FIELD, AT, "5"), { ok: false, reason: "changed" });
  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(existsSync(C.brokenCopyPath(path, AT)), false);
});

test("two repairs in the same second keep two copies, the first one intact", () => {
  const dir = mkdtempSync(join(tmpdir(), "cfgonce-"));
  const path = join(dir, "config.json");
  const original = JSON.stringify({ tui: { mouse: "yes", theme: 7 } });
  writeFileSync(path, original);
  const one = C.repairConfigFile(path, "tui.mouse", AT);
  const two = C.repairConfigFile(path, "tui.theme", AT);
  assert.equal(one.ok && two.ok, true);
  assert.equal(one.backup, `${path}.broken-20261203-141502`);
  assert.equal(two.backup, `${path}.broken-20261203-141502-2`);
  assert.equal(readFileSync(one.backup, "utf8"), original);
  assert.deepEqual(JSON.parse(readFileSync(two.backup, "utf8")), { tui: { theme: 7 } });
});

function harness(path) {
  const refusals = new ConfigRefusalTracker(() => path);
  const lines = [];
  let release;
  let restarts = 0;
  const handler = createRepairConfigHandler({
    configPath: () => path,
    lastInvalidField: () => C.invalidConfigFieldOf(lines),
    refusals,
    restart: () => { restarts += 1; return new Promise((r) => { release = r; }); },
    say: () => {},
    now: () => AT,
  });
  const refuse = () => { lines.push(LINE); refusals.observe(LINE); };
  return { handler, refuse, release: (v) => release(v), restarts: () => restarts };
}

test("a double click repairs once: busy while the restart runs, then the refusal is spent", async () => {
  const path = chainFile(["a", 5, "b"]);
  const h = harness(path);
  h.refuse();
  const first = h.handler(FIELD);
  assert.deepEqual(await h.handler(FIELD), { ok: false, reason: "busy" });
  h.release({ state: "starting" });
  assert.equal((await first).ok, true);
  assert.deepEqual(await h.handler(FIELD), { ok: false, reason: "not_named" });
  assert.deepEqual(chainOf(path), ["a", "b"]);
  assert.equal(h.restarts(), 1);
});

test("the value is captured at the refusal: a hand fix before Repair removes nothing", async () => {
  const path = chainFile(["a", 5, "b"]);
  const h = harness(path);
  h.refuse();
  writeFileSync(path, JSON.stringify({ llm: { fallback: { chain: ["a", "b"] } } }));
  assert.deepEqual(await h.handler(FIELD), { ok: false, reason: "changed" });
  assert.deepEqual(chainOf(path), ["a", "b"]);
  assert.equal(h.restarts(), 0);
});

test("only the field the agent named can be repaired, and a new refusal can be repaired again", async () => {
  const path = chainFile(["a", 5, 6]);
  const h = harness(path);
  assert.deepEqual(await h.handler(FIELD), { ok: false, reason: "not_named" });
  h.refuse();
  assert.deepEqual(await h.handler("llm.fallback"), { ok: false, reason: "not_named" });
  const p = h.handler(FIELD);
  h.release({});
  assert.equal((await p).ok, true);
  h.refuse();
  const q = h.handler(FIELD);
  h.release({});
  assert.equal((await q).ok, true);
  assert.deepEqual(chainOf(path), ["a"]);
});
