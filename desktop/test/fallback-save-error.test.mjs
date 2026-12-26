// ATO-2801: Settings › Models › Fallback chain. A failed write of
// llm.fallback said the raw error as the pane's headline ("! EACCES: ...").
// It now says the "Start on the local model" switch's sentence, with the raw
// words under Details (renderer/human-error.js herrDetailsHTML).
//
// renderer.js is read as text; llmFallbackPersist and llmMsgHTML run in a vm
// context with their neighbours stubbed. No deps, no build.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../renderer/renderer.js", import.meta.url), "utf8");
const herr = readFileSync(new URL("../renderer/human-error.js", import.meta.url), "utf8");

function fn(name) {
  const re = new RegExp("\\n(async )?function " + name + "\\(");
  const m = re.exec(source);
  assert.ok(m, name + " is a top-level function in renderer.js");
  const at = m.index + 1;
  return source.slice(at, source.indexOf("\n}\n", at) + 2);
}

const RAW = "EACCES: permission denied, open '/Users/x/.atomic-agent/config.json'";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function failedSave(res) {
  const c = vm.createContext({
    LLMP: { busy: false, msg: null },
    llmBlock: () => ({ fallback: { chain: ["openrouter"], appendLocal: false } }),
    llmRepaint: () => {},
    llmWrite: async () => res,
    llmReport: () => {},
    refreshLiveConfig: async () => { throw new Error("not reached on a failed write"); },
    esc,
    ic: () => "",
  });
  vm.runInContext(herr + fn("llmFail") + fn("llmFallbackPersist") + fn("llmMsgHTML"), c);
  return vm.runInContext("llmFallbackPersist(['openrouter'], true).then(() => LLMP.msg)", c).then((msg) => ({ msg, c }));
}

test("a failed save says a sentence, not the raw error", async () => {
  const { msg } = await failedSave({ ok: false, error: RAW });
  assert.equal(msg.text, "! Could not save this setting. Try again.");
  assert.ok(!msg.text.includes("EACCES"));
  assert.equal(msg.detail, RAW);
});

test("the raw error is only under Details in the notice", async () => {
  const { msg, c } = await failedSave({ ok: false, error: RAW });
  c.m = msg;
  const html = vm.runInContext("llmMsgHTML(m.text, m.detail)", c);
  const at = html.indexOf("<details");
  assert.ok(at > 0, "a Details disclosure is drawn");
  assert.ok(html.indexOf("Could not save this setting. Try again.") < at);
  assert.ok(!html.slice(0, at).includes("EACCES"), "the headline carries no raw error");
  assert.ok(html.slice(at).includes("EACCES: permission denied"));
});

test("no answer at all still gets the sentence", async () => {
  const { msg } = await failedSave(null);
  assert.equal(msg.text, "! Could not save this setting. Try again.");
  assert.equal(msg.detail, "unknown error");
});

test("a message with no detail draws no Details", () => {
  const c = vm.createContext({ esc, ic: () => "" });
  vm.runInContext(herr + fn("llmMsgHTML"), c);
  assert.ok(!vm.runInContext("llmMsgHTML('Selected chat model a/b.')", c).includes("<details"));
});
