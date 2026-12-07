// Unit tests for main/quant-fit.ts (ATO-450), against the built output.
// Run: npm run build && npm run test:unit
// Every Hugging Face quant gets a fit badge, a speed estimate on Apple
// Silicon, and the best one for this machine leads the list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { appleChipBandwidth, formatSpeedEstimate, quantBitsFromName, quantFitFor, quantMachine, rateRepoChoices } =
  require("../out/main/quant-fit.js");

const GB = 1_000_000_000;
const choice = (path, gb) => ({ path, filename: path, sizeBytes: gb * GB, fileSizeGb: gb, sizeLabel: `${gb} GB` });
const repo = (choices) => ({ repoId: "unsloth/Qwen3.5-9B-GGUF", revision: "main", choices, mmproj: null, hidden: null });

test("reads the Apple chip; nothing off a Mac", () => {
  assert.equal(appleChipBandwidth("Apple M2 Pro"), 200);
  assert.equal(appleChipBandwidth("Apple M9 Max"), 300);
  assert.equal(quantMachine("darwin", 32 * GB, "Apple M2 Pro").unifiedGbPerSec, 200);
  assert.deepEqual(quantMachine("win32", 32 * GB, "AMD Ryzen 9"), { ramGb: 32, gpuBudgetGb: null, unifiedGbPerSec: null });
});

test("bit level and fit", () => {
  assert.equal(quantBitsFromName("Qwen3.5-9B-UD-Q4_K_XL.gguf"), 4);
  assert.equal(quantBitsFromName("model.gguf"), null);
  const mac = quantMachine("darwin", 32 * GB, "Apple M2 Pro");
  assert.equal(quantFitFor(6, mac).label, "Fits well");
  assert.equal(quantFitFor(26, mac).label, "Tight fit");
  assert.equal(quantFitFor(40, mac).label, "Too big");
});

test("the estimate always says it is one", () => {
  assert.equal(formatSpeedEstimate(24), "~25 tok/s, estimate");
  assert.equal(formatSpeedEstimate(0.5), "under 1 tok/s, estimate");
});

test("leads with the most precise quant that fits and answers at 20 tok/s or more", () => {
  const mac = quantMachine("darwin", 32 * GB, "Apple M2 Pro");
  // The pick is last in the input, so the test sees it moved to the front.
  const rated = rateRepoChoices(repo([
    choice("Qwen3.5-9B-Q8_0.gguf", 9.5),
    choice("Qwen3.5-9B-Q3_K_M.gguf", 4.4),
    choice("Qwen3.5-9B-Q5_K_M.gguf", 6.5),
    choice("Qwen3.5-9B-UD-Q4_K_XL.gguf", 5.6),
  ]), mac);
  assert.deepEqual(rated.choices.map((c) => c.path), [
    "Qwen3.5-9B-UD-Q4_K_XL.gguf",
    "Qwen3.5-9B-Q8_0.gguf",
    "Qwen3.5-9B-Q3_K_M.gguf",
    "Qwen3.5-9B-Q5_K_M.gguf",
  ]);
  assert.equal(rated.choices.filter((c) => c.recommended).length, 1);
  assert.equal(rated.choices[0].recommended, true);
  assert.match(rated.choices[0].speed.label, /^~\d+ tok\/s, estimate$/);
});

test("off a Mac: fit by RAM, no speed, never a 3-bit pick", () => {
  const pc = quantMachine("linux", 16 * GB, "Intel");
  const rated = rateRepoChoices(repo([choice("m-Q3_K_M.gguf", 4.4), choice("m-Q4_K_M.gguf", 5.6)]), pc);
  assert.equal(rated.choices[0].path, "m-Q4_K_M.gguf");
  assert.ok(rated.choices.every((c) => c.speed === null));
});

test("8 GB M1 Mac: a 3-bit file that fits is never the pick, a tight 4-bit one may be", () => {
  // 6 GB of the pool for the GPU: the 3 GB Q3 fits (but runs under
  // 20 tok/s), the 6.5 GB Q4 is only a tight fit. Without the 4-bit
  // floor the Q3 would win as the smallest file that fits.
  const m1 = quantMachine("darwin", 8 * GB, "Apple M1");
  const rated = rateRepoChoices(repo([choice("m-Q3_K_M.gguf", 3), choice("m-Q4_K_M.gguf", 6.5)]), m1);
  const byPath = Object.fromEntries(rated.choices.map((c) => [c.path, c]));
  assert.equal(byPath["m-Q3_K_M.gguf"].fit.tier, "fits");
  assert.equal(byPath["m-Q4_K_M.gguf"].fit.tier, "tight");
  assert.equal(byPath["m-Q3_K_M.gguf"].recommended, false);
  const picked = rated.choices.filter((c) => c.recommended);
  assert.ok(picked.length === 0 || (picked.length === 1 && picked[0].path === "m-Q4_K_M.gguf"));
});

test("a single named file is rated but not marked", () => {
  const mac = quantMachine("darwin", 32 * GB, "Apple M2 Pro");
  const rated = rateRepoChoices(repo([choice("m-Q4_K_M.gguf", 5.6)]), mac);
  assert.equal(rated.choices[0].recommended, false);
  assert.equal(rated.choices[0].fit.label, "Fits well");
});

// ATO-2455: with the agent's GPU facts, an MoE quant that overflows the card fits with experts in RAM.
test('experts in RAM: a 35B-A3B on an 8 GB card and 32 GB of RAM', () => {
  const {withDedicatedGpu} = require('../out/main/quant-fit.js');
  const pc = quantMachine('win32', 32 * GB, 'AMD Ryzen 9');
  const facts = {dedicatedGpu: true, gpuBudgetGb: 8, cpuMoe: 'auto', byId: {}};
  const withGpu = withDedicatedGpu(pc, facts);
  assert.equal(withGpu.dedicatedGpuGb, 8);
  assert.deepEqual(quantFitFor(22.4, withGpu, 3 / 35), {tier: 'fits', label: 'Fits, experts in RAM', placement: 'split'});
  // Same size, dense: the old RAM verdict.
  assert.equal(quantFitFor(22.4, withGpu).label, 'Tight fit');
  // No facts or off: no split. A Mac gets the unified rule instead (ATO-3939), never the card's.
  assert.equal(withDedicatedGpu(pc, null), pc);
  assert.equal(withDedicatedGpu(pc, {...facts, cpuMoe: 'off'}), pc);
  const mac = quantMachine('darwin', 32 * GB, 'Apple M2 Pro');
  assert.equal(withDedicatedGpu(mac, facts).dedicatedGpuGb, undefined);
  assert.equal(withDedicatedGpu(mac, facts).unifiedSplit, true);
  const repoOut = rateRepoChoices(
    {repoId: 'unsloth/Qwen3.6-35B-A3B-GGUF', revision: 'main', choices: [choice('Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf', 22.4)], mmproj: null, hidden: null},
    withGpu,
  );
  assert.equal(repoOut.choices[0].fit.label, 'Fits, experts in RAM');
});

// ATO-2455 review: experts in RAM never raise the precision of the pick off a Mac (no speed known there).
test('experts in RAM: the pick stays a quant that fits fully, not a 61 GB BF16', () => {
  const {withDedicatedGpu} = require('../out/main/quant-fit.js');
  const qwen = (choices) => ({repoId: 'unsloth/Qwen3-30B-A3B-GGUF', revision: 'main', choices, mmproj: null, hidden: null});
  const list = [
    choice('Qwen3-30B-A3B-Q4_K_M.gguf', 18.6),
    choice('Qwen3-30B-A3B-Q5_K_M.gguf', 21.7),
    choice('Qwen3-30B-A3B-Q8_0.gguf', 32.5),
    choice('Qwen3-30B-A3B-BF16.gguf', 61.1),
  ];
  // 24 GB card, 64 GiB of RAM: Q8_0 and BF16 fit with experts in RAM, Q4_K_M fits fully.
  const big = withDedicatedGpu(quantMachine('win32', 68 * GB, 'AMD Ryzen 9'), {dedicatedGpu: true, gpuBudgetGb: 24, cpuMoe: 'auto', byId: {}});
  const onBig = rateRepoChoices(qwen(list), big);
  const bf16 = onBig.choices.find((c) => c.bits === 16);
  assert.equal(bf16.fit.placement, 'split');
  assert.equal(onBig.choices[0].recommended, true);
  assert.notEqual(onBig.choices[0].bits, 16);
  assert.notEqual(onBig.choices[0].fit.placement, 'split');
  // 8 GB card, 32 GB: nothing fits fully, so the smallest split quant, as before experts in RAM.
  const small = withDedicatedGpu(quantMachine('win32', 32 * GB, 'AMD Ryzen 9'), {dedicatedGpu: true, gpuBudgetGb: 8, cpuMoe: 'auto', byId: {}});
  const onSmall = rateRepoChoices(qwen(list), small);
  assert.equal(onSmall.choices[0].path, 'Qwen3-30B-A3B-Q4_K_M.gguf');
  assert.equal(onSmall.choices[0].fit.placement, 'split');
});

// ATO-3939 (desktop part of core #2206): on Apple silicon a mixture-of-experts quant past
// the GPU's share of RAM fits with experts in RAM when the whole model still fits RAM
// minus the launch's headroom (max(4 GiB, 25%)) and 2 GB for cache and compute.
test('experts in RAM on a Mac: an 80B-A3B at 45 GB on 64 GB, not on 32 GB, not dense, not with cpuMoe off', () => {
  const {withDedicatedGpu, forecastDecodeSpeed} = require('../out/main/quant-fit.js');
  const facts = {dedicatedGpu: false, gpuBudgetGb: null, cpuMoe: 'auto', byId: {}};
  const mac64 = withDedicatedGpu(quantMachine('darwin', 64 * GB, 'Apple M4 Max'), facts);
  const share = 3 / 80;
  const fit = quantFitFor(45, mac64, share);
  assert.deepEqual(fit, {tier: 'fits', label: 'Fits, experts in RAM', placement: 'split'});
  // Dense at the same size: the old RAM verdict.
  assert.equal(quantFitFor(45, mac64).placement, 'ram');
  // Past RAM minus headroom (48 GB here): no split.
  assert.notEqual(quantFitFor(47, mac64, share).placement, 'split');
  // Within the GPU's share: fits whole, as before.
  assert.equal(quantFitFor(30, mac64, share).placement, 'gpu');
  // 32 GB Mac: 24 GB is left after the headroom, a 30 GB model is too big.
  const mac32 = withDedicatedGpu(quantMachine('darwin', 32 * GB, 'Apple M2 Pro'), facts);
  assert.equal(quantFitFor(30, mac32, share).label, 'Too big');
  // cpuMoe off, or an agent that gave no facts: no split on a Mac either.
  assert.notEqual(quantFitFor(45, withDedicatedGpu(quantMachine('darwin', 64 * GB, 'Apple M4 Max'), {...facts, cpuMoe: 'off'}), share).placement, 'split');
  assert.notEqual(quantFitFor(45, quantMachine('darwin', 64 * GB, 'Apple M4 Max'), share).placement, 'split');
  // The speed counts the CPU's share of the reads: slower than if it all sat in the GPU's share.
  const split = forecastDecodeSpeed(45, share, mac64, fit);
  const whole = forecastDecodeSpeed(45, share, mac64, {tier: 'fits', label: 'Fits well', placement: 'gpu'});
  assert.ok(split.tokPerSec < whole.tokPerSec, `${split.tokPerSec} < ${whole.tokPerSec}`);
  assert.match(split.label, /estimate/);
});
