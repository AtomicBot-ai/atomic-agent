/* ---------------- ATO-3986: a model's quantization, in plain words ----------------
   Loaded before renderer.js; declares only. A curated model's row carries
   `quant` (main/model-quant.ts: method, bits, Unsloth Dynamic, QAT, all
   read from the weights file name), and a Hugging Face quant carries
   `bits` (main/quant-fit.ts rateRepoChoices). These are the grey tech
   chips for them: the bits and a quality word, the method in the tooltip,
   and on a curated row that runs in the built-in engine, that engine.

   The quality words follow llama.cpp's own description of its quants
   (`llama-quantize --help` lists each with its quality loss): 8-bit is
   close to the original, 6- and 5-bit lose very little, 4-bit is the
   usual balance of size and quality, 3- and 2-bit lose noticeably. LM
   Studio and Hugging Face show the same facts as the bare `Q4_K_M`;
   the word is there for a person who does not read that. */

const QUANT_QUALITY = [
  {min: 16, word: 'Full precision', text: 'stored at full precision, as the model was released'},
  {min: 8, word: 'Near lossless', text: 'close to the original model'},
  {min: 6, word: 'Very high quality', text: 'very little quality lost'},
  {min: 5, word: 'High quality', text: 'little quality lost'},
  {min: 4, word: 'Balanced', text: 'the usual balance of quality and size'},
  {min: 3, word: 'Lower quality', text: 'smaller, with noticeable quality loss'},
  {min: 1, word: 'Low quality', text: 'smallest, with clear quality loss'},
];

/** The quality step for a bit width, or null when the width is unknown. */
function quantQuality(bits) {
  const b = Number(bits);
  if (!Number.isFinite(b) || b <= 0) return null;
  return QUANT_QUALITY.find((q) => b >= q.min) || null;
}

/** The chip word for a bit width: "4-bit · Balanced"; '' when unknown. */
function quantQualityWord(bits) {
  const q = quantQuality(bits);
  if (!q) return '';
  return (Number(bits) >= 16 ? '16-bit' : Number(bits) + '-bit') + ' · ' + q.word;
}

/* The engine a curated model runs in when the app manages it: the built-in
   local engine, called "Local engine" everywhere else in the app
   (renderer.js phaseRuntime). A model served by the user's own llama.cpp
   server (localModels.mode "external") does not run in it, so its row gets
   no engine chip. The tooltip claims only where the model runs. */
const MODEL_ENGINE_WORD = 'Local engine';
const MODEL_ENGINE_TITLE = 'Runs in the built-in local engine on this computer.';

/** Whether a curated model runs in the built-in engine, from config.localModels. */
function modelRunsOnLocalEngine(localModels) {
  return !localModels || localModels.mode !== 'external';
}

/**
 * The tech chips for a curated model's quantization and, when
 * `where.localEngine` is true, the engine it runs in, as {word, title};
 * [] for a model with no `quant` (one added from Hugging Face, or a
 * catalogue file whose name names no quant).
 */
function modelQuantChips(model, where) {
  const quant = model && model.quant;
  if (!quant || typeof quant.method !== 'string' || !quant.method) return [];
  const q = quantQuality(quant.bits);
  const word = quantQualityWord(quant.bits) || quant.method;
  const title = 'Quantization ' + quant.method
    + (q ? ': the weights are stored at about ' + Number(quant.bits) + ' bits each, ' + q.text + '.' : '.')
    + (quant.dynamic ? ' Unsloth Dynamic: the layers that matter most are kept at higher precision.' : '')
    + (quant.qat ? ' Trained for this size (QAT), so it loses less than a plain quant of the same bits.' : '');
  const chips = [{word, title, key: 'quant'}];
  if (where && where.localEngine) chips.push({word: MODEL_ENGINE_WORD, title: MODEL_ENGINE_TITLE, key: 'engine'});
  return chips;
}

if (typeof module !== 'undefined') {
  module.exports = {quantQuality, quantQualityWord, modelQuantChips, modelRunsOnLocalEngine, MODEL_ENGINE_WORD, MODEL_ENGINE_TITLE};
}
