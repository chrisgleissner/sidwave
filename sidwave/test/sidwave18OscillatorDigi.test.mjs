// SIDWave 1.8 `samples.method: oscillator`: 8-bit samples through the oscillator of a SID voice. The timing and the
// sound are checked on the cycle-exact engine, which runs the NMI of the compiled file.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { createLibsidplayfpEngine } from "../src/engine/libsidplayfp.js";
import { oscillatorPeriod, oscillatorRest, oscillatorTop } from "../src/sidwave18/oscillatorDigi.js";
import { parseSidFile } from "../src/sidFile.js";

const bass = { waveform: "saw", adsr: [0, 6, 9, 2] };
const score = (samples = {}, voices, more = {}) => ({
  sidwave: "1.8", title: "Digi", tempo: 125, sids: [{ id: "sid1", address: "$D400", model: "8580" }], instruments: { bass },
  samples: { method: "oscillator", rate: 7800, defs: { tone: { synth: { osc: "sine", freq: 440, ms: 400 } } }, triggers: [{ sample: "tone", bar: 1, beat: 2 }], ...samples },
  voices: voices ?? [1, 2].map((id) => ({ id, instrument: "bass", patterns: { a: { length: 0.25, groove: "A1 A2 C3 E3 A1 A2 C3 E3 A1 A2 C3 E3 A1 A2 C3 E3" } } })),
  sections: { s: { bars: 1, layers: { v1: "a", v2: "a" } } }, timeline: ["s"], ...more,
});
const parse = (doc) => parseSidwave(YAML.stringify(doc));
const sid = (doc) => new Uint8Array(compileSidwaveBytes(parse(doc), { format: "sid" }).bytes);

/** Cycles that the oscillator of voice 3 runs before each sample is latched. */
async function runs(doc) {
  const { records, count } = await createLibsidplayfpEngine({ emulation: "sidlite" }).trace({ sid: sid(doc), seconds: 1.8, sampleRate: 8000 });
  const lengths = [];
  let released;
  for (let i = 0; i < count; i += 1) {
    if (records[4 * i + 1] !== 18) continue;
    const [value, cycle] = [records[4 * i + 2], records[4 * i + 3]];
    if (value === 0x01) released = cycle;
    else if (value === 0x11 && released !== undefined) { lengths.push(cycle - released); released = undefined; }
  }
  return lengths;
}

test("a sample score becomes an RSID whose oscillator runs equally long for every sample while the music plays", async () => {
  const file = parseSidFile(sid(score()));
  assert.equal(file.magic, "RSID");
  assert.equal(file.playAddress, 0);
  const lengths = await runs(score());
  const period = oscillatorPeriod(985_248, 7800);
  assert.ok(lengths.length > 3000, `${lengths.length} samples`);
  const steady = lengths.filter((n) => Math.abs(n - (period - 22)) <= 1).length;
  assert.ok(steady / lengths.length > 0.995, `${steady} of ${lengths.length} runs are ${period - 22} cycles`);
});

test("the output is the sample: a sine stays a sine at its frequency, also with a pitch", async () => {
  const silent = [1, 2].map((id) => ({ id, instrument: "bass", patterns: { a: { length: 1, groove: "- - - -" } } }));
  for (const [pitch, freq] of [[0, 440], [12, 880]]) {
    const doc = score({ triggers: [{ sample: "tone", bar: 1, beat: 2, pitch }] }, silent);
    const { samples } = await createLibsidplayfpEngine({ emulation: "residfp" }).render({ sid: sid(doc), seconds: 0.75, sampleRate: 44_100 });
    const x = Float64Array.from(samples.subarray(24_000, 24_000 + 4410));
    const mean = x.reduce((a, b) => a + b, 0) / x.length;
    const total = x.reduce((sum, v) => sum + (v - mean) ** 2, 0);
    const power = (hz) => {
      let c = 0, s = 0;
      x.forEach((v, i) => { const w = (2 * Math.PI * hz * i) / 44_100; c += (v - mean) * Math.cos(w); s += (v - mean) * Math.sin(w); });
      return (2 * (c * c + s * s)) / x.length;
    };
    assert.ok(power(freq) / total > 0.97, `${freq} Hz carries ${(100 * power(freq) / total).toFixed(1)}% of the power`);
  }
});

test("a loop restarts without a step in the oscillator run that the level does not compensate", async () => {
  const doc = score({ defs: { tone: { synth: { osc: "sine", freq: 400, ms: 50 }, loop: true } }, triggers: [{ sample: "tone", bar: 1, beat: 2, length_beats: 2 }] });
  const lengths = await runs(doc);
  const period = oscillatorPeriod(985_248, 7800);
  assert.ok(lengths.filter((n) => Math.abs(n - (period - 22 - 21)) <= 1).length >= 15, "the restarts run 21 cycles less");
});

test("periods keep the low timer bits, stay above the NMI length and use the range of the triangle", () => {
  for (const rate of [2000, 3500, 5000, 7800, 8000]) for (const banked of [false, true]) {
    const period = oscillatorPeriod(985_248, rate, banked);
    assert.equal((period - 21 - (banked ? 12 : 0)) % 8, 7);
    assert.ok(period >= (banked ? 125 : 108));
    assert.ok(oscillatorTop(period) * 256 * (period - 22) < 0x800000);
    assert.ok(oscillatorRest(period) > 1);
  }
});

test("the sample voice cannot also play notes, and the other fields are checked", () => {
  const third = [1, 3].map((id) => ({ id, instrument: "bass", patterns: { a: { length: 1, groove: "A1 - - -" } } }));
  assert.throws(() => parse(score({}, third, { sections: { s: { bars: 1, layers: { v1: "a", v3: "a" } } } })), /voice 3 plays the samples/);
  assert.throws(() => parse(score({ on_voice: 1 })), /second or third voice/);
  assert.throws(() => parse(score({ rate: 900 })), /2000\.\.8000/);
  assert.throws(() => parse(score({ method: "volume", on_voice: 2 })), /belongs to method: oscillator/);
  assert.throws(() => parse(score({ defs: { tone: { synth: { osc: "sine", ms: 9 }, dither: "tpdf" } } })), /dither/);
  assert.ok(compileSidwaveToPrg(parse(score())).digiCyclesPerCall > 0);
});
