// ATO-3938: Back from the provider wizard's model step keeps the entry it is editing,
// so the next Next does not save the provider a second time under the preset's id.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { wizBack } = createRequire(import.meta.url)("../renderer/wiz-back.js");
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("Back from the model step keeps the edited entry and returns to its key screen", () => {
  const w = wizBack({ phase: "pick_model", forId: "openai-work", error: "x", uncheckedFor: {}, acceptUnchecked: true });
  assert.equal(w.phase, "configure");
  assert.equal(w.forId, "openai-work");
  assert.equal(w.error, null);
  assert.equal(w.acceptUnchecked, false);
});

test("Back off the row lets go of it", () => {
  assert.equal(wizBack({ phase: "configure", forId: "openai-work" }).forId, null);
  assert.equal(wizBack({ phase: "configure", forId: "openai-work" }).phase, "pick_kind");
  assert.equal(wizBack({ phase: "pick_kind", forId: "x" }).phase, null);
});

test("the Settings wizard's Back goes through wizBack, loaded before renderer.js", () => {
  assert.match(read("../renderer/renderer.js"), /if \(a === 'wiz:back'\) \{ wizBack\(WIZ\); render\(\); return; \}/);
  const html = read("../renderer/index.html");
  const at = html.indexOf('<script src="wiz-back.js"></script>');
  assert.ok(at > 0 && at < html.indexOf('<script src="renderer.js"></script>'));
});
