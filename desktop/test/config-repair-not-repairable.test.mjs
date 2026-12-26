// ATO-3959: main/config-repair.ts, config-refusal.ts, config-repair-handler.ts
// against the built output (npm run build first).
// Repair settings is not offered, and does not touch the file, when removing
// the named value cannot fix it: a clash between entries ("duplicate provider
// id") or a value the file does not hold at that path.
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

const AT = new Date(2026, 11, 4, 10, 0, 0);
const DUP_FIELD = "llm.providers[1].id";
const DUP_LINE = `!serve failed: ConfigValidationError: invalid config: ${DUP_FIELD}: duplicate provider id "openrouter"`;

function fileWith(tree) {
  const dir = mkdtempSync(join(tmpdir(), "cfgnorepair-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(tree));
  return path;
}

const twoProviders = () => ({
  llm: { providers: [{ id: "openrouter", kind: "openrouter" }, { id: "openrouter", kind: "openrouter" }] },
});

test("a duplicate id or a value the file does not hold is not repairable", () => {
  assert.equal(C.isRepairableRefusal({ field: DUP_FIELD, reason: 'duplicate provider id "openrouter"' }, '"openrouter"'), false);
  assert.equal(C.isRepairableRefusal({ field: "tui.mouse", reason: "expected boolean" }, null), false);
  assert.equal(C.isRepairableRefusal({ field: "tui.mouse", reason: "expected boolean" }, '"yes"'), true);
});

test("the tracker says the newest refusal is not repairable", () => {
  const path = fileWith(twoProviders());
  const refusals = new ConfigRefusalTracker(() => path);
  refusals.observe(DUP_LINE);
  assert.equal(refusals.repairable(), false);
  const ok = fileWith({ tui: { mouse: "yes" } });
  const other = new ConfigRefusalTracker(() => ok);
  other.observe("invalid config: tui.mouse: expected boolean");
  assert.equal(other.repairable(), true);
});

test("Repair on a duplicate id leaves the file and makes no copy", async () => {
  const path = fileWith(twoProviders());
  const before = readFileSync(path, "utf8");
  const refusals = new ConfigRefusalTracker(() => path);
  const lines = [DUP_LINE];
  refusals.observe(DUP_LINE);
  let restarts = 0;
  const handler = createRepairConfigHandler({
    configPath: () => path,
    lastInvalidField: () => C.invalidConfigFieldOf(lines),
    refusals,
    restart: async () => { restarts += 1; },
    say: () => {},
    now: () => AT,
  });
  assert.deepEqual(await handler(DUP_FIELD), { ok: false, reason: "not_repairable" });
  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(existsSync(C.brokenCopyPath(path, AT)), false);
  assert.equal(restarts, 0);
});
