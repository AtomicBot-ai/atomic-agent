// Unit tests for main/analytics and main/sentry, against the built output
// (npm run build first). Pure modules only: the validator, the install id,
// the classifiers, the turn tracker and the error scrubber. The privacy and
// ordering rules are in analytics-rules.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const V = require("../out/main/analytics/validate.js");
const I = require("../out/main/analytics/identity.js");
const C = require("../out/main/analytics/classify.js");
const T = require("../out/main/analytics/chat-turns.js");
const E = require("../out/main/analytics/environment.js");
const S = require("../out/main/sentry/scrub.js");
const CV = require("../out/main/analytics/catalog-values.js");
const SU = require("../out/main/analytics/setup.js");

/* ---- validator ---- */

test("a download from the spotlight card keeps its own trigger", () => {
  assert.ok(CV.DOWNLOAD_TRIGGERS.includes("spotlight"));
  assert.equal(V.validateEvent("model_download_started", { trigger: "spotlight" }, "main").props.trigger, "spotlight");
});

test("unknown events are dropped, unknown props are dropped", () => {
  assert.equal(V.validateEvent("not_an_event", {}, "main"), null);
  const v = V.validateEvent("task_created", { kind: "cron", message: "secret prompt" }, "main");
  assert.deepEqual(v, { event: "task_created", props: { kind: "cron" } });
});

test("the renderer may only send UI-owned events", () => {
  assert.equal(V.validateEvent("app_opened", { launch_kind: "cold" }, "ui"), null);
  assert.ok(V.validateEvent("slash_command_used", { command: "help" }, "ui"));
});

test("the window names only setup finishing and the Telegram tab; anything else it sends is a manual restart (ATO-274, ATO-900)", () => {
  assert.equal(CV.restartTriggerFromWindow("setup_finished"), "setup_finished");
  assert.equal(CV.restartTriggerFromWindow("telegram"), "telegram");
  assert.equal(CV.restartTriggerFromWindow(undefined), "manual");
  assert.equal(CV.restartTriggerFromWindow("import"), "manual");
  assert.equal(CV.restartTriggerFromWindow({}), "manual");
});

test("enum values outside the list become `other`, or the prop's fallback, or are dropped", () => {
  assert.deepEqual(V.validateEvent("message_action", { action: "nope" }, "ui").props, {});
  // ATO-2476: editing and reordering a queued message are message actions too.
  for (const action of ["edit_queued", "reorder_queued", "send_next"]) {
    assert.deepEqual(V.validateEvent("message_action", { action }, "ui").props, { action });
  }
  assert.deepEqual(V.validateEvent("agent_restarted", { trigger: "weird" }, "main").props, { trigger: "other" });
  // ATO-274: setup, a workspace change and an import are not manual restarts.
  for (const trigger of ["setup_finished", "workspace_change", "import", "telegram"]) {
    assert.deepEqual(V.validateEvent("agent_restarted", { trigger }, "main").props, { trigger });
  }
  // ATO-767: the automatic restart after an unexpected exit keeps its own trigger.
  assert.deepEqual(V.validateEvent("agent_restarted", { trigger: "auto" }, "main").props, { trigger: "auto" });
  assert.deepEqual(V.validateEvent("slash_command_used", { command: "/rm -rf" }, "ui").props, { command: "unknown" });
  assert.deepEqual(V.validateEvent("provider_setup_started", { provider_preset: "my-own-proxy" }, "ui").props, { provider_preset: "custom" });
});

test("strings must be short and identifier-shaped", () => {
  assert.deepEqual(V.validateEvent("voice_used", { action: "start", result: "ok", locale: "en-US" }, "main").props,
    { action: "start", result: "ok", locale: "en-US" });
  assert.deepEqual(V.validateEvent("voice_used", { action: "start", result: "ok", locale: "/Users/me" }, "main").props,
    { action: "start", result: "ok" });
  assert.equal(V.safeString("x".repeat(65)), undefined);
});

test("ui_action keeps prefix[:tail[:tail]] and drops anything else", () => {
  const ok = (a) => V.validateEvent("ui_action", { action: a, via: "click" }, "ui").props.action;
  assert.equal(ok("settings:privacy"), "settings:privacy");
  assert.equal(ok("runmode:workers:4"), "runmode:workers:4");
  assert.equal(ok("pin:abc:def:ghi"), undefined);
  assert.equal(ok("9pin"), undefined);
  assert.equal(ok("open:/Users/me"), undefined);
});

test("numbers are clamped and nulls only pass where allowed", () => {
  const p = V.validateEvent("fusion_configured", { action: "set_workers", workers: 99, degraded: false }, "main").props;
  assert.equal(p.workers, 8);
  assert.deepEqual(V.validateEvent("approval_answered", { choice: "deny", category: "shell", input: "key", ms_to_answer: null }, "ui").props.ms_to_answer, null);
  // ATO-203: a card closed with no answer.
  assert.deepEqual(V.validateEvent("approval_closed", { how: "stopped", category: "shell", level: 3, ms_open: 1200 }, "ui").props,
    { how: "stopped", category: "shell", level: 3, ms_open: 1200 });
  assert.equal("ms" in V.validateEvent("llama_runtime_updated", { trigger: "setup", result: "ok", ms: null }, "main").props, false);
});

test("the local engine is a known value: Atomic Chat Core (the default) and llama.cpp", () => {
  const up = V.validateEvent("llama_runtime_updated", { trigger: "settings", result: "ok", ms: 1200, engine: "atomic-core" }, "main").props;
  assert.equal(up.engine, "atomic-core");
  assert.equal(V.validateEvent("local_backend_started", { via: "launch", result: "started", model_id: "hf_custom", ms: 10, engine: "llama-server" }, "main").props.engine, "llama-server");
  assert.deepEqual(V.validateEvent("engine_recovery_shown", { engine: "atomic-core", stage: "download", via: "launch" }, "main").props, { engine: "atomic-core", stage: "download", via: "launch" });
  // An unknown stage is not invented: the list has no `other`, so the property is dropped.
  assert.equal(V.validateEvent("engine_recovery_shown", { engine: "atomic-core", stage: "melted", via: "launch" }, "main").props.stage, undefined);
  // An unknown via becomes `other`: it is one of the documented values (main.ts noteEngine defaults to it).
  assert.equal(V.validateEvent("engine_recovery_shown", { engine: "atomic-core", stage: "start", via: "telepathy" }, "main").props.via, "other");
  // The agent sends local_engine_failed itself; the desktop's catalog no longer has it, so one failure is never counted twice.
  assert.equal(V.validateEvent("local_engine_failed", { engine: "atomic-core", stage: "download" }, "main"), null);
});

test("tool lists keep built-in names; every MCP tool is `mcp`", () => {
  const p = V.validateEvent("chat_turn_ui", { outcome: "completed", ms_total: 5, tools_used: ["os.fs.read", "mcp.github.create_issue", "mcp.slack.post", "Bad Name", "os.fs.read"] }, "main").props;
  assert.deepEqual(p.tools_used, ["os.fs.read", "mcp"]);
});

test("import parts and counts keep only the known keys", () => {
  const p = V.validateEvent("import_run", {
    source: "tui", result: "ok",
    parts: { providers: true, keys: false, secretPath: true },
    counts: { providers: 2, memory: true, sessions: -4 },
  }, "main").props;
  assert.deepEqual(p.parts, { providers: true, keys: false });
  assert.deepEqual(p.counts, { providers: 2, sessions: 0, memory: 1 });
});

/* ---- install id ---- */

test("install id: a valid shared file wins", () => {
  const dir = mkdtempSync(join(tmpdir(), "aa-id-"));
  const shared = join(dir, "id");
  writeFileSync(shared, "11111111-2222-4333-8444-555555555555\n");
  const r = I.resolveInstallId({ sharedPath: shared, localFiles: [], allowWrite: true });
  assert.deepEqual(r, { id: "11111111-2222-4333-8444-555555555555", source: "shared" });
});

test("install id: a local analytics.json id is adopted and written to the shared file", () => {
  const dir = mkdtempSync(join(tmpdir(), "aa-id-"));
  const shared = join(dir, "sub", "id");
  const local = join(dir, "analytics.json");
  writeFileSync(local, JSON.stringify({ installId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" }));
  const r = I.resolveInstallId({ sharedPath: shared, localFiles: [join(dir, "missing.json"), local], allowWrite: true });
  assert.equal(r.source, "local");
  assert.equal(readFileSync(shared, "utf8").trim(), "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
});

test("install id: minted when nothing exists; nothing written when writes are not allowed", () => {
  const dir = mkdtempSync(join(tmpdir(), "aa-id-"));
  const shared = join(dir, "id");
  writeFileSync(shared, "not a uuid");
  const r = I.resolveInstallId({ sharedPath: shared, localFiles: [], allowWrite: false, mint: () => "99999999-9999-4999-8999-999999999999" });
  assert.deepEqual(r, { id: "99999999-9999-4999-8999-999999999999", source: "minted" });
  assert.equal(readFileSync(shared, "utf8"), "not a uuid");
  const fresh = join(dir, "fresh");
  I.resolveInstallId({ sharedPath: fresh, localFiles: [], allowWrite: false });
  assert.equal(existsSync(fresh), false);
});

test("install id: the env override names the shared file", () => {
  assert.equal(I.sharedIdPath({ ATOMIC_AGENT_INSTALL_ID_FILE: "/x/id" }, "/home/me"), "/x/id");
  assert.equal(I.sharedIdPath({}, "/home/me"), join("/home/me", ".atomic-agent-install-id"));
});

test("desktop flags persist and days_since_install counts whole days", () => {
  const dir = mkdtempSync(join(tmpdir(), "aa-flags-"));
  const path = join(dir, "desktop-analytics.json");
  const a = new I.DesktopFlagsStore(path, () => true);
  a.set({ installedAt: 1_000, modelConfiguredSent: true });
  const b = new I.DesktopFlagsStore(path, () => true);
  assert.equal(b.get().modelConfiguredSent, true);
  assert.equal(I.daysSince(0, 3 * 86_400_000 + 5), 3);
  assert.equal(I.daysSince(null), undefined);
});

/* ---- environment ---- */

test("install channel per platform", () => {
  assert.equal(E.installChannelFor("darwin", {}), "dmg");
  assert.equal(E.installChannelFor("win32", {}), "exe");
  assert.equal(E.installChannelFor("linux", { APPIMAGE: "/tmp/a.AppImage" }), "appimage");
  assert.equal(E.installChannelFor("linux", {}), "deb");
});

test("analytics.enabled: absent is on, false is off, an unreadable file is off", () => {
  assert.equal(E.analyticsEnabledIn(undefined), true);
  assert.equal(E.analyticsEnabledIn({}), true);
  assert.equal(E.analyticsEnabledIn({ analytics: { enabled: false } }), false);
  assert.equal(E.analyticsEnabledIn(null), false);
});

/* ---- classifiers ---- */

test("classifiers map to the catalogue's enums", () => {
  assert.equal(C.fitFor(16, { minRamGb: 6, recommendedRamGb: 8 }), "comfortable");
  assert.equal(C.fitFor(16, { minRamGb: 12, recommendedRamGb: 24 }), "tight");
  assert.equal(C.fitFor(8, { sizeGb: 20 }), "over");
  assert.equal(C.quantOf("models/Qwen3-8B-Q4_K_M.gguf"), "Q4_K_M");
  assert.equal(C.quantOf("x-UD-Q4_K_XL.gguf"), "Q4_K_XL");
  assert.equal(C.quantOf("weights.gguf"), "unknown");
  assert.deepEqual(C.keyCheckResult({ ok: false, checked: true, status: 401 }), { result: "rejected", http_status: 401 });
  assert.deepEqual(C.keyCheckResult({ ok: false, checked: false }), { result: "unreachable", http_status: null });
  assert.equal(C.hfLookupResult("Hugging Face returned 403: either no such repo, or it is gated."), "gated");
  assert.equal(C.hfLookupResult("No .gguf files in a/b"), "no_gguf");
  assert.equal(C.downloadFailReason("ENOSPC: no space left on device", true), "disk_full");
  assert.equal(C.downloadFailReason("something", false), "no_progress");
  assert.deepEqual(C.switchOutcome({ ok: false, needsKey: true, keyInvalid: true }), { result: "refused", refusal: "key_invalid" });
  assert.equal(C.presetOf("openrouter"), "openrouter");
  assert.equal(C.presetOf("my-corp-gateway"), "custom");
});

test("ATO-773: the engine watchdog's log line becomes a fault code, never text", () => {
  assert.equal(C.engineFault("ggml_backend_cuda_buffer_type_alloc_buffer: allocating 9000 MiB on device 0: cudaMalloc failed: out of memory"), "oom");
  assert.equal(C.engineFault("couldn't bind HTTP server socket, hostname: 127.0.0.1, port: 19091"), "port_in_use");
  // ATO-1739: a tensor past the end of the file is a damaged (truncated) model file, as the agent names it.
  assert.equal(C.engineFault("llama_model_load: error loading model: tensor 'blk.0' data is not within the file bounds"), "model_file_corrupt");
  assert.equal(C.engineFault("llama_model_load: error loading model: llama_model_loader: failed to load model"), "load_failed");
  assert.equal(C.engineFault("dyld: Library not loaded: @rpath/libggml-metal.dylib"), "missing_lib");
  assert.equal(C.engineFault("Segmentation fault: 11"), "crash");
  assert.equal(C.engineFault("something nobody has seen before"), "unknown");
  assert.equal(C.engineFault(null), null);
  assert.equal(C.engineFault("   "), null);
});

test("ATO-773: local_backend_supervised carries kind, counts and a fault code only", () => {
  assert.deepEqual(C.supervisedProps({ kind: "restarting", reason: "the agent could not reach the local model server", quickDeaths: 1 }, 1),
    { kind: "restarting", quick_deaths: 1, after_ms: null, fault: null });
  assert.deepEqual(C.supervisedProps({ kind: "restarted", afterMs: 4200 }, 1),
    { kind: "restarted", quick_deaths: 1, after_ms: 4200, fault: null });
  const failed = C.supervisedProps({ kind: "restart_failed", error: "spawn /Users/someone/llama-server ENOENT", fault: "out of memory" }, 2);
  assert.deepEqual(failed, { kind: "restart_failed", quick_deaths: 2, after_ms: null, fault: "oom" });
  assert.ok(!JSON.stringify(failed).includes("/Users"));
  assert.deepEqual(C.supervisedProps({ kind: "gave_up", deaths: 3, fault: null }, 3),
    { kind: "gave_up", quick_deaths: 3, after_ms: null, fault: null });
  // `clear` closes an incident and is not news; ATO-244's CPU word shares the channel and is not this event.
  assert.equal(C.supervisedProps({ kind: "clear" }, 0), null);
  assert.equal(C.supervisedProps({ kind: "cpu_only", cpuOnly: true, seq: 1, modelId: null }, 0), null);
  const v = V.validateEvent("local_backend_supervised", { kind: "restarted", quick_deaths: 1, after_ms: 4200, engine: "atomic-core", fault: null, reason: "text" }, "main");
  assert.deepEqual(v.props, { kind: "restarted", quick_deaths: 1, after_ms: 4200, engine: "atomic-core", fault: null });
  assert.equal(V.validateEvent("local_backend_supervised", { kind: "gave_up", fault: "the log line itself" }, "main").props.fault, undefined);
  assert.equal(V.validateEvent("local_backend_supervised", { kind: "restarting" }, "ui"), null);
});

test("ATO-278: why a start failed, or a server died, becomes a code, never text", () => {
  assert.equal(C.backendFailReason("the agent did not answer `atag models start` within 300s — it may be busy or starting up. Try again.", "", null), "timeout");
  assert.equal(C.backendFailReason("the model server stopped answering while it was starting — it was not started; start it again", "", "Segmentation fault: 11"), "exited_after_ready");
  assert.equal(C.backendFailReason("`atag models start` failed without saying why (exit 1)", "", "ggml_metal_buffer: failed to allocate buffer: out of memory"), "oom");
  assert.equal(C.backendFailReason("llama_model_load: error loading model: /Users/someone/models/x/x.gguf", null, null), "load_failed");
  assert.equal(C.backendFailReason("couldn't bind HTTP server socket, hostname: 127.0.0.1, port: 19091", null, null), "port_in_use");
  assert.equal(C.backendFailReason("dyld: Library not loaded: @rpath/libggml-metal.dylib", null, null), "missing_lib");
  assert.equal(C.backendFailReason(null, null, "Segmentation fault: 11"), "crash");
  assert.equal(C.backendFailReason("something nobody has seen before", "nor this", "nor this line"), "other");
  assert.equal(C.backendFailReason(null, null, null), "other");
});

test("ATO-278: only the stderr line that names a failure is classified, and timeout is the app's own limit only", () => {
  // A loaded library note is not a missing library: the out-of-memory line after it is the cause.
  const stderr = "load_backend: loaded CUDA backend from C:\\atomic\\ggml-cuda.dll\nggml_backend_cuda_buffer_type_alloc_buffer: allocating 9000 MiB on device 0: cudaMalloc failed: out of memory";
  assert.equal(C.backendFailReason("`atag models start` failed without saying why (exit 1)", stderr, null), "oom");
  assert.equal(C.backendFailReason("`atag models start` failed (exit 1)", "load_backend: loaded Metal backend from libggml-metal.dylib", null), "other");
  // A backend check's "timeout" in the stderr is not the start timing out.
  assert.equal(C.backendFailReason("`atag models start` failed (exit 1)", "backend update check failed: timeout", null), "other");
  assert.equal(C.backendFailReason("the start timed out somewhere else", "", null), "other");
});

test("ATO-1739: a broken model file, a GPU driver and an early exit get their own words, not other", () => {
  const failed = "`atag models start` failed (exit 1)";
  // llama.cpp prints its generic "failed to load model" after the line that says why: the telling line is read.
  const badMagic = "gguf_init_from_file_impl: invalid magic characters: 'xV4', expected 'GGUF'\n"
    + "llama_model_load: error loading model: llama_model_loader: failed to load model from /Users/someone/models/m.gguf\n"
    + "llama_model_load_from_file_impl: failed to load model";
  assert.equal(C.backendFailReason(failed, badMagic, null), "model_file_corrupt");
  const missing = "gguf_init_from_file: failed to open GGUF file '/Users/someone/models/m.gguf': No such file or directory\n"
    + "llama_model_load_from_file_impl: failed to load model";
  assert.equal(C.backendFailReason(failed, missing, null), "model_file_missing");
  assert.equal(C.backendFailReason(failed, "ggml_cuda_init: failed to initialize CUDA: CUDA driver version is insufficient for CUDA runtime version", null), "gpu_driver");
  // The watchdog's log line and the crash reason use the same words.
  assert.equal(C.engineFault("gguf_init_from_file_impl: invalid magic characters: 'xV4', expected 'GGUF'"), "model_file_corrupt");
  assert.equal(C.backendFailReason(null, null, "ggml_cuda_init: failed to initialize CUDA: CUDA driver version is insufficient"), "gpu_driver");
  // Windows 0xC0000142 comes from the server's exit code, never from text: unsigned as Node reports it, or signed.
  assert.equal(C.backendFailReason(failed, "", null, { code: 3221225794 }), "dll_init_failed");
  assert.equal(C.backendFailReason(failed, "", null, { code: -1073741502 }), "dll_init_failed");
  assert.equal(C.backendFailReason(failed, "", null, { code: 1 }), "early_exit");
  // A recognised line outranks the exit code; no exit known is still other.
  assert.equal(C.backendFailReason(failed, "cudaMalloc failed: out of memory", null, { code: 1 }), "oom");
  assert.equal(C.backendFailReason(failed, "", null, null), "other");
  for (const reason of ["model_file_missing", "model_file_corrupt", "model_unsupported", "gpu_driver", "dll_init_failed", "early_exit"]) {
    assert.ok(CV.BACKEND_FAIL_REASONS.includes(reason), reason);
    assert.equal(V.validateEvent("local_backend_crashed", { reason }, "main").props.reason, reason);
  }
  for (const fault of ["model_file_missing", "model_file_corrupt", "model_unsupported", "gpu_driver"]) assert.ok(CV.ENGINE_FAULTS.includes(fault), fault);
});

test("ATO-1739: a good file the engine is too old for is model_unsupported, never a damaged file", () => {
  assert.equal(C.engineFault("llama_model_load: error loading model: error loading model architecture: unknown model architecture: 'qwen9'"), "model_unsupported");
  assert.equal(C.engineFault("gguf_init_from_file_impl: tensor 'blk.0.ffn_down.weight' has unknown ggml type 41"), "model_unsupported");
  assert.equal(C.backendFailReason("`atag models start` failed (exit 1)", "unknown model architecture: 'qwen9'\nllama_model_load_from_file_impl: failed to load model", null), "model_unsupported");
  // Truncation and garbled headers stay damage.
  assert.equal(C.engineFault("gguf_init_from_file_impl: invalid magic characters: 'xV4', expected 'GGUF'"), "model_file_corrupt");
  assert.equal(V.validateEvent("local_backend_crashed", { reason: "model_unsupported" }, "main").props.reason, "model_unsupported");
});

test("ATO-1739: a start reads the server's exit code from the agent's message, and only the word leaves", () => {
  const exited = (code) => `llama-server exited (code ${code}) before it became healthy. Log tail:\n(no log)`;
  assert.equal(SU.startFailReason("start_failed", { daemon: "start-failed", error: exited(3221225794) }, () => null), "dll_init_failed");
  assert.equal(SU.startFailReason("start_failed", { daemon: "start-failed", error: "`atag models start` failed (exit 1)", daemonError: exited(3221225794) }, () => null), "dll_init_failed");
  assert.equal(SU.startFailReason("start_failed", { daemon: "start-failed", error: exited(1) }, () => null), "early_exit");
  assert.equal(SU.startFailReason("start_failed", { daemon: "start-failed", error: "llama-server exited (signal SIGKILL) before it became healthy. Log tail:\n(no log)" }, () => null), "early_exit");
  const corrupt = SU.startFailReason("start_failed", { daemon: "start-failed", error: `${exited(1)}\ninvalid magic characters at /Users/someone/models/m.gguf` }, () => null);
  assert.equal(corrupt, "model_file_corrupt");
});

test("ATO-278: a start's reason is read only for start_failed, from the bring-up's answer and the log line", () => {
  const oomLog = () => "cudaMalloc failed: out of memory";
  assert.equal(SU.startFailReason("start_failed", { daemon: "start-failed", error: "the agent did not answer `atag models start` within 300s" }, () => null), "timeout");
  assert.equal(SU.startFailReason("start_failed", { daemon: "start-failed", error: "`atag models start` failed (exit 1)" }, oomLog), "oom");
  assert.equal(SU.startFailReason("start_failed", undefined, () => null), "other");
  for (const effect of ["started", "restarted", "stop_failed", "untouched"]) {
    assert.equal(SU.startFailReason(effect, { error: "out of memory" }, oomLog), null, effect);
  }
});

test("ATO-278: main.ts hands the bring-up's answer to local_backend_started at both call sites", () => {
  const main = readFileSync(new URL("../main/main.ts", import.meta.url), "utf8");
  assert.match(main, /A\.localBackendStarted\("swap", r\.daemon, r\.modelId, null, r\)/);
  assert.match(main, /A\.localBackendStarted\("launch", up\.daemon, target\.modelId, Date\.now\(\) - bringUpAt, up\)/);
});

test("ATO-278: local_backend_started carries a reason code; local_backend_crashed carries code, model, uptime and engine only", () => {
  const base = { via: "swap", result: "start_failed", model_id: "hf_custom", ms: null, engine: "atomic-core" };
  assert.equal(V.validateEvent("local_backend_started", { ...base, reason: "oom" }, "main").props.reason, "oom");
  assert.equal(V.validateEvent("local_backend_started", { ...base, result: "started", reason: null }, "main").props.reason, null);
  // Text that slipped through is never sent as text.
  assert.equal(V.validateEvent("local_backend_started", { ...base, reason: "/Users/someone/models out of memory" }, "main").props.reason, "other");
  const crashed = V.validateEvent("local_backend_crashed", {
    reason: "crash", model_id: "someone/private-model", up_ms: 12_000, engine: "llama-server",
    fault: "Segmentation fault at /Users/someone/llama-server", error: "spawn /Users/someone ENOENT",
  }, "main");
  assert.deepEqual(crashed.props, { reason: "crash", model_id: "hf_custom", up_ms: 12_000, engine: "llama-server" });
  assert.ok(!JSON.stringify(crashed.props).includes("/Users"));
  assert.equal(V.validateEvent("local_backend_crashed", { reason: "a raw log line" }, "main").props.reason, "other");
  assert.equal(V.validateEvent("local_backend_crashed", { reason: "crash" }, "ui"), null);
});

/* ---- chat turns ---- */

test("a turn's summary: first token, tools, steers, approvals, failure category", () => {
  let now = 0;
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s), () => now);
  t.setCodingMode("plan");
  t.begin("t1", 40);
  t.observe({ turnId: "t1", kind: "session_id", payload: { session_id: "s1" } });
  now = 100;
  t.observe({ turnId: "t1", kind: "tool_progress", payload: { tool: "os.shell.run", session_id: "s1" } });
  t.observe({ turnId: "t1", kind: "tool_progress", payload: { tool: "mcp.myserver.secret_tool" } });
  t.approval({ sessionId: "s1", tool: "os.shell.run" });
  t.observe({ turnId: "t1", kind: "steer_applied", text: "do it differently" });
  now = 250;
  t.observe({ turnId: "t1", kind: "delta", text: "hello" });
  t.observe({ turnId: "t1", kind: "error", error: "boom", category: "transport", payload: {} });
  now = 400;
  t.observe({ turnId: "t1", kind: "done" });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], {
    outcome: "failed", ms_to_first_token: 250, ms_total: 400, queue_wait_ms: 40, steer_count: 1,
    approvals_asked: 1, tool_calls: 2, tools_used: ["os.shell.run", "mcp"], error_category: "transport", http_status: null,
    coding_mode: "plan",
    ms_to_first_activity: 100, cancel_phase: null, cancel_by: null, prompt_tokens: null, completion_tokens: null,
    gen_tokens_per_s: null, provider: null, provider_kind: null, model_id: null,
  });
});

/* ---- ATO-1026: where a turn's time went ---- */

test("first activity is the first sign of work, before the first token (ATO-1026)", () => {
  let now = 0;
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s), () => now);
  t.begin("a1");
  t.observe({ turnId: "a1", kind: "session_id", payload: { session_id: "s" } });
  now = 30;
  t.observe({ turnId: "a1", kind: "provider_waiting", payload: {} });   // not work
  now = 800;
  t.observe({ turnId: "a1", kind: "reasoning_progress", payload: {} });
  now = 2000;
  t.observe({ turnId: "a1", kind: "delta", text: "hi" });
  t.observe({ turnId: "a1", kind: "done" });
  assert.equal(out[0].ms_to_first_activity, 800);
  assert.equal(out[0].ms_to_first_token, 2000);
  t.begin("a2");
  t.observe({ turnId: "a2", kind: "done" });
  assert.equal(out[1].ms_to_first_activity, null);
});

test("a cancelled turn says what it was doing and who stopped it (ATO-1026)", () => {
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s));
  const run = (id, frames, by) => {
    t.begin(id);
    t.observe({ turnId: id, kind: "session_id", payload: { session_id: id } });
    for (const f of frames) {
      if (f === "approval") t.approval({ sessionId: id, approvalId: id + "-a" });
      else t.observe({ turnId: id, kind: f, payload: {} });
    }
    t.observe({ turnId: id, kind: "aborted", by });
    return out[out.length - 1];
  };
  assert.deepEqual([run("c1", [], "user").cancel_phase, out[0].cancel_by], ["waiting_first", "user"]);
  assert.equal(run("c2", ["provider_waiting"], "app").cancel_phase, "provider_wait");
  assert.equal(out[1].cancel_by, "app");
  assert.equal(run("c3", ["provider_waiting", "provider_recovered"], "user").cancel_phase, "waiting_first");
  assert.equal(run("c4", ["tool_progress"], "user").cancel_phase, "tool");
  assert.equal(run("c5", ["tool_progress", "tool_result"], "user").cancel_phase, "waiting_next");
  assert.equal(run("c6", ["tool_progress", "tool_result", "delta"], "user").cancel_phase, "generating");
  assert.equal(run("c7", ["reasoning_progress", "approval"], "user").cancel_phase, "approval");
  // An older agent client sends no `by`: unknown, not guessed.
  assert.equal(run("c8", ["delta"], undefined).cancel_by, null);
  // A turn that was not cancelled carries neither.
  t.begin("c9");
  t.observe({ turnId: "c9", kind: "tool_progress", payload: {} });
  t.observe({ turnId: "c9", kind: "done" });
  assert.deepEqual([out[out.length - 1].cancel_phase, out[out.length - 1].cancel_by], [null, null]);
  const v = V.validateEvent("chat_turn_ui", { outcome: "cancelled", cancel_phase: "tool", cancel_by: "user" }, "main").props;
  assert.deepEqual([v.cancel_phase, v.cancel_by], ["tool", "user"]);
  assert.equal(V.validateEvent("chat_turn_ui", { outcome: "cancelled", cancel_phase: "free text" }, "main").props.cancel_phase, undefined);
});

test("tokens from the agent's usage frame, and tokens per second only for a turn with no tool (ATO-1026)", () => {
  let now = 0;
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s), () => now);
  t.begin("u1");
  now = 1000;
  t.observe({ turnId: "u1", kind: "delta", text: "a" });
  now = 3000;
  t.observe({ turnId: "u1", kind: "usage", payload: { usage: { prompt_tokens: 4200, completion_tokens: 100, total_tokens: 4300 } } });
  t.observe({ turnId: "u1", kind: "done" });
  assert.deepEqual([out[0].prompt_tokens, out[0].completion_tokens, out[0].gen_tokens_per_s], [4200, 100, 50]);

  now = 0;
  t.begin("u2");
  t.observe({ turnId: "u2", kind: "tool_progress", payload: { tool: "os.fs.read" } });
  now = 2000;
  t.observe({ turnId: "u2", kind: "usage", payload: { usage: { prompt_tokens: 9000, completion_tokens: 300 } } });
  t.observe({ turnId: "u2", kind: "done" });
  assert.deepEqual([out[1].prompt_tokens, out[1].completion_tokens, out[1].gen_tokens_per_s], [9000, 300, null]);

  t.begin("u3");
  t.observe({ turnId: "u3", kind: "usage", payload: { usage: { prompt_tokens: "x", completion_tokens: -1 } } });
  t.observe({ turnId: "u3", kind: "done" });
  assert.deepEqual([out[2].prompt_tokens, out[2].completion_tokens, out[2].gen_tokens_per_s], [null, null, null]);
  assert.equal(V.validateEvent("chat_turn_ui", { outcome: "completed", gen_tokens_per_s: 12.345 }, "main").props.gen_tokens_per_s, 12.3);
});

test("the turn's route rides on its summary, as enums (ATO-1026)", () => {
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s));
  t.begin("r1", 0, { provider: "lmstudio", provider_kind: "lmstudio", model_id: "custom" });
  t.observe({ turnId: "r1", kind: "done" });
  assert.deepEqual([out[0].provider, out[0].provider_kind, out[0].model_id], ["lmstudio", "lmstudio", "custom"]);

  assert.deepEqual(SU.turnRouteOf({ provider: "openrouter", kind: "cloud" }, "x"), { provider: "openrouter", provider_kind: "cloud", model_id: "custom" });
  assert.equal(SU.turnRouteOf({ provider: "ollama", kind: "custom" }, null).provider_kind, "ollama");
  assert.equal(SU.turnRouteOf({ provider: "atomic-chat", kind: "custom" }, null).provider_kind, "atomic_chat");
  assert.equal(SU.turnRouteOf({ provider: "custom", kind: "custom" }, null).provider_kind, "custom_server");
  const local = SU.turnRouteOf({ provider: "llama.cpp", kind: "local" }, "someone/their-own-model");
  assert.deepEqual(local, { provider: "llama.cpp", provider_kind: "managed_local", model_id: "hf_custom" });

  const p = V.validateEvent("chat_turn_ui", { outcome: "completed", provider: "my-server", provider_kind: "lmstudio", model_id: "anything/typed" }, "main").props;
  assert.deepEqual([p.provider, p.provider_kind, p.model_id], ["custom", "lmstudio", "custom"]);
});

test("a turn the agent stopped early (finish reason length) is stopped_early, not completed (ATO-275)", () => {
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s));
  t.begin("t4");
  t.observe({ turnId: "t4", kind: "delta", text: "partial" });
  t.observe({ turnId: "t4", kind: "finish", reason: "length" });
  t.observe({ turnId: "t4", kind: "done" });
  t.begin("t5");
  t.observe({ turnId: "t5", kind: "finish", reason: "stop" });
  t.observe({ turnId: "t5", kind: "done" });
  assert.equal(out[0].outcome, "stopped_early");
  assert.equal(out[0].error_category, null);
  assert.equal(out[1].outcome, "completed");
  assert.equal(V.validateEvent("chat_turn_ui", { outcome: "stopped_early" }, "main").props.outcome, "stopped_early");
});

test("the desktop's own HTTP and network failures are transport, with the status (ATO-275)", () => {
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s));
  t.begin("t6");
  t.observe({ turnId: "t6", kind: "error", error: "HTTP 503", transport: true, httpStatus: 503 });
  t.begin("t7");
  t.observe({ turnId: "t7", kind: "error", error: "fetch failed", transport: true });
  t.begin("t8");
  t.observe({ turnId: "t8", kind: "error", error: "not connected" });
  assert.deepEqual(out.map((s) => [s.error_category, s.http_status]), [["transport", 503], ["transport", null], [null, null]]);
  assert.equal(V.validateEvent("chat_turn_ui", { outcome: "failed", http_status: 503 }, "main").props.http_status, 503);
});

test("a Stop after an approval was answered lands on the tool, not the approval (ATO-1026)", () => {
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s));
  const run = (id, decision, extra = []) => {
    t.begin(id);
    t.observe({ turnId: id, kind: "session_id", payload: { session_id: id } });
    t.observe({ turnId: id, kind: "tool_progress", payload: { tool: "os.shell.run" } });
    t.approval({ sessionId: id, approvalId: id + "-a" });
    t.approvalAnswered({ approvalId: id + "-a", decision });
    for (const f of extra) t.observe({ turnId: id, kind: f, payload: {} });
    t.observe({ turnId: id, kind: "aborted", by: "user" });
    return out[out.length - 1].cancel_phase;
  };
  assert.equal(run("p1", "allow-once"), "tool");
  assert.equal(run("p2", "deny"), "waiting_next");
  // A frame after the answer is not undone by it.
  assert.equal(run("p3", "allow-once", ["delta"]), "generating");
  // An answer to a request no open turn counted moves nothing.
  t.begin("p4");
  t.observe({ turnId: "p4", kind: "session_id", payload: { session_id: "p4" } });
  t.approval({ sessionId: "p4", approvalId: "p4-a" });
  t.approvalAnswered({ approvalId: "other", decision: "allow-once" });
  t.observe({ turnId: "p4", kind: "aborted", by: "user" });
  assert.equal(out[out.length - 1].cancel_phase, "approval");
});

test("a redelivered approval request is counted once (ATO-203)", () => {
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s));
  t.begin("t3");
  t.observe({ turnId: "t3", kind: "session_id", payload: { session_id: "s3" } });
  t.approval({ sessionId: "s3", approvalId: "a1", tool: "os.shell.run" });
  t.approval({ sessionId: "s3", approvalId: "a1", tool: "os.shell.run" });
  t.approval({ sessionId: "s3", approvalId: "a2", tool: "os.shell.run" });
  t.observe({ turnId: "t3", kind: "done" });
  assert.equal(out[0].approvals_asked, 2);
});

test("work after an error frame completes the turn", () => {
  const out = [];
  const t = new T.ChatTurnTracker((s) => out.push(s));
  t.begin("t2");
  t.observe({ turnId: "t2", kind: "error", error: "step failed", category: "tool", payload: {} });
  t.observe({ turnId: "t2", kind: "delta", text: "recovered" });
  t.observe({ turnId: "t2", kind: "done" });
  assert.equal(out[0].outcome, "completed");
  assert.equal(out[0].error_category, null);
});

/* ---- error scrubber ---- */

test("stacks keep basenames, line, column and function only", () => {
  const stack = [
    "TypeError: cannot read /Users/alice/secret.txt",
    "    at readThing (/Users/alice/dev/atomic/desktop/out/main/main.js:12:34)",
    "    at async Promise.all (index 0)",
    "    at file:///Applications/Atomic%20Agent.app/Contents/Resources/app.asar/out/renderer/renderer.js:99:1",
    "    at C:\\Users\\bob\\AppData\\Local\\Programs\\atomic\\resources\\app.asar\\out\\main\\agent-cli.js:5:6",
    "    at node:internal/process/task_queues:95:5",
  ].join("\n");
  const frames = S.sanitizeStack(stack);
  assert.deepEqual(frames, [
    { function: "readThing", filename: "main.js", lineno: 12, colno: 34 },
    { filename: "renderer.js", lineno: 99, colno: 1 },
    { filename: "agent-cli.js", lineno: 5, colno: 6 },
    { filename: "node:internal/process/task_queues", lineno: 95, colno: 5 },
  ]);
  assert.ok(!JSON.stringify(frames).includes("alice"));
  assert.ok(!JSON.stringify(frames).includes("bob"));
});

test("messages are dropped unless allowlisted; type names are kept when identifier-shaped", () => {
  assert.equal(S.safeMessage("TypeError", "cannot read /Users/alice"), undefined);
  assert.equal(S.safeType("TypeError"), "TypeError");
  assert.equal(S.safeType("Error: /Users/alice"), "Error");
  assert.ok(S.sanitizeStack(Array.from({ length: 50 }, (_, i) => `    at f${i} (/a/b.js:${i + 1}:1)`).join("\n")).length <= S.MAX_FRAMES);
});

test("app_opened carries whether the mac app runs from Applications (ATO-370)", () => {
  assert.deepEqual(V.validateEvent("app_opened", { launch_kind: "cold", in_applications: false }, "main").props,
    { launch_kind: "cold", in_applications: false });
});

test("waitingOnAnswer counts the open turns parked on an approval card (ATO-1699)", () => {
  const t = new T.ChatTurnTracker(() => {});
  assert.equal(t.waitingOnAnswer(), 0);
  for (const id of ["w1", "w2"]) {
    t.begin(id);
    t.observe({ turnId: id, kind: "session_id", payload: { session_id: id } });
  }
  t.approval({ sessionId: "w1", approvalId: "w1-a" });
  assert.equal(t.waitingOnAnswer(), 1);
  t.approvalAnswered({ approvalId: "w1-a", decision: "allow-once" });
  assert.equal(t.waitingOnAnswer(), 0);
  t.approval({ sessionId: "w2", approvalId: "w2-a" });
  t.observe({ turnId: "w2", kind: "aborted", by: "user" });
  assert.equal(t.waitingOnAnswer(), 0, "a turn that ended waits for nobody");
});
