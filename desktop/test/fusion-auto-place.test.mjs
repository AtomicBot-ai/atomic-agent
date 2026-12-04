// Unit tests for ATO-2818 (Fusion's "Send tasks too big for this machine to
// the cloud" in the desktop): main/fusion-auto-place.ts (against the built
// output), the pure half of renderer/fusion-auto-place.js, and the wiring
// read from the sources.
// Run: npm run build && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const M = require("../out/main/fusion-auto-place.js");
const R = require("../renderer/fusion-auto-place.js");

const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const PROVIDERS = [
  { id: "local-llama", kind: "llama-server" },
  { id: "openrouter", kind: "openrouter" },
  { id: "groq", kind: "openai-compatible" },
];
const cfgWith = (fusion) => ({ llm: { activeTextProvider: "openrouter", providers: PROVIDERS, runMode: { mode: "fusion", fusion } } });

/* ---------- the write plan (main) ---------- */

test("on writes autoPlace: true, the other fusion keys kept", () => {
  const cfg = cfgWith({ workers: 2 });
  const v = M.planAutoPlace(cfg, { on: true });
  assert.equal(v.write, true);
  assert.deepEqual(cfg.llm.runMode.fusion, { workers: 2, autoPlace: true });
  assert.equal(cfg.llm.runMode.mode, "fusion");
});

test("off removes the key instead of writing false, and keeps the provider", () => {
  const cfg = cfgWith({ workers: 2, autoPlace: true, autoPlaceProvider: "openrouter" });
  const v = M.planAutoPlace(cfg, { on: false });
  assert.equal(v.write, true);
  assert.equal("autoPlace" in cfg.llm.runMode.fusion, false);
  assert.deepEqual(cfg.llm.runMode.fusion, { workers: 2, autoPlaceProvider: "openrouter" });
});

test("a provider is written, null removes it, an unknown one is refused", () => {
  const cfg = cfgWith({ autoPlace: true });
  assert.equal(M.planAutoPlace(cfg, { providerId: "groq" }).write, true);
  assert.equal(cfg.llm.runMode.fusion.autoPlaceProvider, "groq");
  assert.equal(M.planAutoPlace(cfg, { providerId: null }).write, true);
  assert.equal("autoPlaceProvider" in cfg.llm.runMode.fusion, false);
  const v = M.planAutoPlace(cfg, { providerId: "nope" });
  assert.equal(v.write, false);
  assert.match(v.refusal, /provider "nope" is not set up/);
});

test("nothing is written when the file already says the same, or with no provider at all", () => {
  assert.equal(M.planAutoPlace(cfgWith({}), { on: false }).write, false);
  assert.equal(M.planAutoPlace(cfgWith({ autoPlace: true }), { on: true }).write, false);
  const bare = {};
  const v = M.planAutoPlace(bare, { on: true });
  assert.equal(v.write, false);
  assert.match(v.refusal, /no provider is configured yet/);
});

test("the IPC argument parses only an on flag and/or a provider id or null", () => {
  assert.deepEqual(M.parseAutoPlaceChoice({ on: true }), { on: true });
  assert.deepEqual(M.parseAutoPlaceChoice({ providerId: null }), { providerId: null });
  assert.equal(M.parseAutoPlaceChoice({}), null);
  assert.equal(M.parseAutoPlaceChoice({ on: "yes" }), null);
  assert.equal(M.parseAutoPlaceChoice({ providerId: "" }), null);
  assert.equal(M.parseAutoPlaceChoice("on"), null);
});

/* ---------- the row (renderer) ---------- */

test("the view: off by default, cloud providers only, a missing pick still shown", () => {
  const v = R.fzaView(cfgWith({}));
  assert.equal(v.on, false);
  assert.deepEqual(v.providers, ["openrouter", "groq"]);
  assert.equal(v.capSet, false);
  const gone = R.fzaView(cfgWith({ autoPlace: true, autoPlaceProvider: "old", turnBudgetUsd: 1 }));
  assert.equal(gone.missing, true);
  assert.equal(gone.capSet, true);
});

test("the grey line asks for a spending cap first when none is set", () => {
  assert.equal(R.fzaHelpLine({ capSet: true }), "Only within the turn spending cap. Off by default.");
  assert.equal(R.fzaHelpLine({ capSet: false }), "Set a spending cap first, otherwise tasks stay local.");
});

test("the switch is drawn off by default with no list; on it shows the list, None first", () => {
  const offHtml = R.fzaRowHTML(R.fzaView(cfgWith({})), false);
  assert.ok(offHtml.includes('role="switch" aria-checked="false"'));
  assert.ok(offHtml.includes("Send tasks too big for this machine to the cloud"));
  assert.equal(offHtml.includes("data-fzauto-provider"), false);
  const onHtml = R.fzaRowHTML(R.fzaView(cfgWith({ autoPlace: true, autoPlaceProvider: "groq" })), false);
  assert.ok(onHtml.includes('aria-checked="true"'));
  assert.ok(onHtml.indexOf('value="">None: ask me') < onHtml.indexOf('value="openrouter"'));
  assert.ok(onHtml.includes('<option value="groq" selected>'));
  assert.equal(onHtml.includes('value="local-llama"'), false);
  assert.ok(R.fzaRowHTML(R.fzaView(cfgWith({ autoPlace: true })), true).includes(" disabled"));
});

test("the saved line says where tasks go", () => {
  assert.equal(R.fzaSavedLine({ on: false, providerId: null }), "Send tasks too big for this machine to the cloud: Off.");
  assert.match(R.fzaSavedLine({ on: true, providerId: "groq" }), /On, to groq\.$/);
  assert.match(R.fzaSavedLine({ on: true, providerId: null }), /no cloud model chosen, so you are asked\.$/);
});

/* ---------- wiring ---------- */

test("the script, the bridge, the route and the Settings row are wired", () => {
  const html = src("../renderer/index.html");
  assert.ok(html.indexOf('<script src="fusion-auto-place.js"></script>') < html.indexOf('<script src="renderer.js"></script>'));
  assert.ok(src("../preload/preload.ts").includes('ipcRenderer.invoke("cli:fusionAutoPlace", req)'));
  const main = src("../main/main.ts");
  assert.ok(main.includes('import { wireFusionAutoPlaceIpc } from "./fusion-auto-place-ipc.js";'));
  assert.ok(main.includes("wireFusionAutoPlaceIpc();"));
  const ipc = src("../main/fusion-auto-place-ipc.ts");
  assert.ok(ipc.includes('ipcMain.handle("cli:fusionAutoPlace"'));
  assert.ok(ipc.includes("rewriteWholeConfig((cfg) => planAutoPlace(cfg, choice))"));
  assert.ok(src("../renderer/renderer.js").includes("fzrSettingsHTML(rm) + fzaSettingsHTML() + fzRolesSettingsHTML(rm)"));
});
