// SIDWave 1.8 `samples.method: oscillator`: 8-bit samples through the oscillator of a SID voice. The timing and the
// sound are checked on the cycle-exact engine, which runs the NMI of the compiled file.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg, compileSidwaveToSid } from "../src/sidwaveCompiler.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { createLibsidplayfpEngine } from "../src/engine/libsidplayfp.js";
import { oscillatorNmiCycles, oscillatorPeriod, oscillatorRest, oscillatorTop, runCycles } from "../src/sidwave18/oscillatorDigi.js";
import { packedBytes, packSamples } from "../src/sidwave18/packedSamples.js";
import { parseSidFile } from "../src/sidFile.js";
import { reconstructSid } from "../src/reconstruct/reconstruct.js";
import { findSampleStream, recoverSamples } from "../src/reconstruct/oscillatorSamples.js";
import { judgeReplica } from "../src/replica/replica.js";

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

test("the voices beside the samples play the notes of the machine's own clock", async () => {
  for (const [mode, frequency] of [["PAL", 7493], ["NTSC", 7218]]) {
    const doc = score({}, [1, 2].map((id) => ({ id, instrument: "bass", patterns: { a: { length: 1, groove: "A4 A4 A4 A4" } } })), { mode });
    const { records, count } = await createLibsidplayfpEngine({ emulation: "sidlite" }).trace({ sid: sid(doc), seconds: 1, sampleRate: 8000, clock: mode });
    const highs = new Set();
    for (let i = 0; i < count; i += 1) if (records[4 * i + 1] === 1 && records[4 * i + 2]) highs.add(records[4 * i + 2]);
    assert.deepEqual([...highs], [frequency >> 8], mode);
  }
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
  assert.ok(lengths.filter((n) => Math.abs(n - (period - 22 - 19)) <= 1).length >= 15, "the restarts run 19 cycles less");
});

test("every period leaves room for the NMI and uses the range of the triangle", () => {
  for (const rate of [2000, 3500, 5000, 7800, 7819, 8000]) {
    const period = oscillatorPeriod(985_248, rate);
    assert.ok(period >= oscillatorNmiCycles({ chip: 0, channel: 2, period }) + 8);
    assert.ok(Math.abs(period - 985_248 / rate) <= 1, `${rate} Hz has the period ${period}`);
    assert.ok(oscillatorTop(period) * 256 * (period - 22) < 0x800000);
    assert.ok(oscillatorRest(period) > 1);
  }
});

test("odd and even periods run equally long for every sample", async () => {
  for (const rate of [7000, 7050, 7100, 7819]) {
    const period = oscillatorPeriod(985_248, rate);
    const lengths = await runs(score({ rate }));
    const steady = lengths.filter((n) => Math.abs(n - (period - 22)) <= 1).length;
    assert.ok(steady / lengths.length > 0.995, `period ${period}: ${steady} of ${lengths.length}`);
  }
});

const shared = () => score({ triggers: [{ sample: "tone", bar: 1, beat: 3 }] },
  [1, 3].map((id) => ({ id, instrument: "bass", patterns: { a: { length: 0.5, groove: "A1 A2 C3 E3 - A2 C3 E3" } } })),
  { sections: { s: { bars: 2, layers: { v1: "a", v3: "a" } } } });

test("a voice that plays notes and samples gives the sample the voice from its start to its end", async () => {
  const { records, count, originCycle } = await createLibsidplayfpEngine({ emulation: "sidlite" }).trace({ sid: sid(shared()), seconds: 2.5, sampleRate: 8000 });
  const writes = Array.from({ length: count }, (_, i) => ({ reg: records[4 * i + 1], value: records[4 * i + 2], at: (records[4 * i + 3] - originCycle) / 985_248 })).filter(({ reg }) => reg >= 14 && reg < 21);
  const samples = writes.filter(({ reg, value }) => reg === 18 && value === 0x11).map(({ at }) => at);
  const from = samples[0], to = samples.at(-1);
  // The tone starts on the third beat (0.96 s) and lasts 0.4 s.
  assert.ok(Math.abs(from - 0.96) < 0.05 && Math.abs(to - from - 0.4) < 0.02, `${from} to ${to}`);
  assert.deepEqual([...new Set(writes.filter(({ reg, at }) => reg === 18 && at > from && at < to).map(({ value }) => value))].sort((x, y) => x - y), [0x01, 0x09, 0x11]);
  assert.equal(writes.filter(({ reg, at }) => reg === 20 && at > from && at < to).length, 0);
  // Before and behind it the voice plays its sawtooth notes.
  for (const [a, b] of [[0, from], [to, 2.5]]) assert.ok(writes.some(({ reg, value, at }) => reg === 18 && value === 0x21 && at > a && at < b), `notes between ${a} and ${b}`);
});

test("an audible recovery separates the notes and the samples of one voice", { timeout: 120_000 }, async () => {
  const engine = createLibsidplayfpEngine({ emulation: "sidlite" }), original = sid(shared());
  const { score: recovered } = await reconstructSid(original, { engine, seconds: 4, audible: true });
  const document = YAML.parse(recovered);
  assert.equal(document.samples.on_voice, 3);
  assert.ok(document.voices.some(({ id }) => id === 3));
  const { report } = await judgeReplica({ bytes: original }, { bytes: sid(document) }, { seconds: 3, engine, audioEngine: engine, registersOnly: true });
  assert.equal(report.score, 100, JSON.stringify(report.groups.slice(0, 3)));
});

test("the fields of oscillator samples are checked", () => {
  assert.throws(() => parse(score({ on_voice: 0 })), /on_voice/);
  assert.throws(() => parse(score({ rate: 900 })), /2000\.\.8000/);
  assert.throws(() => parse(score({ method: "volume", on_voice: 2 })), /belongs to method: oscillator/);
  assert.throws(() => parse(score({ defs: { tone: { synth: { osc: "sine", ms: 9 }, dither: "tpdf" } } })), /dither/);
  assert.ok(compileSidwaveToPrg(parse(score())).digiCyclesPerCall > 0);
});

test("a SID file of several songs with samples is refused, because its start routine takes no song number", () => {
  const score = { sidwave: "1.8", tempo: 120, sids: [{ id: "sid1", address: "$D400", model: "8580" }], samples: { rate: 4000, defs: { hit: { synth: { osc: "sine", freq: 300, ms: 60 } } } },
    instruments: { a: { waveform: "saw" } },
    voices: [{ id: 1, instrument: "a", patterns: { a: { length: 1, groove: "C4 E4 G4 C5" } } }, { id: "d1", digi: "sid1", patterns: { d: { length: 1, drums: { kit: { b: "sample:hit" }, steps: "b.b." } } } }],
    songs: [{ name: "one", timeline: [{ bars: 1, layers: { v1: "a", d1: "d" } }] }, { name: "two", timeline: [{ bars: 1, layers: { v1: "a" } }] }] };
  const doc = parseSidwave(JSON.stringify(score));
  const { prg } = compileSidwaveToPrg(doc);
  assert.throws(() => compileSidwaveToSid(doc, prg), /a SID file with samples holds one song/);
});

test("a long sample plays to its end next to the notes at every rate, also when another one cuts it off", { timeout: 120_000 }, async () => {
  // An NMI that comes more than nine cycles late, for example behind the interrupt of the player, must not run into the
  // middle of an instruction: the program would stop. That took up to two seconds of samples to happen.
  const levels = (n) => Buffer.from(Uint8Array.from({ length: n }, (_, i) => 60 + i % 90)).toString("base64");
  for (const rate of [4400, 5000, 5692, 8000]) {
    const doc = score({ rate, defs: { long: { levels: levels(20_000) }, short: { levels: levels(900) } }, triggers: [{ sample: "long", at: [10] }, { sample: "short", at: [120, 125, 131, 138] }] },
      undefined, { timeline: ["s", "s", "s"] });
    const { records, count, originCycle } = await createLibsidplayfpEngine({ emulation: "sidlite" }).trace({ sid: sid(doc), seconds: 4.5, sampleRate: 8000, maxRecords: 2_000_000 });
    const at = [], notes = [];
    for (let i = 0; i < count; i += 1) {
      if (records[4 * i + 1] === 15) at.push((records[4 * i + 3] - originCycle) / 985_248);
      if (records[4 * i + 1] === 4) notes.push((records[4 * i + 3] - originCycle) / 985_248);
    }
    const period = oscillatorPeriod(985_248, rate) / 985_248;
    const long = at.filter((t) => t > 0.35 && t < 2.35).length;
    assert.ok(Math.abs(long - 2 / period) < 0.01 * long, `${long} samples in 2 s at ${rate} Hz`);
    // The last short sample ends the first one, and the notes go on.
    const end = 0.02 * 138 + 900 * period;
    assert.ok(at.filter((t) => t > end + 0.1).length < 5, `${at.at(-1)} s`);
    assert.ok(notes.at(-1) > 4.2);
  }
});

/** The frequency bytes that the sample player gives voice 3, in the order of the writes. */
async function levelsPlayed(doc, seconds = 1.8) {
  const { records, count } = await createLibsidplayfpEngine({ emulation: "sidlite" }).trace({ sid: sid(doc), seconds, sampleRate: 8000 });
  const values = [];
  for (let i = 0; i < count; i += 1) if (records[4 * i + 1] === 15) values.push(records[4 * i + 2]);
  return values;
}
const recording = Array.from({ length: 1201 }, (_, i) => Math.round(100 + 50 * Math.sin(i / 9) + 25 * Math.sin(i / 2.3)));
const base64 = (values) => Buffer.from(values).toString("base64");
const parsedSteps = (doc) => {
  const { samples } = parse(doc);
  return packSamples(samples.defs, oscillatorTop(samples.oscillator.period));
};
/** The values that the steps stand for. */
const unpack = ({ steps, samples }, index = 0) => {
  let level = samples[index].first;
  return [level, ...samples[index].bytes.slice(0, -1).flatMap((byte) => [byte >> 4, byte & 15]).map((step) => (level += steps[step]))];
};

test("bits: 4 plays the steps of a sample at the same distances and halves its size", async () => {
  const doc = (bits) => score({ bits, rate: 6500, defs: { tone: { levels: base64(recording) } } });
  const packed = unpack(parsedSteps(doc(4)));
  const played = await levelsPlayed(doc(4));
  const start = played.findIndex((_, i) => packed.slice(0, 40).every((value, k) => played[i + k] === value));
  assert.ok(start >= 0, "the sample starts with its first values");
  assert.deepEqual(played.slice(start, start + packed.length), packed);
  const error = Math.sqrt(recording.reduce((sum, value, i) => sum + (value - packed[i]) ** 2, 0) / recording.length);
  assert.ok(error < 3, `the values differ by ${error.toFixed(2)} of 256`);
  const lengths = await runs(doc(4)), period = parse(doc(4)).samples.oscillator.period;
  const steady = lengths.filter((n) => Math.abs(n - (period - 22)) <= 1).length;
  assert.ok(steady / lengths.length > 0.995, `${steady} of ${lengths.length} runs are ${period - 22} cycles`);
  const saved = compileSidwaveToPrg(parse(doc(8))).prg.length - compileSidwaveToPrg(parse(doc(4))).prg.length;
  assert.ok(saved > 400, `${saved} bytes less`);
  // Twelve seconds fit below $D000 only in 4 bits.
  const long = (bits) => score({ bits, rate: 6500, defs: { tone: { levels: base64(Array.from({ length: 78_000 }, (_, i) => recording[i % 1201])) } } });
  assert.ok(compileSidwaveBytes(parse(long(4)), { format: "sid" }).bytes.length > 39_000);
  assert.throws(() => compileSidwaveBytes(parse(long(8)), { format: "sid" }), /cannot fit below|past the/);
});

test("a packed loop repeats the same values", async () => {
  const values = recording.slice(0, 401);
  const doc = score({ bits: 4, rate: 6500, defs: { tone: { levels: base64(values), loop: true } }, triggers: [{ sample: "tone", bar: 1, beat: 2, length_beats: 2 }] });
  const packed = unpack(parsedSteps(doc)), played = await levelsPlayed(doc);
  // The first value of a repetition is larger, because the oscillator starts later.
  const rounds = played.flatMap((_, i) => packed.slice(1).every((value, k) => played[i + k] === value) ? [i] : []);
  assert.ok(rounds.length >= 10, `${rounds.length} repetitions`);
  assert.deepEqual([...new Set(rounds.slice(1).map((at, i) => at - rounds[i]))], [packed.length]);
});

test("steps of 4 bits never contain the end mark and stay in range", () => {
  // Sudden falls and rises need the largest steps all the time.
  const values = Uint8Array.from({ length: 900 }, (_, i) => (i >> 4) % 2 ? 1 : 200);
  const packed = packSamples(new Map([["a", { data: Uint8Array.from([...values, 0]) }]]), 210);
  assert.ok(packed.samples[0].bytes.slice(0, -1).every((byte) => byte !== 0));
  assert.equal(packed.samples[0].bytes.length, packedBytes(900));
  assert.ok(unpack(packed).every((value) => value >= 1 && value <= 210));
});

test("bits is checked", () => {
  assert.throws(() => parse(score({ bits: 5 })), /expected 4 or 8/);
  assert.throws(() => parse(score({ bits: 4, method: "volume" })), /bits belongs to method: oscillator/);
});

test("recovered samples of a voice are stored in 4 bits before their rate goes down", () => {
  // Four seconds without a repetition, at 6569 samples per second.
  const period = 150, hz = 985_248, count = Math.round(4 * hz / period);
  let seed = 7, level = 100;
  const values = Uint8Array.from({ length: count }, () => { seed = (seed * 1103515245 + 12345) % 2147483648; return level = Math.max(20, Math.min(180, level + (seed >> 8) % 31 - 15)); });
  const stream = { sid: 0, voice: 2, period, values, cycles: Float64Array.from(values, (_, i) => i * period) };
  const recover = (room) => recoverSamples(stream, hz, hz / 50, (cycle) => cycle * 50 / hz, room);
  const [whole, half, less] = [recover(30_000), recover(15_000), recover(9_000)];
  assert.deepEqual([whole, half, less].map(({ block }) => block.bits), [undefined, 4, 4]);
  assert.deepEqual([whole, half, less].map(({ dropped }) => dropped), [0, 0, 0]);
  assert.equal(half.block.rate, whole.block.rate);
  assert.ok(half.bytes <= 15_000 && less.bytes <= 9_000);
  assert.ok(less.block.rate >= 4000 && less.block.rate < half.block.rate, `${less.block.rate} Hz`);
});

const decode = ({ block }) => Object.fromEntries(Object.entries(block.defs).map(([name, { levels }]) => [name, [...Buffer.from(levels, "base64")]]));

test("a recovered sample ends with what follows it everywhere, not with the start of another sound", () => {
  const period = 151, hz = 985_248, size = Math.round(hz / 50 / period);
  let seed = 5;
  const noise = (blocks) => Array.from({ length: size * blocks }, () => { seed = (seed * 1103515245 + 12345) % 2147483648; return 20 + (seed >> 8) % 160; });
  const pause = Array(size * 4).fill(129), [drum, bell] = [noise(3), noise(3)];
  // The drum is followed by the bell the first time and by a pause the second time.
  const values = Uint8Array.from([...pause, ...drum, ...bell, ...pause, ...drum, ...pause, ...bell, ...pause]);
  const recovered = recoverSamples({ sid: 0, voice: 2, period, values, cycles: Float64Array.from(values, (_, i) => i * period) }, hz, hz / 50, (cycle) => cycle * 50 / hz);
  const sounds = Object.values(decode(recovered)).map((levels) => levels.join());
  const start = drum.slice(8, 60).join(), found = sounds.find((levels) => levels.includes(start));
  assert.ok(found, "the drum is a sample");
  assert.ok(!found.includes(bell.slice(2, 12).join()), "the drum does not go on with the bell");
});

test("samples that are recovered at a lower rate keep their loudness and rest where the player rests", () => {
  const period = 126, hz = 985_248, count = Math.round(3 * hz / period);
  let seed = 3;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >> 8) % 7 - 3; };
  // A tone of 300 Hz between pauses at 123.
  const values = Uint8Array.from({ length: count }, (_, i) => i % 7800 < 1500 ? 123 : Math.round(123 + 60 * Math.sin(2 * Math.PI * 300 * i * period / hz)) + random());
  const stream = { sid: 0, voice: 2, period, values, cycles: Float64Array.from(values, (_, i) => i * period) };
  const recovered = recoverSamples(stream, hz, hz / 50, (cycle) => cycle * 50 / hz, 7000);
  const played = oscillatorPeriod(hz, recovered.block.rate, recovered.block.bits === 4), levels = Object.values(decode(recovered)).flat();
  assert.ok(played > 160, `${played} cycles per sample`);
  // The output is the value times the cycles that the oscillator runs.
  const swing = (Math.max(...levels) - Math.min(...levels)) * runCycles(played), original = 126 * runCycles(period);
  assert.ok(Math.abs(swing / original - 1) < 0.12, `${swing} and ${original}`);
  const middle = levels.reduce((sum, value) => sum + value, 0) / levels.length;
  assert.ok(Math.abs(middle - oscillatorRest(played)) < 4, `${middle} and ${oscillatorRest(played)}`);
});

// At 6000 samples per second the values become smaller; at a rate close to the one of the tune the range is a step too wide.
for (const maxRate of [6000, 7800]) test(`samples of a tune that rests at the end of its range are not cut off at ${maxRate} per second`, () => {
  const period = 126, hz = 985_248, count = Math.round(3 * hz / period);
  // A tone over the whole range between pauses at 0, which is the most frequent value.
  const values = Uint8Array.from({ length: count }, (_, i) => i % 7800 < 3000 ? 0 : Math.round(127.5 + 127.5 * Math.sin(2 * Math.PI * 317 * i * period / hz)));
  const stream = { sid: 0, voice: 2, period, values, cycles: Float64Array.from(values, (_, i) => i * period) };
  const recovered = recoverSamples(stream, hz, hz / 50, (cycle) => cycle * 50 / hz, undefined, maxRate);
  const played = oscillatorPeriod(hz, recovered.block.rate), levels = Object.values(decode(recovered)).flat(), top = Math.max(...levels);
  // A tone reaches its highest value in few of its samples.
  const cut = levels.filter((value) => value === top).length / levels.length;
  assert.ok(cut < 0.05, `${(100 * cut).toFixed(1)} % of the values are the highest one`);
  const swing = (top - Math.min(...levels)) * runCycles(played), original = 255 * runCycles(period);
  assert.ok(Math.abs(swing / original - 1) < 0.05, `${swing} and ${original}`);
});

test("the time of the samples counts only in the calls in which a sample can play", () => {
  // At 69 calls per second and with two SIDs the interrupt of the samples leaves too little time for the notes of the first bar, which has no
  // sample when the trigger is in the third one.
  const rich = (waveform) => ({ waveform, adsr: [0, 6, 9, 2], hard_restart: { frames: 2 }, pulsetable: { steps: [{ set: 700, calls: 1 }, { add: 9, calls: 100 }], loop: 1 },
    wavetable: [{ wave: "noise", note: "C6", calls: 1 }, { wave: "pulse", calls: 2 }, { wave: "saw", note: "+12", calls: 3 }], loop: 1 });
  const all = (pattern) => Object.fromEntries([1, 2, 4, 5, 6].map((id) => [`v${id}`, pattern]));
  const at = (bar) => score({ triggers: [{ sample: "tone", bar, beat: 2 }] },
    [1, 2, 4, 5, 6].map((id) => ({ id, instrument: "a", patterns: { long: { length: 1, groove: "C4" }, busy: { length: 0.25, groove: "C4@b E4@a G4@b C5@a C4@b E4@a G4@b C5@a C4@b E4@a G4@b C5@a C4@b E4@a G4@b C5@a" } } })),
    { call_rate: 69, sids: [{ id: "sid1", address: "$D400", model: "8580" }, { id: "sid2", address: "$D420", model: "8580" }], instruments: { a: rich("saw"), b: rich("pulse") }, sections: undefined, timeline: [{ bars: 1, layers: all("busy") }, { bars: 3, layers: all("long") }] });
  assert.throws(() => sid(at(1)), /\$\.cpu: the player needs up to/);
  assert.ok(sid(at(3)).length > 1000);
});

test("samples of a voice whose rate changes are found and brought to one rate", () => {
  // The tune plays a sound of 0.8 s at 126 cycles per sample, then at 152, and again at 126. Every fifth interrupt comes late.
  const hz = 985_248, writes = [], sound = (i) => Math.round(120 + 70 * Math.sin(2 * Math.PI * i / 26) + 30 * Math.sin(2 * Math.PI * i / 7.3));
  let cycle = 10_000;
  for (const period of [126, 152, 126]) for (let i = 0; i < 6000; i += 1, cycle += period) writes.push(0, 1, sound(i), cycle + (i % 5 ? 0 : 15));
  const stream = findSampleStream({ records: Float64Array.from(writes), count: writes.length / 4, clock: "PAL", originCycle: 0, horizonCycles: cycle }, hz);
  assert.ok(Math.abs(stream.period - 126) < 1, `${stream.period} cycles`);
  assert.ok(Math.abs(stream.values.length * stream.period / (cycle - 10_000) - 1) < 0.01, `${stream.values.length} samples`);
  // The first and the last sound have the same values. The one in between is slower, so it has a longer wave in the stream.
  assert.ok(stream.values.slice(0, 6010).join().includes(stream.values.slice(-5500, -20).join()), "the sound comes back with the same values");
  const crossings = (values) => values.filter((value, i) => i && value >= 120 && values[i - 1] < 120).length / values.length;
  assert.ok(Math.abs(crossings([...stream.values.slice(6500, 12500)]) / crossings([...stream.values.slice(0, 6000)]) - 126 / 152) < 0.06);
});

test("two rates of a voice that are close together keep the length and the pitch of their sounds", () => {
  // A tune with four rates. 141 and 150 cycles per sample were once both played at 144, which moved the end of a long sound by a tenth of a second.
  const hz = 985_248, writes = [], ends = [], sound = (i) => Math.round(120 + 90 * Math.sin(2 * Math.PI * i / 26));
  let cycle = 10_000;
  for (const [period, count] of [[126, 16_000], [95, 8000], [141, 7000], [150, 7000]]) {
    for (let i = 0; i < count; i += 1, cycle += period) writes.push(0, 1, sound(i), cycle);
    ends.push(cycle);
    cycle += 30_000;
  }
  const { values, cycles } = findSampleStream({ records: Float64Array.from(writes), count: writes.length / 4, clock: "PAL", originCycle: 0, horizonCycles: cycle }, hz);
  const moving = [...values].flatMap((value, i) => i && value !== values[i - 1] ? [cycles[i]] : []);
  for (const [i, end] of ends.entries()) {
    const last = moving.filter((at) => at < end + 15_000).at(-1);
    assert.ok(Math.abs(last - end) < 2000, `sound ${i + 1} ends ${Math.round((last - end) / hz * 1000)} ms off`);
  }
});

test("a tune with more sounds than a score can define loses its shortest ones", () => {
  // 300 different sounds with pauses between them, at 4926 samples per second; the 45 shortest last one call, the others two.
  const period = 200, hz = 985_248, size = Math.round(hz / 50 / period);
  let seed = 11;
  const noise = (blocks) => Array.from({ length: size * blocks }, () => { seed = (seed * 1103515245 + 12345) % 2147483648; return 20 + (seed >> 8) % 160; });
  const pause = Array(size * 3).fill(129), sounds = Array.from({ length: 300 }, (_, i) => noise(i % 20 < 3 ? 1 : 2));
  const values = Uint8Array.from([...pause, ...sounds.flatMap((sound) => [...sound, ...pause])]);
  const recovered = recoverSamples({ sid: 0, voice: 2, period, values, cycles: Float64Array.from(values, (_, i) => i * period) }, hz, size * period, (cycle) => cycle / (size * period), 200_000);
  assert.equal(Object.keys(recovered.block.defs).length, 255);
  // The 45 sounds of one call are reported as left out, and no trigger names a sample that is not there.
  assert.ok(Math.abs(recovered.dropped - 45 * size * period / hz) < 0.01, `${recovered.dropped} s`);
  assert.ok(recovered.block.triggers.every(({ sample }) => recovered.block.defs[sample]));
});

test("samples that the envelope of their voice turns down are recovered with that level", () => {
  // The same sound four times: at sustain 15, at sustain 9 after a fast decay, at sustain 9 during a slow decay, and at sustain 3.
  const hz = 985_248, period = 126, sound = (i) => Math.round(128 + 90 * Math.sin(2 * Math.PI * i / 26)), writes = [], from = [];
  let cycle = 10_000;
  for (const [ad, sr] of [[0x00, 0xf0], [0x00, 0x90], [0x0f, 0x90], [0x00, 0x30]]) {
    writes.push(0, 5, ad, cycle - 60, 0, 6, sr, cycle - 50);
    from.push(cycle);
    for (let i = 0; i < 6000; i += 1, cycle += period) writes.push(0, 1, sound(i), cycle);
  }
  const { values, cycles } = findSampleStream({ records: Float64Array.from(writes), count: writes.length / 4, clock: "PAL", originCycle: 0, horizonCycles: cycle }, hz);
  const range = (start) => { const part = [...values].filter((_, i) => cycles[i] >= start + 1000 && cycles[i] < start + 700_000); return Math.max(...part) - Math.min(...part); };
  const [full, low, slow, faint] = from.map(range);
  assert.ok(Math.abs(low / full - 9 / 15) < 0.02, `${low} of ${full}`);
  assert.equal(slow, full);
  assert.ok(Math.abs(faint / full - 3 / 15) < 0.02, `${faint} of ${full}`);
});
