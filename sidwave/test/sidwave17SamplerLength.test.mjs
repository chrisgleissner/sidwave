// Sampler definitions may exceed the CIA digi limit of 0x18000 samples: the sampler bank lives in the REU.
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.ts";
import { buildSamplerBank } from "../src/sidwaveSampler.ts";
import { resamplePcm } from "../src/sidwavePcm.ts";

const doc = (sampler) => `sidwave: "1.7"
title: T
tempo: 120
sampler:
${sampler}
instruments: { lead: { waveform: pulse } }
voices:
  - { id: 1, instrument: lead, patterns: { a: { groove: "C4 - E4 -" } } }
  - { id: u1, sampler: 0, patterns: { b: { length: 0.5, drums: { kit: { k: "sample:long" }, steps: "k..." } } } }
timeline: [{ bars: 1, layers: { v1: a, u1: b } }]
`;
// 8 s at 16 kHz, 16-bit: 128000 samples, above 0x18000 (98304).
const LONG = "    long: { synth: { osc: sine, freq: 220, ms: 8000 }, rate: 16000, bits: 16, root: A3 }";

test("a sampler definition longer than 0x18000 samples converts and packs", () => {
  const config = parseSidwave(doc(`  bank: { load: external }\n  defs:\n${LONG}`)).sampler;
  assert.ok(config.defs[0].sampleCount > 0x18000);
  const bank = buildSamplerBank(config);
  assert.ok(bank.bytes.length > 2 * 0x18000);
});

test("a bank that runs past the end of the REU is an error", () => {
  const text = doc(`  bank: { base: 0xFFF000, load: external }\n  defs:\n${LONG}`);
  assert.throws(() => parseSidwave(text), /past the end of a 16 MB REU/);
});

test("the CIA digi limit is unchanged", () => {
  assert.throws(() => resamplePcm(new Float64Array(0x18001), 8000, 8000), /cannot fit below \$D000/);
  assert.equal(resamplePcm(new Float64Array(0x18000), 8000, 8000).length, 0x18000);
});

test("the sampler limit is the 24-bit length register and the error names it", () => {
  assert.throws(() => resamplePcm(new Float64Array(10), 1000, 48_000, 100), /24-bit length register/);
});

test("a sampler definition above the 24-bit length register is an error with the path", () => {
  const text = doc("  defs:\n    long: { file: big.u8, file_rate: 1000, rate: 48000, bits: 16, root: A3 }");
  const readFile = () => Buffer.alloc(180_000, 128);
  assert.throws(() => parseSidwave(text, { readFile }), /\$\.sampler\.defs\.long: .*24-bit length register/);
});
