// ATO-2786 (desktop part of core #2168): llama.cpp prints "tensor 'x' has
// invalid ggml type N" and then the generic "failed to read tensor info".
// The type line wins: the file is good, the engine is too old for its quant
// type. A read error with no type line is still damage, and a truncated
// file that also names an unknown architecture stays damage.
// Run: npm run build && npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { engineExitWordIn, modelFileWordIn } = require('../out/main/engine-exit-words.js');

test('a newer quant type followed by a tensor read error is model_unsupported', () => {
  const invalid = "gguf_init_from_file_impl: tensor 'blk.0.attn_q.weight' has invalid ggml type 39 (NONE)\n"
    + 'gguf_init_from_file_impl: failed to read tensor info\n'
    + 'llama_model_load: error loading model: llama_model_loader: failed to load model from /Users/someone/models/new.gguf\n';
  const unknown = "gguf_init_from_file_impl: tensor 'blk.0.ffn_down.weight' has unknown ggml type 41\n"
    + 'gguf_init_from_file_impl: failed to read tensor info\n';
  for (const log of [invalid, unknown]) {
    assert.equal(engineExitWordIn(log), 'model_unsupported');
    // Not a file problem: the desktop must not offer to delete or re-download it.
    assert.equal(modelFileWordIn(log), null);
  }
});

test('a tensor read error with no type line is still model_file_corrupt', () => {
  assert.equal(engineExitWordIn('gguf_init_from_file_impl: failed to read tensor info\n'), 'model_file_corrupt');
});

test('a truncated file that also names an unknown architecture stays model_file_corrupt', () => {
  const log = "llama_model_load: error loading model: tensor 'blk.30.ffn_down.weight' data is not within the file bounds, model is corrupted or incomplete\n"
    + "unknown model architecture: 'qwen4'\n";
  assert.equal(engineExitWordIn(log), 'model_file_corrupt');
  assert.equal(engineExitWordIn("unknown model architecture: 'qwen4'\n"), 'model_unsupported');
});

// ATO-4601: Qwen 4 on an engine older than llama.cpp b12969 stops at its
// tokenizer. A good file: "update the app", never a re-download.
test('an unknown pre-tokenizer is model_unsupported, not a file problem', () => {
  const log = "llama_model_load: error loading model: error loading model vocabulary: unknown pre-tokenizer type: 'qwen4'\n"
    + 'llama_model_load_from_file_impl: failed to load model\n';
  assert.equal(engineExitWordIn(log), 'model_unsupported');
  assert.equal(modelFileWordIn(log), null);
});
