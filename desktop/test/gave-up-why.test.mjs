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
  // Review round 1: only a line that names the model file is the model file.
  assert.equal(gaveUpWhy("gguf_init_from_file_impl: failed to open GGUF file '/Users/me/.atomic-agent/llamacpp/models/qwen/qwen3-8b-q4_k_m.gguf' (No such file or directory)"), "the model file is missing");
  assert.equal(gaveUpWhy("llama_model_load: error loading model: /data/models/gemma-4-31b.gguf: No such file or directory"), "the model file is missing");
  assert.equal(gaveUpWhy("./llama-server: error while loading shared libraries: libcudart.so.12: cannot open shared object file: No such file or directory"), "a graphics driver or engine library problem");
  assert.equal(gaveUpWhy("dyld[4120]: Library not loaded: @rpath/libggml-metal.dylib"), "a graphics driver or engine library problem");
  assert.equal(gaveUpWhy("open /tmp/llama-slot-save/slot0.bin: No such file or directory"), null);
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
