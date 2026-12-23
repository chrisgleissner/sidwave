// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: samples in the volume register next to a register table that sets $D418, and their recovery from a tune.
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { findSampleStream, recoverSamples } from "../src/reconstruct/oscillatorSamples.js";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { reconstructSid } from "../src/reconstruct/reconstruct.js";
import { judgeReplica } from "../src/replica/replica.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const bytesOf = (score) => new Uint8Array(compileSidwaveBytes(parseSidwave(typeof score === "string" ? score : YAML.stringify(score)), { format: "sid", loop: true }).bytes);

/** The writes to $D418 of each SID as `{ sid, value, seconds }`. */
async function volumeWrites(score, seconds) {
  const { records, count, originCycle } = await sharedEngine().trace({ sid: bytesOf(score), seconds, sampleRate: 8000, maxRecords: 2_000_000 });
  const list = [];
  for (let i = 0; i < count; i++) if (records[4 * i + 1] === 24) list.push({ sid: records[4 * i], value: records[4 * i + 2], seconds: (records[4 * i + 3] - originCycle) / 985_248 });
  const first = Math.min(...list.map((write) => write.sid));
  return list.map((write) => ({ ...write, sid: write.sid - first }));
}

// 160 samples that alternate between 2 and 13, played as a loop.
const SQUARE = Buffer.from(Array.from({ length: 80 }, (_, i) => (i >> 2) % 2 ? 0xdd : 0x22)).toString("base64");
const table = { steps: [{ d418: 0x1f, calls: 30 }, { d418: 0x4f, calls: 30 }], loop: 0 };
const score = (sidwave, sids, samples = {}) => ({
  sidwave, title: "Samples", tempo: 150, player: { soft_start: false }, sids,
  instruments: { a: { waveform: "saw", adsr: [0, 9, 9, 3] } },
  voices: [{ id: 1, instrument: "a", patterns: { a: { length: 1, groove: "C3 E3 G3 C4" } } }],
  samples: { rate: 4000, defs: { tone: { b64: SQUARE, loop: true } }, triggers: [{ sample: "tone", bar: 1, beat: 1, length_beats: 7 }], ...samples },
  timeline: [{ bars: 2, layers: { v1: "a" } }],
});

test("samples in the volume register take the filter mode of a register table", async () => {
  const one = [{ id: "main", address: "$D400", model: "8580", global_table: table }];
  const writes = (await volumeWrites(score("1.8", one), 2.4)).filter(({ seconds }) => seconds > 0.2);
  assert.ok(writes.length > 8000, `${writes.length} writes: the samples play`);
  // While the samples play, only their values reach the low bits; the table's full volume would click.
  assert.deepEqual([...new Set(writes.map(({ value }) => value & 15))].sort((a, b) => a - b), [2, 13]);
  const modes = writes.map(({ value }) => value >> 4);
  assert.deepEqual([...new Set(modes)].sort(), [1, 4]);
  // The mode changes every 30 calls and at no other time.
  const changes = writes.filter((_, i) => i && modes[i] !== modes[i - 1]).map(({ seconds }) => seconds);
  assert.ok(changes.length >= 3);
  changes.slice(1).forEach((at, i) => assert.ok(Math.abs(at - changes[i] - 0.6) < 0.03, `${at - changes[i]} s between two changes`));
});

test("only the SID with the table follows it", async () => {
  const two = [{ id: "main", address: "$D400", model: "8580", global_table: table }, { id: "right", address: "$D420", model: "8580", volume: 9 }];
  const writes = (await volumeWrites(score("1.8", two, { triggers: [{ sample: "tone", sid: "right", bar: 1, beat: 1, length_beats: 7 }] }), 2.4)).filter(({ seconds }) => seconds > 0.2);
  assert.deepEqual([...new Set(writes.filter(({ sid }) => sid === 0).map(({ value }) => value))].sort((a, b) => a - b), [0x1f, 0x4f]);
  assert.deepEqual([...new Set(writes.filter(({ sid }) => sid === 1).map(({ value }) => value))].sort((a, b) => a - b), [2, 13]);
});

test("1.7 refuses a table that sets d418 next to samples", () => {
  const { sids: _, ...rest } = score("1.7", []);
  assert.throws(() => bytesOf({ ...rest, global_table: table }), /a table that sets d418 cannot be combined with samples/);
});

/** Recovers the tune of a score and compares both; the samples of the recovery are in `samples`. */
async function recovered(original) {
  const engine = sharedEngine(), bytes = bytesOf(original);
  const result = await reconstructSid(bytes, { engine, seconds: 5, audible: true });
  const { report } = await judgeReplica({ bytes }, { bytes: bytesOf(result.score) }, { seconds: 4, engine, audioEngine: engine, registersOnly: true });
  return { samples: YAML.parse(result.score).samples, report };
}
const HIT = { synth: { osc: "sine", freq: 300, ms: 180 } };

test("an audible reconstruction gets samples of the volume register back next to the notes", { timeout: 120_000 }, async () => {
  const tune = score("1.8", [{ id: "main", address: "$D400", model: "8580", volume: 15 }], { rate: 5000, defs: { hit: HIT }, triggers: [{ sample: "hit", at_beat: [1, 4, 6] }] });
  const { samples, report } = await recovered(tune);
  assert.equal(samples.method, "volume_fast");
  assert.ok(Math.abs(samples.rate - 5000) < 60, `${samples.rate} Hz`);
  // The sound that plays three times is stored once.
  assert.ok(samples.triggers.some(({ at }) => at.length >= 3), JSON.stringify(samples.triggers));
  assert.ok(report.score >= 97, `${report.score} ${JSON.stringify(report.groups.slice(0, 3))}`);
});

test("an audible reconstruction of a tune of samples alone keeps their start", { timeout: 120_000 }, async () => {
  const { report } = await recovered({ sidwave: "1.8", title: "Samples alone", tempo: 120, voices: [],
    samples: { rate: 5000, defs: { hit: HIT }, triggers: [{ sample: "hit", at_beat: [2, 3, 5, 6] }] }, timeline: [{ bars: 2 }] });
  assert.ok(report.score >= 95, `${report.score} ${JSON.stringify(report.groups.slice(0, 3))}`);
});

// ---- method: volume_fast ----

/** Nibbles 1..15 in an order without a pattern that a wrong nibble order would keep. */
const NIBBLES = Array.from({ length: 700 }, (_, i) => 1 + (i * i + 3 * i) % 15);
const packed = (nibbles) => Buffer.from(Array.from({ length: nibbles.length / 2 }, (_, i) => nibbles[2 * i] << 4 | nibbles[2 * i + 1])).toString("base64");
const fast = (samples, extra = {}) => ({ ...score("1.8", [{ id: "main", address: "$D400", model: "8580", volume: 15 }], { method: "volume_fast", rate: 7500, ...samples }), ...extra });

test("volume_fast plays every nibble in order and gives the volume back", async () => {
  const writes = (await volumeWrites(fast({ defs: { a: { b64: packed(NIBBLES) } }, triggers: [{ sample: "a", bar: 1, beat: 2 }] }), 1.2)).filter(({ seconds }) => seconds > 0.38 && seconds < 0.6);
  const from = writes.findIndex(({ value }, i) => value !== 15 && NIBBLES.slice(0, 20).every((nibble, k) => writes[i + k]?.value === nibble)) ;
  assert.ok(from >= 0, `the sample starts: ${writes.slice(0, 12).map(({ value }) => value)}`);
  assert.deepEqual(writes.slice(from, from + 700).map(({ value }) => value), NIBBLES);
  assert.ok(writes.slice(from + 700).every(({ value }) => value === 15));
  const seconds = writes[from + 699].seconds - writes[from].seconds;
  assert.ok(Math.abs(seconds - 699 * 131 / 985_248) < 0.0001, `${seconds} s for 699 samples`);
});

test("volume_fast repeats a loop until its end, and a sample can follow another one at once", async () => {
  const loop = packed([3, 9, 12, 6]);
  const looped = await volumeWrites(fast({ defs: { l: { b64: loop, loop: true } }, triggers: [{ sample: "l", bar: 1, beat: 1, length_beats: 2 }] }), 1.6);
  const values = looped.filter(({ seconds }) => seconds > 0.2 && seconds < 0.7).map(({ value }) => value);
  const start = values.indexOf(3);
  assert.ok(values.length > 3000);
  assert.ok(values.slice(start).every((value, i) => value === [3, 9, 12, 6][i % 4]));
  assert.ok(looped.filter(({ seconds }) => seconds > 1).every(({ value }) => value === 15));
  // Two sounds of 40 player calls each, the second one directly behind the first.
  const long = (value) => packed(Array.from({ length: 6200 }, (_, i) => i % 2 ? value : value + 1));
  const chained = await volumeWrites(fast({ defs: { x: { b64: long(2) }, y: { b64: long(8) } }, triggers: [{ sample: "x", at: [10] }, { sample: "y", at: [50] }] }), 1.9);
  const sounding = chained.filter(({ seconds }) => seconds > 0.4 && seconds < 1.6);
  const change = sounding.findIndex(({ value }) => value >= 8);
  assert.ok(change > 1000);
  assert.ok(sounding.slice(0, change).every(({ value }) => value === 2 || value === 3));
  assert.ok(sounding.slice(change).every(({ value }) => value === 8 || value === 9));
  assert.ok(sounding[change].seconds - sounding[change - 1].seconds < 0.0002);
});

test("volume_fast leaves time for three moving voices at 7500 Hz", async () => {
  const lead = { waveform: "pulse", adsr: [0, 4, 9, 3], wavetable: [0, 4, 7, 12].map((n) => ({ wave: "pulse", note: `+${n}`, frames: 1 })), loop: 0, pulsetable: { steps: [{ set: 900, frames: 1 }, { add: 30, frames: 60 }], loop: 1 } };
  const tune = (method) => ({ ...fast({ method, defs: { l: { b64: packed(NIBBLES), loop: true } }, triggers: [{ sample: "l", bar: 1, beat: 1, length_beats: 8 }] }), instruments: { a: lead },
    voices: [1, 2, 3].map((id) => ({ id, instrument: "a", patterns: { a: { length: 0.5, groove: "C3 E3 G3 C4 E4 C4 G3 E3" } } })), timeline: [{ bars: 2, layers: { v1: "a", v2: "a", v3: "a" } }] });
  // The usual method does not fit at 1 MHz.
  assert.throws(() => bytesOf(tune("volume")), /cycles per (call|NMI)/);
  const { records, count } = await sharedEngine().trace({ sid: bytesOf(tune("volume_fast")), seconds: 3, sampleRate: 8000, maxRecords: 2_000_000 });
  const gates = [];
  for (let i = 0, gate = 0; i < count; i++) if (records[4 * i + 1] === 4) { const on = records[4 * i + 2] & 1; if (on && !gate) gates.push(records[4 * i + 3] / 985_248); gate = on; }
  // A note lasts half a beat of 0.4 s; the player calls keep their time.
  gates.slice(1).forEach((at, i) => assert.ok(Math.abs(at - gates[i] - 0.2) < 0.021, `${at - gates[i]} s between notes`));
  assert.ok(Math.abs(gates.at(-1) - gates[0] - 0.2 * (gates.length - 1)) < 0.021);
  assert.ok(gates.length >= 13);
});

test("volume_fast refuses what it cannot play", () => {
  const one = { defs: { a: { b64: packed(NIBBLES) } } };
  assert.throws(() => bytesOf(fast({ ...one, rate: 3000, triggers: [{ sample: "a", at: [1] }] })), /needs a rate of 4000 to 10000 Hz/);
  assert.throws(() => bytesOf(fast({ ...one, triggers: [{ sample: "a", at: [1], pitch: 3 }] })), /takes no pitch/);
  const sids = [{ id: "l", address: "$D400", model: "8580" }, { id: "r", address: "$D420", model: "8580" }];
  assert.throws(() => bytesOf({ ...fast({ ...one, triggers: [{ sample: "a", sid: "l", at: [1] }, { sample: "a", sid: "r", at: [90] }] }), sids }), /plays samples on one SID/);
  assert.throws(() => bytesOf(fast({ ...one, method: "volume", rate: 9000, triggers: [{ sample: "a", at: [1] }] })), /rate/);
});

test("volume_fast starts samples at its highest rate while another one plays and right after one has ended", async () => {
  // One call has 200 samples at 10 kHz. The second sample cuts the first one off; the others follow an end at every distance.
  const samples = { rate: 10_000, defs: { x: { b64: packed(Array.from({ length: 6000 }, (_, i) => 2 + i % 2)) }, y: { b64: packed(Array.from({ length: 198 }, (_, i) => 8 + i % 2)) } },
    triggers: [{ sample: "x", at: [10] }, { sample: "y", at: Array.from({ length: 40 }, (_, i) => 20 + i) }] };
  const values = (await volumeWrites(fast(samples), 1.6)).filter(({ seconds }) => seconds > 0.2);
  assert.ok(values.filter(({ value }) => value === 2 || value === 3).length > 1800);
  // Each of the 40 starts plays its sample; one that is due at the start of the next may be cut off.
  const heard = values.filter(({ value }) => value === 8 || value === 9).length;
  assert.ok(heard > 40 * 196, `${heard} of ${40 * 198}`);
  assert.ok(values.filter(({ seconds }) => seconds > 1.4).every(({ value }) => value === 15));
});

/** The trace of a tune that writes `value(i)` to the volume register at the cycles `at`. */
const volumeTrace = (at, value) => ({ records: Float64Array.from(at.flatMap((cycle, i) => [0, 24, value(i) | 0x10, cycle])), count: at.length, originCycle: 0, horizonCycles: at.at(-1) + 1000 });
const HZ = 985_248;
const nibblesOf = (block, name) => [...Buffer.from(block.defs[name].b64, "base64")].flatMap((byte) => [byte >> 4, byte & 15]);

test("a tune that changes its sample rate is recovered at its highest rate, with the length and pitch of each part", () => {
  // One second at 125 cycles and one at 250, both with a wave of 16 samples.
  const at = []; let cycle = 5000;
  for (const [distance, n] of [[125, 7882], [250, 3941]]) for (let i = 0; i < n; i += 1) at.push(cycle += distance);
  const stream = findSampleStream(volumeTrace(at, (i) => i % 16 < 8 ? 3 : 12), HZ);
  assert.ok(Math.abs(stream.period - 125) < 0.5, `${stream.period}`);
  assert.ok(Math.abs(stream.values.length - 2 * 7882) < 20, `${stream.values.length} samples for two seconds`);
  const changes = (from, to) => { let n = 0; for (let i = from + 1; i < to; i += 1) if (stream.values[i] !== stream.values[i - 1]) n += 1; return n; };
  assert.ok(Math.abs(changes(1000, 5000) - 500) <= 2);
  assert.ok(Math.abs(changes(9000, 13_000) - 250) <= 2);
  stream.cycles.forEach((c, i) => { if (i) assert.ok(c - stream.cycles[i - 1] < 260); });
});

test("samples that do not fit play at a lower rate before parts are left out", () => {
  // Eight seconds without a repetition need 32 KB at 8 kHz.
  let seed = 7;
  const at = Array.from({ length: 64_000 }, (_, i) => 1000 + i * 123);
  const values = at.map((_, i) => { if (i % 40 === 0) seed = (seed * 1103515245 + 12345) % 2147483648; return 1 + (seed >> 8) % 14; });
  const stream = findSampleStream(volumeTrace(at, (i) => values[i]), HZ);
  const call = HZ / 50, recover = (room) => recoverSamples(stream, HZ, call, (cycle) => (cycle - at[0]) / call, room);
  const [whole, half, little] = [recover(40_000), recover(20_000), recover(8_000)];
  assert.equal(whole.block.rate, 8010);
  assert.equal(whole.dropped, 0);
  assert.equal(half.dropped, 0);
  assert.ok(half.block.rate > 4500 && half.block.rate < 5200, `${half.block.rate}`);
  assert.ok(half.bytes <= 20_000);
  assert.equal(little.block.rate, 4000);
  assert.ok(little.dropped > 3 && little.bytes <= 8_000);
  // The lower rate keeps the length of each piece.
  const seconds = ({ block }) => Object.keys(block.defs).reduce((sum, name) => sum + nibblesOf(block, name).length / block.rate, 0);
  assert.ok(Math.abs(seconds(whole) - seconds(half)) < 0.05, `${seconds(whole)} s and ${seconds(half)} s`);
});

test("a pause in which the tune repeats one volume rests at that volume", () => {
  // Half a second of 9 between two samples that end on 9; the interrupt keeps writing.
  const at = Array.from({ length: 12_000 }, (_, i) => 1000 + i * 125);
  const stream = findSampleStream(volumeTrace(at, (i) => i % 6000 < 2000 ? (i % 16 < 8 ? 3 : 12) : 9), HZ);
  assert.equal(stream.rest, 9);
});

test("short samples between the volume writes of the player are found", () => {
  // One write per frame, and every tenth frame a sample of 150 values.
  const at = [], values = [];
  for (let frame = 0; frame < 250; frame += 1) {
    at.push(1000 + frame * 19_656); values.push(8);
    if (frame % 10 === 0) for (let i = 0; i < 150; i += 1) { at.push(1000 + frame * 19_656 + 200 * (i + 1)); values.push(i % 8 < 4 ? 2 : 13); }
  }
  assert.equal(findSampleStream(volumeTrace(at, (i) => values[i]), HZ)?.sid, 0);
});

test("silence in a fast sample stays silence", async () => {
  // Pairs of 0, which would end the sample, and every other pair except 7 7.
  const data = Buffer.from([...Array(40).fill(0), ...Array.from({ length: 16 }, (_, i) => i === 7 ? 0x78 : i * 17), ...Array(40).fill(0)]);
  const text = { ...score("1.8", undefined, { method: "volume_fast", rate: 6000, defs: { s: { b64: data.toString("base64") } }, triggers: [{ sample: "s", bar: 1, beat: 2 }] }) };
  const writes = await volumeWrites(YAML.stringify(text), 1);
  const from = writes.findIndex(({ value }, i) => (value & 15) === 0 && writes[i + 60] && writes.slice(i, i + 60).every((write) => (write.value & 15) === 0));
  assert.ok(from >= 0, "the first part of the sample is held at 0");
});

test("recovered samples keep their length at a lower rate", () => {
  const at = Array.from({ length: 8000 }, (_, i) => 1000 + i * 100);
  const stream = findSampleStream(volumeTrace(at, (i) => (i * 7 + (i >> 4) * 3) % 16), HZ);
  const recovered = (maxRate) => recoverSamples(stream, HZ, HZ / 50, (cycle) => cycle * 50 / HZ, undefined, maxRate).block;
  const seconds = ({ rate, defs, triggers }) => triggers.reduce((sum, { sample, at: calls }) => sum + calls.length * 2 * Buffer.from(defs[sample].b64, "base64").length / rate, 0);
  const [full, slow] = [recovered(), recovered(5000)];
  assert.ok(full.rate > 9000);
  assert.equal(slow.rate, 5000);
  assert.ok(Math.abs(seconds(full) - seconds(slow)) < 0.01, `${seconds(full)} and ${seconds(slow)} s`);
});

test("fast samples that contain silence keep their values next to a table that sets the volume register", async () => {
  // Zeros in pairs, so that the data is stored with a constant exclusive-ored into it.
  const data = Buffer.from(Array.from({ length: 80 }, (_, i) => (i >> 2) % 2 ? 0xdd : 0x00)).toString("base64");
  const one = [{ id: "main", address: "$D400", model: "8580", global_table: table }];
  const writes = (await volumeWrites(score("1.8", one, { method: "volume_fast", rate: 6000, defs: { tone: { b64: data, loop: true } } }), 2)).filter(({ seconds }) => seconds > 0.2);
  assert.ok(writes.length > 8000, `${writes.length} writes`);
  assert.deepEqual([...new Set(writes.map(({ value }) => value & 15))].sort((a, b) => a - b), [0, 13]);
});

/** The samples of a definition, one value per nibble. */
const levelsOf = (block, name) => [...Buffer.from(block.defs[name].b64, "base64")].flatMap((byte) => [byte >> 4, byte & 15]);

/** A stream of one value every 100 cycles with the pauses of a tune whose volume is 9. */
const streamOf = (values, rest = 9) => ({ sid: 0, period: 100, rest, values: Uint8Array.from(values), cycles: Float64Array.from(values, (_, i) => i * 100) });
const noise = (n, seed) => Array.from({ length: n }, (_, i) => (i * 7 + (i >> 3) * seed) % 16);
const CALL = HZ / 50;

test("a value that a sample holds stays until the volume of the pauses returns", () => {
  const size = Math.round(CALL / 100);
  for (const blocks of [4, 1]) {
    const { block } = recoverSamples(streamOf([...Array(size * 4).fill(9), ...noise(size * 2, 3), ...Array(size * blocks).fill(7), ...Array(size * 6).fill(9)]), HZ, CALL, (cycle) => cycle / CALL);
    const played = block.triggers.reduce((sum, { sample, at }) => sum + at.length * levelsOf(block, sample).filter((value) => value === 7).length, 0);
    assert.ok(played >= size * 0.97 * blocks * block.rate * 100 / HZ, `${played} samples of 7`);
  }
});

test("a recovered sample starts where most of its starts lie within a call", () => {
  const size = Math.round(CALL / 100), hit = noise(size, 5), values = Array(size * 60).fill(9);
  // The first start lies half a call later than the others.
  [4.5, 10, 16, 22, 28, 34, 40].forEach((call) => values.splice(Math.round(call * size), size, ...hit));
  const { block } = recoverSamples(streamOf(values), HZ, CALL, (cycle) => cycle / CALL);
  assert.equal(block.triggers.length, 1);
  assert.deepEqual(block.triggers[0].at.slice(1), [10, 16, 22, 28, 34, 40]);
  assert.notEqual(levelsOf(block, block.triggers[0].sample)[1], 9);
});

test("the last value before a pause survives a change of the rate", () => {
  // Two seconds at one rate, then sounds at 1.7 times that rate that end on 9.
  const at = [], values = [];
  let cycle = 1000;
  for (let i = 0; i < 16_000; i += 1) { at.push(cycle); values.push((i * 7) % 16); cycle += 125; }
  const ends = [];
  for (let sound = 0; sound < 5; sound += 1) {
    cycle += 60_000;
    for (let i = 0; i < 1000 + sound; i += 1) { at.push(cycle); values.push(i === 999 + sound ? 9 : i % 8); cycle += 73; }
    ends.push(cycle);
  }
  const stream = findSampleStream(volumeTrace(at, (i) => values[i]), HZ);
  for (const end of ends.slice(0, -1)) {
    const k = stream.cycles.findIndex((x) => x > end + 20_000);
    assert.equal(stream.values[k], 9);
  }
});

test("a recovered sample that goes on with another one starts where the score ends that one", () => {
  const size = Math.round(CALL / 100), hit = noise(size, 5), tail = noise(size, 9), values = Array(size * 60).fill(9);
  // The hit alone starts with a call. Three more start four tenths of a call later and go on with the tail.
  [4, 8, 12, 16, 20].forEach((call) => values.splice(Math.round((call + 0.05) * size), size, ...hit));
  [28.4, 34.4, 40.4].forEach((call) => values.splice(Math.round(call * size), 2 * size, ...hit, ...tail));
  const { block } = recoverSamples(streamOf(values), HZ, CALL, (cycle) => cycle / CALL);
  assert.deepEqual(block.triggers.map(({ at }) => at), [[4, 8, 12, 16, 20, 28, 34, 40], [29, 35, 41]]);
  // The tail does not start with the end of the hit once more.
  const start = Array.from(tail.slice(0, 40));
  assert.ok(levelsOf(block, block.triggers[1].sample).join().slice(0, 200).includes(start.join().slice(0, 60)), "the tail starts within the first samples");
});

test("two tunes with samples and a few silent notes are compared at the place where their samples fall together", { timeout: 120_000 }, async () => {
  const engine = sharedEngine();
  // The notes have no level. In the second tune they come half a beat later against the samples.
  const tune = (rest) => bytesOf({ sidwave: "1.8", title: "Few notes", tempo: 150, player: { soft_start: false },
    instruments: { a: { waveform: "pulse", adsr: [0, 0, 0, 0] } }, voices: [{ id: 1, instrument: "a", patterns: { a: { length: 0.5, groove: `- ${rest}C4 C4 C4 - -${rest ? "" : " -"} -` } } }],
    samples: { method: "volume_fast", rate: 5000, defs: { hit: { b64: packed(NIBBLES) } }, triggers: [{ sample: "hit", at_beat: [0, 0.5, 1.25, 2] }] }, timeline: [{ bars: 1, layers: { v1: "a" } }] });
  const { report } = await judgeReplica({ bytes: tune("") }, { bytes: tune("- ") }, { seconds: 1.5, engine, audioEngine: engine, registersOnly: true });
  assert.ok(Math.abs(report.lag) < 0.01 && report.score === 100, `${report.lag} s, ${report.score} ${JSON.stringify(report.groups[0])}`);
});

const TWO_SIDS = [{ id: "left", address: "$D400" }, { id: "right", address: "$D420" }];
const twoSids = (samples) => bytesOf({ sidwave: "1.8", title: "Two SIDs", tempo: 150, player: { soft_start: false }, sids: TWO_SIDS,
  instruments: { a: { waveform: "pulse", adsr: [0, 6, 9, 2] } }, voices: [{ id: 1, instrument: "a", patterns: { a: { length: 0.5, groove: "E3 E3 G3 E3 D3 D3 B2 D3" } } }],
  samples: { rate: 4000, defs: { hit: { b64: packed(NIBBLES) } }, ...samples }, timeline: [{ bars: 1, layers: { v1: "a" } }] });

test("samples of the second SID are recovered on the second SID", { timeout: 240_000 }, async () => {
  const engine = sharedEngine();
  for (const [sid, own] of [["left", undefined], ["right", "sid2"]]) {
    const bytes = twoSids({ method: "volume_fast", triggers: [{ sample: "hit", sid, at_beat: [0, 0.5, 1.25, 2] }] });
    const { score, report } = await reconstructSid(bytes, { engine, seconds: 5, audible: true });
    assert.deepEqual([...new Set(YAML.parse(score).samples.triggers.map((trigger) => trigger.sid))], [own]);
    assert.deepEqual(report.unsupported.filter(({ kind }) => kind === "samples"), []);
    const replica = await judgeReplica({ bytes }, { bytes: bytesOf(YAML.parse(score)) }, { seconds: 3, engine, audioEngine: engine, registersOnly: true });
    assert.equal(replica.report.score, 100, `${sid}: ${JSON.stringify(replica.report.groups[0])}`);
  }
});

test("the report names samples of another SID that a score leaves out", { timeout: 120_000 }, async () => {
  const bytes = twoSids({ rate: 2500, defs: { hit: { b64: packed(Array.from({ length: 1000 }, (_, i) => NIBBLES[i % NIBBLES.length])) } }, triggers: [{ sample: "hit", sid: "left", at_beat: [0, 2] }, { sample: "hit", sid: "right", at_beat: [1, 3] }] });
  const { score, report } = await reconstructSid(bytes, { engine: sharedEngine(), seconds: 5, audible: true });
  assert.ok(YAML.parse(score).samples, "the samples of one SID are recovered");
  assert.match(report.unsupported.find(({ kind }) => kind === "samples")?.detail ?? "", /also plays samples through the volume register of SID [12]; the score has only those of the volume register of SID [12]/);
});

test("only samples in the volume register are said to share the volume and the SID of the notes", () => {
  const warnings = (samples) => compileSidwaveToPrg(parseSidwave(YAML.stringify({ sidwave: "1.8", tempo: 150, instruments: { a: { waveform: "pulse", adsr: [0, 6, 9, 2] } },
    voices: [{ id: 1, instrument: "a", patterns: { a: { length: 0.5, groove: "E3 E3 G3 E3" } } }], samples: { rate: 4000, defs: { hit: { kit: "kick" } }, triggers: [{ sample: "hit", at_beat: [0] }], ...samples }, timeline: [{ bars: 1, layers: { v1: "a" } }] }))).warnings.join("\n");
  assert.match(warnings({}), /DIGI-SHARED/);
  assert.match(warnings({}), /master volume/);
  const voice = warnings({ method: "oscillator", on_voice: 3 });
  assert.match(voice, /digi playback reserves/);
  assert.doesNotMatch(voice, /DIGI-SHARED|master volume/);
});
