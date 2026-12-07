// ATO-3986: a model row shows how its weights are quantized and the engine
// it runs in. main/model-quant.ts reads the facts off the file name (built
// output: npm run build first); renderer/model-quant-quality.js turns them
// into the grey tech chips the settings list and the first-run picker draw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { describeQuant, quantMethodFromName } = require("../out/main/model-quant.js");
const { CURATED_MODEL_META } = require("../out/main/model-catalog.js");
const { modelQuantChips, modelRunsOnLocalEngine, quantQualityWord, MODEL_ENGINE_WORD, MODEL_ENGINE_TITLE } = require("../renderer/model-quant-quality.js");
const renderer = readFileSync(new URL("../renderer/renderer.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../renderer/index.html", import.meta.url), "utf8");
const agentCli = readFileSync(new URL("../main/agent-cli.ts", import.meta.url), "utf8");

test("the quant method and its facts come off the file name", () => {
  assert.equal(quantMethodFromName("gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf"), "Q4_K_XL");
  assert.equal(quantMethodFromName("NVIDIA-Nemotron-3.5-Lightning-30B-A3B-AD-IQ4_NL.gguf"), "IQ4_NL");
  assert.equal(quantMethodFromName("Qwen3.5-9B-Q4_K_M.gguf"), "Q4_K_M");
  assert.equal(quantMethodFromName("bge-small-en-v1.5-q8_0.gguf"), "Q8_0");
  assert.equal(quantMethodFromName("Model-BF16.gguf"), "BF16");
  assert.equal(quantMethodFromName("model.gguf"), null);
  assert.deepEqual(describeQuant("gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf"), {
    method: "Q4_K_XL", bits: 4, dynamic: true, qat: true,
  });
  assert.deepEqual(describeQuant("Qwen3.5-9B-Q4_K_M.gguf"), {
    method: "Q4_K_M", bits: 4, dynamic: false, qat: false,
  });
  assert.equal(describeQuant("model.gguf"), null);
});

test("ATO-4069: the split Qwen 4 35B-A3B row reads Q4_K_XL, 4 bits, Unsloth Dynamic off its first part's name", () => {
  const row = CURATED_MODEL_META.find((m) => m.id === "qwen-4-35b-a3b");
  assert.ok(row, "qwen-4-35b-a3b is in the vendored catalogue");
  assert.equal(row.filename, "Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf");
  assert.equal(row.moe, true);
  assert.equal(row.vision, false);
  assert.deepEqual(describeQuant(row.filename), { method: "Q4_K_XL", bits: 4, dynamic: true, qat: false });
});

test("ATO-4589: the smaller Qwen 4 rows read their bits off the first part's name", () => {
  const bits = Object.fromEntries(
    CURATED_MODEL_META.filter((m) => m.id.startsWith("qwen-4-35b-a3b-")).map((m) => [m.id, describeQuant(m.filename)?.bits]),
  );
  assert.deepEqual(bits, {
    "qwen-4-35b-a3b-iq2-xxs": 2,
    "qwen-4-35b-a3b-q2-k-xl": 2,
    "qwen-4-35b-a3b-q3-k-xl": 3,
  });
});

test("every curated model names a quant the row can show", () => {
  for (const m of CURATED_MODEL_META) {
    const q = describeQuant(m.filename);
    assert.ok(q && q.bits !== null, `${m.id}: ${m.filename} names no quant`);
  }
});

test("the quality word follows the bits", () => {
  assert.equal(quantQualityWord(4), "4-bit · Balanced");
  assert.equal(quantQualityWord(8), "8-bit · Near lossless");
  assert.equal(quantQualityWord(5), "5-bit · High quality");
  assert.equal(quantQualityWord(2), "2-bit · Low quality");
  assert.equal(quantQualityWord(16), "16-bit · Full precision");
  assert.equal(quantQualityWord(null), "");
});

test("a curated row on the local engine gets a quality chip and the engine chip; a row with no quant gets neither", () => {
  const chips = modelQuantChips({ quant: { method: "Q4_K_XL", bits: 4, dynamic: true, qat: true } }, { localEngine: true });
  assert.deepEqual(chips.map((c) => c.word), ["4-bit · Balanced", MODEL_ENGINE_WORD]);
  assert.match(chips[0].title, /Q4_K_XL/);
  assert.match(chips[0].title, /Unsloth Dynamic/);
  assert.match(chips[0].title, /QAT/);
  assert.doesNotMatch(chips[1].title, /llama\.cpp/i);
  assert.equal(MODEL_ENGINE_WORD, "Local engine");
  assert.doesNotMatch(MODEL_ENGINE_WORD + " " + MODEL_ENGINE_TITLE, /TurboQuant|compress/i);
  assert.deepEqual(modelQuantChips({ id: "custom-x" }), []);
  assert.deepEqual(modelQuantChips(null), []);
});

test("the engine chip only on rows that run in the built-in engine, never on the user's own llama.cpp server", () => {
  const model = { quant: { method: "Q4_K_M", bits: 4 } };
  assert.deepEqual(modelQuantChips(model, { localEngine: false }).map((c) => c.key), ["quant"]);
  assert.deepEqual(modelQuantChips(model).map((c) => c.key), ["quant"]);
  assert.equal(modelRunsOnLocalEngine({ mode: "external", url: "http://127.0.0.1:8080" }), false);
  assert.equal(modelRunsOnLocalEngine({ mode: "managed" }), true);
  assert.equal(modelRunsOnLocalEngine(undefined), true);
});

test("the chips reach the rows: the catalogue rows carry quant, the tech chips and the HF list draw it", () => {
  assert.match(agentCli, /\.\.\.quantOf\(meta\.filename\)/);
  assert.match(renderer, /out\.push\(\.\.\.modelQuantChips\(model, \{localEngine: modelRunsOnLocalEngine\(llmLocalModels\(\)\)\}\)\)/);
  assert.match(renderer, /quantQualityWord\(c\.bits\)/);
  assert.ok(html.indexOf('src="model-quant-quality.js"') >= 0 && html.indexOf('src="model-quant-quality.js"') < html.indexOf('src="renderer.js"'));
});
