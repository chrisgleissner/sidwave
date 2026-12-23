// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: samples of a voice in the recovery and in the replica measure, and samples on the first voice.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { findSampleStream } from "../src/reconstruct/oscillatorSamples.js";
import { compareTimelines } from "../src/replica/differences.js";
import { buildTimeline } from "../src/replica/timeline.js";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const HZ = 985_248;
const traceOf = (writes, seconds) => ({ records: Float64Array.from(writes.flatMap(([reg, value, cycle]) => [0, reg, value, cycle])), count: writes.length, clock: "PAL", originCycle: 0, horizonCycles: seconds * HZ });
const byTime = (writes) => writes.sort((a, b) => a[2] - b[2]);

test("a write of the player between two samples does not become a sample", () => {
  const value = (i) => 100 + (i * 7) % 50;
  const samples = Array.from({ length: 8000 }, (_, i) => [15, value(i), 5000 + i * 125]);
  // Once per frame the player clears the frequency, at another place of the sample period each time.
  const player = Array.from({ length: 50 }, (_, k) => [15, 0, 5000 + 19_625 * k + 10 + (k * 37) % 105]);
  const stream = findSampleStream(traceOf(byTime([...samples, ...player]), 1.1), HZ);
  assert.deepEqual([...stream.values.slice(0, 8000)], samples.map(([, x]) => x));
});

test("samples whose interrupt the video chip delays are found at their mean rate", () => {
  // Every eighth raster line takes up to 20 cycles from the program.
  const at = Array.from({ length: 8000 }, (_, i) => 5000 + i * 130 + (i * 11) % 21);
  const stream = findSampleStream(traceOf(at.map((cycle, i) => [1, 100 + (i * 7) % 50, cycle]), 1.1), HZ);
  assert.equal(stream?.voice, 0);
  assert.ok(Math.abs(stream.period - 130) < 1, `${stream.period}`);
});

test("a voice that holds one long note before its samples keeps the note", () => {
  const samples = Array.from({ length: 8000 }, (_, i) => [[1, 100 + (i * 7) % 50, 3_000_000 + i * 125], [4, 0x11, 3_000_003 + i * 125]]).flat();
  const trace = (wave) => traceOf([[4, wave, 1000], ...samples], 4.1);
  assert.equal(findSampleStream(trace(0x41), HZ).spans?.length, 1);
  assert.equal(findSampleStream(trace(0x10), HZ).spans, undefined);
});

/** Samples of voice 3 for 0.2 s, whose second half moves by `depth`; without depth they end after the first half. */
const tune = (depth, extra = []) => {
  const writes = [[14, 0, 100], [19, 0, 110], [20, 0xf0, 120], [24, 15, 130]];
  for (let i = 0; i < (depth ? 1600 : 800); i += 1) writes.push([15, i < 800 ? 60 + (i * 7) % 140 : 128 + (i % 16 < 8 ? depth : 0), 200_000 + i * 123], [18, 0x11, 200_003 + i * 123]);
  if (!depth) writes.push([18, 0, 200_000 + 800 * 123]);
  return buildTimeline(traceOf(byTime([...writes, ...extra]), 1), 0.9);
};
const kinds = (a, b) => compareTimelines(a, b, ["8580"]).map(({ class: kind }) => kind);

test("the faint end of a sound of a voice may be missing, a louder one may not", () => {
  assert.ok(!kinds(tune(6), tune(0)).includes("sample"));
  assert.ok(!kinds(tune(0), tune(6)).includes("sample"));
  assert.ok(kinds(tune(40), tune(0)).includes("sample"));
});

test("a write of the player between two silent samples does not make them sound", () => {
  const cleared = Array.from({ length: 5 }, (_, k) => [15, 0, 200_000 + (820 + 160 * k) * 123 + 60]);
  assert.ok(!kinds(tune(1, cleared), tune(0)).includes("sample"));
});

test("samples play on the first voice, and the player writes no register of it", async () => {
  const data = Buffer.from(Array.from({ length: 3000 }, (_, i) => 128 + Math.round(100 * Math.sin(i / 9)))).toString("base64");
  for (const sids of [undefined, [{ id: "a", address: "$D400" }, { id: "b", address: "$D420" }]]) {
    const text = YAML.stringify({ sidwave: "1.8", title: "First", tempo: 120, player: { soft_start: false }, ...(sids ? { sids } : {}),
      instruments: { a: { waveform: "pulse", adsr: [0, 9, 9, 3], filtertable: { steps: [{ cutoff: 300, type: "lowpass", resonance: 8, frames: 1 }, { add: 20, frames: 60 }] } } },
      voices: [{ id: 3, instrument: "a", patterns: { a: { length: 1, groove: "C4 E4 G4 C5" } } }], timeline: [{ bars: 1, layers: { v3: "a" } }],
      samples: { method: "oscillator", on_voice: 1, rate: 5000, defs: { s: { base64: data } }, triggers: [{ sample: "s", at: [5] }] } });
    const sid = new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);
    const { records, count, originCycle } = await sharedEngine().trace({ sid, seconds: 0.7, clock: "PAL" });
    const writes = Array.from({ length: count }, (_, i) => [records[4 * i + 1], records[4 * i + 2], (records[4 * i + 3] - originCycle) / HZ]).filter(([reg, , at]) => reg < 7 && at > 0.2 && at < 0.6);
    assert.ok(writes.filter(([reg]) => reg === 1).length > 1900);
    assert.deepEqual([...new Set(writes.map(([reg, value]) => reg === 4 ? `4=${value}` : `${reg}`))].sort(), ["1", "4=1", "4=17", "4=9"]);
  }
});

test("a SID that only one of the tunes has is a missing or an extra note of each voice that sounds on it", () => {
  const notes = (chips) => buildTimeline({ ...traceOf([], 1), ...(() => { const writes = chips.flatMap((sid) => [[sid, 1, 16, 100], [sid, 5, 0, 110], [sid, 6, 0xf0, 120], [sid, 24, 15, 130], [sid, 4, 0x21, 140]]); return { records: Float64Array.from(writes.flat()), count: writes.length }; })() }, 0.9);
  const found = (a, b) => compareTimelines(a, b, ["8580", "8580"]).map(({ class: kind, voice, original, replica }) => [kind, voice, original, replica]);
  assert.deepEqual(found(notes([0, 1]), notes([0])), [["missing_note", 4, "plays", "silent"]]);
  assert.deepEqual(found(notes([0]), notes([0, 1])), [["extra_note", 4, "silent", "plays"]]);
});
