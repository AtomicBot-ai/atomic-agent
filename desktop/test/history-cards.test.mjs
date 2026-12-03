// ATO-3037 / ATO-3038: a reopened chat draws its canvas.render pages and ui.render
// cards again, from the fields the agent keeps on the stored tool_result row (ATO-3036).
// Runs the real sessionTurnsToLog from renderer.js with the real ui-render.js,
// chat-artifact.js check and history-cards.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const H = require("../renderer/history-cards.js");

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

function load() {
  const src = read("../renderer/renderer.js");
  const ast = ts.createSourceFile("renderer.js", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const fn = ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name.text === "sessionTurnsToLog");
  const canvases = [];
  const c = vm.createContext({
    S: { sessionId: "s1" },
    nid: (() => { let i = 0; return () => "n" + (++i); })(), summariseArgs: () => "", reasonStepAt: () => 0,
    replyFilesOf: () => [], apprIsPersonAnswer: () => true, CATEGORY_LABEL: {}, autoApprovedOf: () => [],
    securityRecordsOf: () => [], revalidateChatImages() {},
    // The live frame's canvas entry point, recorded: its file read is main's.
    chatArtifactCanvas: (item, p, scope) => { canvases.push({ item, p, scope }); (item.artifacts ||= []).push({ key: p.canvas.title }); return true; },
  });
  vm.runInContext(read("../renderer/ui-render.js"), c);
  vm.runInContext(read("../renderer/history-cards.js"), c);
  vm.runInContext(fn.getText(ast), c);
  return { c, canvases };
}

const call = (tool, row) => [{ kind: "assistant_tool_call", tool, args: {}, at: 1 }, { kind: "tool_result", tool, status: "ok", summary: "done", ...row }];
const DECISION = { kind: "decision", title: "Which plan?", options: [{ label: "Fast" }, { label: "Safe" }] };
const PAGE = { path: "/tmp/sales.html", title: "Sales", kind: "chart", bytes: 900 };

test("a stored ui.render row draws its card under the next reply", () => {
  const { c } = load();
  const log = c.sessionTurnsToLog([{ kind: "user", text: "pick" }, ...call("ui.render", { ui: DECISION }), { kind: "assistant_reply", text: "Here." }]);
  const reply = log.find((m) => m.k === "assistant");
  assert.equal(reply.uiCards.length, 1);
});

test("a stored canvas.render row hands its page to the reply, scoped to the chat", () => {
  const { c, canvases } = load();
  const log = c.sessionTurnsToLog([{ kind: "user", text: "chart" }, ...call("canvas.render", { canvas: PAGE }), { kind: "assistant_reply", text: "Done." }]);
  const reply = log.find((m) => m.k === "assistant");
  assert.equal(canvases.length, 1);
  assert.equal(canvases[0].item, reply);
  assert.equal(canvases[0].scope, "s1");
});

test("an older chat without the fields, or a failed call, opens as before", () => {
  const { c, canvases } = load();
  const log = c.sessionTurnsToLog([{ kind: "user", text: "x" }, ...call("ui.render", {}), { kind: "assistant_reply", text: "ok" }]);
  assert.equal(log.find((m) => m.k === "assistant").uiCards, undefined);
  const failed = [{ kind: "assistant_tool_call", tool: "ui.render", args: {}, at: 1 }, { kind: "tool_result", tool: "ui.render", status: "error", summary: "bad", ui: DECISION }];
  const log2 = c.sessionTurnsToLog([...failed, { kind: "assistant_reply", text: "ok" }]);
  assert.equal(log2.find((m) => m.k === "assistant").uiCards, undefined);
  assert.equal(canvases.length, 0);
});

test("a card whose turn ended with no reply does not land on the next turn's reply", () => {
  const { c } = load();
  const log = c.sessionTurnsToLog([
    { kind: "user", text: "a" }, ...call("ui.render", { ui: DECISION }),
    { kind: "user", text: "b" }, { kind: "assistant_reply", text: "second" },
  ]);
  assert.equal(log.find((m) => m.k === "assistant").uiCards, undefined);
});

test("a steer typed into the running turn keeps the card drawn before it", () => {
  const { c } = load();
  const log = c.sessionTurnsToLog([
    { kind: "user", text: "pick" }, ...call("ui.render", { ui: DECISION }),
    { kind: "user", text: "also this", steered: true }, { kind: "assistant_reply", text: "Here." },
  ]);
  assert.equal(log.find((m) => m.k === "assistant").uiCards.length, 1);
});

test("historyCardOf keeps only ok rows that carry a field", () => {
  assert.equal(H.historyCardOf({ kind: "tool_result", tool: "x", status: "ok" }), null);
  assert.deepEqual(H.historyCardOf({ kind: "tool_result", tool: "ui.render", status: "ok", ui: DECISION }), { tool: "ui.render", status: "ok", ui: DECISION });
});

test("index.html loads history-cards.js before renderer.js", () => {
  const html = read("../renderer/index.html");
  const at = html.indexOf('<script src="history-cards.js"></script>');
  assert.ok(at > 0 && at < html.indexOf('<script src="renderer.js"></script>'));
});
