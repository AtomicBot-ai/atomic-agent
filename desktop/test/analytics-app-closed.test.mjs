// ATO-4757: app_closed carries `how` and the last 15 actions; macOS's last
// window close sends it once. Against the built output (npm run build first).
// The pure parts (the ring, the validator, quitHow) are driven straight; the
// wiring through core.ts runs in a child process per case, so each case gets
// a fresh app session, and reads what would be sent from the transport's
// stderr echo (ATOMIC_DESKTOP_ANALYTICS_LOG=1). A test run never sends.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const LA = require("../out/main/analytics/last-actions.js");
const V = require("../out/main/analytics/validate.js");
const LC = require("../out/main/analytics/lifecycle.js");
const LWQ = require("../out/main/last-window-quit.js");
const U = require("../out/main/updater.js");
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "..", "out", "main", "analytics");

/* ---- the ring ---- */

test("the ring keeps the last 15 actions, oldest first", () => {
  const r = new LA.LastActions();
  for (let i = 0; i < 20; i++) r.note("slash_command_used", { command: ["help", "new", "clear", "model"][i % 4] });
  r.note("ui_action", { action: "sel:browseLocal", via: "click" });
  const s = r.snapshot();
  assert.equal(s.length, 15);
  assert.equal(s[14], "sel:browseLocal");
  assert.equal(s[13], "cmd:model");
  assert.equal(s[0], "cmd:clear");   // the 7th of 21 noted (index 6): clear
});

test("the ring names each recorded event as the catalogue spells it", () => {
  const n = LA.lastActionFor;
  assert.equal(n("ui_action", { action: "theme:dark" }), "theme:dark");
  assert.equal(n("ui_action", { action: "other" }), null);
  assert.equal(n("slash_command_used", { command: "help" }), "cmd:help");
  assert.equal(n("settings_pane_viewed", { pane: "privacy", ms_on_pane: 30 }), "settings:privacy");
  assert.equal(n("chat_turn_ui", { outcome: "completed" }), "turn:completed");
  assert.equal(n("chat_turn_ui", { outcome: "failed", error_category: "transport" }), "turn:failed/transport");
  assert.equal(n("chat_turn_ui", { outcome: "failed", error_category: null }), "turn:failed");
  assert.equal(n("model_download_finished", { result: "cancelled" }), "download:cancelled");
  assert.equal(n("onboarding_step", { step: "local_pick" }), "onb:local_pick");
});

test("the ring records nothing it was not built for, nor anything out of shape", () => {
  const r = new LA.LastActions();
  r.note("message_action", { action: "copy" });
  r.note("app_opened", { launch_kind: "cold" });
  r.note("ui_action", {});
  r.note("ui_action", { action: "x".repeat(49) });
  r.note("ui_action", { action: "open /Users/me" });
  r.note("slash_command_used", { command: 7 });
  assert.deepEqual(r.snapshot(), []);
  r.note("ui_action", { action: "x".repeat(48) });
  assert.deepEqual(r.snapshot(), ["x".repeat(48)]);
  r.clear();
  assert.deepEqual(r.snapshot(), []);
});

/* ---- the catalogue and the validator ---- */

test("app_closed accepts how and last_actions; anything else in them is dropped", () => {
  const p = (props) => V.validateEvent("app_closed", props, "main").props;
  assert.deepEqual(p({ how: "window_closed", last_actions: ["cmd:help", "turn:failed/transport"] }),
    { how: "window_closed", last_actions: ["cmd:help", "turn:failed/transport"] });
  assert.equal("how" in p({ how: "rage_quit" }), false);
  assert.deepEqual(p({ last_actions: ["ok", "/Users/me secret", 3, "", "y".repeat(49), "a:b"] }).last_actions, ["ok", "a:b"]);
  assert.equal("last_actions" in p({ last_actions: "cmd:help" }), false);
  const many = Array.from({ length: 30 }, (_, i) => `a${i}`);
  assert.deepEqual(p({ last_actions: many }).last_actions, many.slice(15));
});

test("quitHow: an update's install, then the OS ending, then the last window, else quit", () => {
  assert.equal(LC.quitHow({ installing: true, osEnding: true, lastWindow: true }), "update");
  assert.equal(LC.quitHow({ installing: false, osEnding: true, lastWindow: true }), "os_shutdown");
  assert.equal(LC.quitHow({ installing: false, osEnding: false, lastWindow: true }), "window_closed");
  assert.equal(LC.quitHow({ installing: false, osEnding: false, lastWindow: false }), "quit");
});

/* ---- the wiring, one app session per child process ---- */

function session(body, { analyticsOff = false } = {}) {
  const state = mkdtempSync(join(tmpdir(), "anx-closed-"));
  const tui = mkdtempSync(join(tmpdir(), "anx-closed-tui-"));
  if (analyticsOff) writeFileSync(join(state, "config.json"), JSON.stringify({ analytics: { enabled: false } }));
  const env = { ...process.env, ATOMIC_DESKTOP_ANALYTICS_LOG: "1" };
  delete env.DO_NOT_TRACK;
  delete env.ATOMIC_AGENT_ANALYTICS;
  delete env.ATOMIC_AGENT_OFFLINE;
  const code = `
    const core = require(${JSON.stringify(join(OUT, "core.js"))});
    const lc = require(${JSON.stringify(join(OUT, "lifecycle.js"))});
    const STATE = ${JSON.stringify(state)};
    core.initAnalytics({ stateDir: STATE, tuiStateDir: ${JSON.stringify(tui)}, freshState: true, testRun: true });
    // Flush piped analytics before exiting, including the 200-event burst.
    (async () => { ${body} })().then(() => process.stderr.write("", () => process.exit(0)), (e) => { console.error(e); process.exit(1); });
  `;
  const r = spawnSync(process.execPath, ["-e", code], { env, encoding: "utf8", timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stderr.split("\n").filter((l) => l.startsWith("[analytics] ")).map((l) => {
    const rest = l.slice("[analytics] ".length);
    const sp = rest.indexOf(" ");
    return { event: rest.slice(0, sp), props: JSON.parse(rest.slice(sp + 1)) };
  });
}

const closed = (sent) => sent.filter((e) => e.event === "app_closed");

test("a quit sends one app_closed with how and the last 15 validated actions, oldest first", () => {
  const sent = session(`
    for (let i = 0; i < 12; i++) core.trackFromRenderer({ event: "slash_command_used", props: { command: "help" } });
    core.trackFromRenderer({ event: "ui_action", props: { action: "pin:3f2a9c1b", via: "click" } });   // id-like: refused
    core.trackFromRenderer({ event: "not_an_event", props: { action: "x" } });
    core.trackFromRenderer({ event: "settings_pane_viewed", props: { pane: "privacy" } });
    core.track("chat_turn_ui", { outcome: "failed", error_category: "transport", ms_total: 10, queue_wait_ms: 0, steer_count: 0, approvals_asked: 0, tool_calls: 0 });
    core.trackFromRenderer({ event: "onboarding_step", props: { step: "local_pick", outcome: "local" } });
    core.track("model_download_finished", { result: "ok", ms: 1 });
    await lc.appClosing("quit", 50);
    await lc.appClosing("quit", 50);   // a second Quit
  `);
  const c = closed(sent);
  assert.equal(c.length, 1);
  assert.equal(c[0].props.how, "quit");
  assert.equal(c[0].props.surface, "desktop");
  assert.deepEqual(c[0].props.last_actions, [
    ...Array(11).fill("cmd:help"),
    "settings:privacy", "turn:failed/transport", "onb:local_pick", "download:ok",
  ]);
});

test("macOS: close, then Quit with no reopen, sends one app_closed (window_closed)", () => {
  const sent = session(`
    core.trackFromRenderer({ event: "slash_command_used", props: { command: "new" } });
    await lc.lastWindowClosedKeptRunning(50);
    await lc.lastWindowClosedKeptRunning(50);   // a second close event, no reopen
    core.trackFromRenderer({ event: "slash_command_used", props: { command: "clear" } });   // Quick Entry, Mini Chat, a popout
    await lc.appClosing("quit", 50);
  `);
  const c = closed(sent);
  assert.equal(c.length, 1);
  assert.equal(c[0].props.how, "window_closed");
  assert.deepEqual(c[0].props.last_actions, ["cmd:new"]);
  // The commands after the close still leave as their own events.
  assert.equal(sent.filter((e) => e.event === "slash_command_used").length, 2);
});

test("macOS: close, reopen, turns, Quit sends a second app_closed counted from the reopen", () => {
  const sent = session(`
    lc.turnEnded(); lc.turnEnded(); lc.turnEnded();
    core.trackFromRenderer({ event: "slash_command_used", props: { command: "new" } });
    await lc.lastWindowClosedKeptRunning(50);
    const real = Date.now;
    Date.now = () => real() + 30 * 60_000;   // 30 min in the Dock
    lc.appOpened("reopen", false);
    lc.turnEnded();
    core.trackFromRenderer({ event: "slash_command_used", props: { command: "clear" } });
    Date.now = () => real() + 36 * 60_000;   // 6 min after the reopen
    await lc.appClosing("quit", 50);
    await lc.appClosing("quit", 50);   // a second Quit
  `);
  const c = closed(sent);
  assert.equal(c.length, 2);
  assert.equal(c[0].props.how, "window_closed");
  assert.equal(c[0].props.turns_in_session, 3);
  assert.equal(c[1].props.how, "quit");
  assert.equal(c[1].props.turns_in_session, 1);
  assert.ok(c[1].props.session_minutes >= 5.9 && c[1].props.session_minutes <= 7, String(c[1].props.session_minutes));
  // The ring carries across the reopen.
  assert.deepEqual(c[1].props.last_actions, ["cmd:new", "cmd:clear"]);
  assert.equal(sent.filter((e) => e.event === "app_opened").length, 1);
});

test("the macOS close keeps the crash marker set; only the quit clears it", () => {
  session(`
    lc.beginSession();
    const open = () => core.flagsStore().get().sessionOpen;
    if (open() !== true) throw new Error("marker not set at launch");
    await lc.lastWindowClosedKeptRunning(50);
    if (open() !== true) throw new Error("the window close cleared the marker");
    lc.appOpened("reopen", false);
    await lc.lastWindowClosedKeptRunning(50);
    if (open() !== true) throw new Error("the second close cleared the marker");
    await lc.appClosing("quit", 50);
    if (open() !== false) throw new Error("the quit left the marker set");
  `);
});

test("a close while analytics is off does not spend app_closed: switched on later, the Quit sends it", () => {
  const sent = session(`
    await lc.lastWindowClosedKeptRunning(50);
    const fs = require("node:fs");
    await core.analyticsConfigWrite("analytics.enabled", "true", "settings", async () => {
      fs.writeFileSync(require("node:path").join(STATE, "config.json"), JSON.stringify({ analytics: { enabled: true } }));
      return { ok: true };
    });
    if (!core.analyticsEnabled()) throw new Error("did not switch on");
    await lc.appClosing("quit", 50);
  `, { analyticsOff: true });
  const c = closed(sent);
  assert.equal(c.length, 1);
  assert.equal(c[0].props.how, "quit");
});

test("LastWindowQuit: armed by the last window's quit, forgotten when the quit dialog is cancelled", () => {
  const q = new LWQ.LastWindowQuit();
  assert.equal(q.active, false);
  let quits = 0;
  q.quit(() => { quits += 1; });
  assert.equal(quits, 1);
  assert.equal(q.active, true);
  assert.equal(LC.quitHow({ installing: false, osEnding: false, lastWindow: q.active }), "window_closed");
  q.cancelled();
  assert.equal(q.active, false);
  assert.equal(LC.quitHow({ installing: false, osEnding: false, lastWindow: q.active }), "quit");
});

test("past the ui_action cap the events stop, but the ring still records them", () => {
  const sent = session(`
    for (let i = 0; i < 200; i++) core.trackFromRenderer({ event: "ui_action", props: { action: "sel:browseLocal", via: "click" } });
    core.trackFromRenderer({ event: "ui_action", props: { action: "theme:dark", via: "click" } });
    await lc.appClosing("quit", 50);
  `);
  assert.equal(sent.filter((e) => e.event === "ui_action").length, 200);
  const last = closed(sent)[0].props.last_actions;
  assert.equal(last.length, 15);
  assert.equal(last[14], "theme:dark");
});

test("analytics off: nothing is sent, app_closed included, and nothing is recorded", () => {
  const sent = session(`
    core.trackFromRenderer({ event: "slash_command_used", props: { command: "help" } });
    if (core.lastActionsSnapshot().length !== 0) throw new Error("recorded while off");
    await lc.lastWindowClosedKeptRunning(50);
    await lc.appClosing("quit", 50);
  `, { analyticsOff: true });
  assert.deepEqual(sent, []);
});

test("main.ts: how from the quit, the last window's quits armed, the cancel forgets, the macOS close gated", () => {
  const main = readFileSync(join(HERE, "../main/main.ts"), "utf8");
  assert.match(main, /A\.appClosing\(A\.quitHow\(\{ installing: appUpdater\(\)\?\.installUnderway\(\) === true, osEnding, lastWindow: lastWindowQuit\.active \}\)\)/);
  // Declared before the closures that use it.
  assert.ok(main.indexOf("const lastWindowQuit = new LastWindowQuit()") < main.indexOf("const closeWhileWorking = new CloseWhileWorking({"));
  const cww = main.slice(main.indexOf("const closeWhileWorking = new CloseWhileWorking({"));
  assert.match(cww.slice(0, cww.indexOf("\n});\n")), /quit: \(\) => lastWindowQuit\.quit\(\(\) => app\.quit\(\)\)/);
  const closeHandler = main.slice(main.indexOf('app.on("window-all-closed"'));
  const handler = closeHandler.slice(0, closeHandler.indexOf("\n});\n"));
  assert.match(handler, /if \(!shown\) lastWindowQuit\.quit\(\(\) => app\.quit\(\)\)/);
  assert.match(handler, /A\.macCloseSends\(\{ platform: process\.platform, osEnding, installUnderway: appUpdater\(\)\?\.installUnderway\(\) === true \}\)\) void A\.lastWindowClosedKeptRunning\(\)/);
  assert.match(main, /if \(pick !== 0\) \{ event\.preventDefault\(\); lastWindowQuit\.cancelled\(\); return; \}/);
  // The reopen is the window coming back: it says app_opened reopen, which arms the next app_closed.
  const reopen = main.slice(main.indexOf("function openWindowAgain(): void {"));
  assert.match(reopen.slice(0, reopen.indexOf("\n}\n")), /A\.appOpened\("reopen", false\)/);
});

/* ---- a failed or stalled update install is not an update quit ---- */

test("macCloseSends: macOS only, not while the OS ends or an install is under way", () => {
  assert.equal(LC.macCloseSends({ platform: "darwin", osEnding: false, installUnderway: false }), true);
  assert.equal(LC.macCloseSends({ platform: "darwin", osEnding: true, installUnderway: false }), false);
  assert.equal(LC.macCloseSends({ platform: "darwin", osEnding: false, installUnderway: true }), false);
  assert.equal(LC.macCloseSends({ platform: "win32", osEnding: false, installUnderway: false }), false);
  assert.equal(LC.macCloseSends({ platform: "linux", osEnding: false, installUnderway: false }), false);
});

test("installUnderway: a live install yes; a failed one, or a late one that has not quit, no", () => {
  const f = (o) => U.installUnderway({ phase: "installing", broken: false, late: false, lateQuitCalled: false, ...o });
  assert.equal(f({}), true);
  assert.equal(f({ phase: "ready" }), false);
  assert.equal(f({ broken: true }), false);
  assert.equal(f({ late: true }), false);
  assert.equal(f({ late: true, lateQuitCalled: true }), true);
  assert.equal(f({ broken: true, late: true, lateQuitCalled: true }), false);
});

test("after installFailed the phase stays installing, but the close sends window_closed and a Quit says quit", () => {
  // The controller as installFailed(err, false) leaves it on macOS: phase "installing", install broken.
  const c = Object.create(U.AppUpdateController.prototype);
  Object.assign(c, { phase: "installing", installStarted: true, installBroken: true, installLate: false, lateQuitCalled: false });
  assert.equal(c.installUnderway(), false);
  assert.equal(LC.macCloseSends({ platform: "darwin", osEnding: false, installUnderway: c.installUnderway() }), true);
  assert.equal(LC.quitHow({ installing: c.installUnderway(), osEnding: false, lastWindow: false }), "quit");
  // The same controller on a live install: the update's quit.
  Object.assign(c, { installBroken: false });
  assert.equal(LC.quitHow({ installing: c.installUnderway(), osEnding: false, lastWindow: false }), "update");
  assert.equal(LC.macCloseSends({ platform: "darwin", osEnding: false, installUnderway: c.installUnderway() }), false);
  // installFailed is what marks it broken, and only the late finish's own quit counts a late install.
  const src = readFileSync(join(HERE, "../main/updater.ts"), "utf8");
  const failed = src.slice(src.indexOf("private installFailed("));
  assert.match(failed.slice(0, failed.indexOf("\n  }\n")), /this\.installBroken = true;/);
  assert.match(src, /if \(!\(await this\.turnRunningAnywhere\(\)\)\) \{ this\.lateQuitCalled = true; return quit\(\); \}/);
});
