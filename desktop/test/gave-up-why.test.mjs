// ATO-1751: after three quick deaths the supervisor stops restarting the local
// model server and says why, in plain words, for the window's Restart row.
// Run: npm run build && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { DaemonSupervisor, MAX_QUICK_DEATHS } = require("../out/main/daemon-supervisor.js");
const { gaveUpWhy } = require("../out/main/gave-up-why.js");

test("the fault line becomes a plain reason; a line it does not know gives none", () => {
  assert.equal(gaveUpWhy("ggml_metal: failed to allocate buffer: out of memory"), "not enough memory for this model");
  assert.equal(gaveUpWhy("gguf_init_from_file: invalid magic characters"), "the model file is damaged");
  assert.equal(gaveUpWhy("couldn't bind HTTP server socket, hostname: 127.0.0.1, port: 19091"), "another program is using its port");
  assert.equal(gaveUpWhy("llama_model_load: error loading model: unknown model architecture: 'qwen9'"), "this model is too new for the engine");
  assert.equal(gaveUpWhy("Segmentation fault: 11"), null);
  assert.equal(gaveUpWhy(null), null);
});

test("the gave_up notice carries the reason beside the raw fault line", async () => {
  let clock = 1_000_000;
  const notices = [];
  const sv = new DaemonSupervisor({
    wanted: () => true,
    look: async () => "down",
    restart: async () => ({ ok: true }),
    notify: (n) => notices.push(n),
    say: () => {},
    describeFault: () => "ggml_metal: failed to allocate buffer: out of memory",
    now: () => clock,
  });
  const disarm = sv.arm(3_600_000);
  sv.noteStarted();
  for (let i = 0; i < MAX_QUICK_DEATHS; i++) {
    clock += 5_000;
    await sv.checkNow("refused");
  }
  disarm();
  const last = notices.at(-1);
  assert.equal(last.kind, "gave_up");
  assert.equal(last.fault, "ggml_metal: failed to allocate buffer: out of memory");
  assert.equal(last.why, "not enough memory for this model");
});
