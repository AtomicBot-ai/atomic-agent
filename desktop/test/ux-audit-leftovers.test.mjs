// ATO-431 (15.10 UX audit leftovers): U-13 a model already on disk is "Starting",
// not "Downloading"; U-38 the Stop button leaves the same "Stopped" line as Esc.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const src = readFileSync(new URL("../renderer/renderer.js", import.meta.url), "utf8");
const ast = ts.createSourceFile("renderer.js", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const fnText = (name) => ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name && n.name.text === name).getText(ast);

test("U-13: the download step says Starting when there is nothing to download", () => {
  const c = vm.createContext({ DL: {} });
  vm.runInContext(fnText("obNothingToDownload"), c);
  c.DL.weights = { state: "done" }; c.DL.runtime = { state: "done" };
  assert.equal(c.obNothingToDownload(), true);
  c.DL.weights = { state: "running" };
  assert.equal(c.obNothingToDownload(), false);
  c.DL.weights = { state: "done" }; c.DL.runtime = { state: "waiting" };
  assert.equal(c.obNothingToDownload(), false, "the engine still downloading is a download");
  const head = fnText("obHeadHTML");
  assert.match(head, /OB\.step === 'local_download' && obNothingToDownload\(\) \? 'Starting your model'/);
});

test("U-38: the Stop button's path pushes the same stopped line as Esc's abort()", () => {
  assert.match(src, /const STOPPED_LINE = 'Stopped\. Everything so far is kept\.';/);
  const at = src.indexOf("  act = function (a) {");
  const stop = src.slice(at, src.indexOf("if (a === 'agent:restart')", at));
  assert.match(stop, /BR\.cancel\(stopping\)/);
  assert.match(stop, /if \(wasBusy\) S\.log\.push\(\{id:nid\(\), k:'system', sev:'stop', text:STOPPED_LINE\}\)/);
  assert.match(fnText("abort"), /text:STOPPED_LINE/);
});

test("U-38: Stop pressed twice while the turn unwinds leaves one Stopped line", () => {
  const at = src.indexOf("    const stopping = a === 'stop' ? screenTurnId() : null;");
  const body = src.slice(at, src.indexOf("    if (a === 'agent:restart')", at));
  const c = vm.createContext({
    S: { busy: true, pending: null, log: [] }, BR: { cancel() {} }, ticker: 0, clearInterval() {},
    screenTurnId: () => "t1", approvalTurnId: () => null, stoppedCard() {}, dropPendingApproval() {},
    nid: () => 1, render() {}, STOPPED_LINE: "Stopped.",
  });
  vm.runInContext(`function stop(a) {\n${body}\n}`, c);
  c.stop("stop");
  c.stop("stop");
  assert.equal(c.S.log.filter((m) => m.sev === "stop").length, 1);
});

test("U-38: Stop pressed while the turn's approval card is up still writes the Stopped line (review round 2)", () => {
  const at = src.indexOf("    const stopping = a === 'stop' ? screenTurnId() : null;");
  const body = src.slice(at, src.indexOf("    if (a === 'agent:restart')", at));
  const stoppedCards = [];
  const c = vm.createContext({
    S: { busy: false, pending: { id: 1 }, log: [] }, BR: { cancel() {} }, ticker: 0, clearInterval() {},
    screenTurnId: () => "t1", approvalTurnId: () => "t1", stoppedCard: (p) => stoppedCards.push(p),
    nid: () => 1, render() {}, STOPPED_LINE: "Stopped.",
  });
  c.dropPendingApproval = () => { c.S.pending = null; };
  vm.runInContext(`function stop(a) {\n${body}\n}`, c);
  c.stop("stop");
  c.stop("stop");
  assert.equal(c.S.log.filter((m) => m.sev === "stop").length, 1);
  assert.equal(stoppedCards.length, 1);
});
