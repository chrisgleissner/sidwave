// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The samples of a recovered score start when those of the tune do.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { findSampleStream, recoverSamples } from "../src/reconstruct/oscillatorSamples.js";
import { sampleShifts } from "../src/reconstruct/sampleTiming.js";
import { delayedPeriod, reconstructSid } from "../src/reconstruct/reconstruct.js";
import { attacksOf } from "../src/replica/attacks.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const HZ = 985_248, PERIOD = 125;
/** Noise that is the same in every run. */
const noise = (n, seed) => { let x = seed; return Uint8Array.from({ length: n }, () => { x = (x * 1103515245 + 12345) % 2 ** 31; return 40 + (x >> 16) % 170; }); };
/** A stream of pieces that each start `early` cycles before their time. */
const streamOf = (pieces) => {
  const list = pieces.flatMap(({ at, levels, early = 0 }) => Array.from(levels, (value, i) => [at - early + i * PERIOD, value]));
  return { sid: 0, voice: 2, period: PERIOD, cycles: Float64Array.from(list, ([cycle]) => cycle), values: Uint8Array.from(list, ([, value]) => value) };
};

test("sampleShifts finds how far each sample of a score is from the tune", () => {
  const [a, b, c] = [noise(800, 1), noise(800, 2), noise(800, 3)], pieces = [a, b, a, c].map((levels, i) => ({ at: 50_000 + 150_000 * i, levels }));
  const tune = streamOf(pieces), starts = ["a", "b", "a", "c"].map((name, i) => ({ name, from: 800 * i }));
  const early = [1000, -1500, 1000, 0], score = streamOf(pieces.map((piece, i) => ({ ...piece, at: piece.at + 7000, early: early[i] })));
  const { shifts, distance } = sampleShifts(tune, score, starts, 7000);
  assert.deepEqual([...shifts], [["a", 8], ["b", -12]]);
  assert.ok(Math.abs(distance - 875) < 30, `${distance}`);
  assert.ok(sampleShifts(tune, tune, starts, 0).distance <= 20);
  // Another sound at the same time is no measure.
  assert.deepEqual([...sampleShifts(tune, streamOf([{ at: 50_000, levels: noise(3200, 9) }]), starts, 0).shifts], []);
});

test("a definition starts earlier or later in the recording by the samples it is moved", () => {
  const levels = noise(4000, 5), silence = new Uint8Array(2000).fill(128), values = Uint8Array.from([...silence, ...levels, ...silence]);
  const stream = { sid: 0, voice: 2, period: PERIOD, values, cycles: Float64Array.from(values, (_, i) => i * PERIOD) };
  const cut = (moved) => recoverSamples(stream, HZ, 19_656, (cycle) => cycle / 19_656, undefined, undefined, moved);
  const plain = cut(undefined), [{ name, from }] = plain.starts, bytes = ({ block }) => Buffer.from(block.defs[name].levels, "base64");
  assert.ok(from >= 1990 && from <= 2010, `${from}`);
  const [own, before, behind] = [bytes(plain), bytes(cut(new Map([[name, 9]]))), bytes(cut(new Map([[name, -9]])))];
  assert.equal(before.length, own.length + 9);
  assert.deepEqual(before.subarray(9), own);
  assert.deepEqual(behind, own.subarray(9));
});

test("recovered samples start within 0.2 ms of the tune", { timeout: 240_000 }, async () => {
  const engine = sharedEngine(), seconds = 6;
  const bytesOf = (text) => new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);
  // Pauses of 0, 3 and 6 ms at the start of the recordings: the sounds begin at different places within a call.
  const defs = Object.fromEntries([0, 21, 42].map((pause, i) => [`s${i}`, { levels: Buffer.from([...new Array(pause).fill(128), ...noise(2400, i + 1)].map((x) => Math.round(x / 2) + 20)).toString("base64") }]));
  const sid = bytesOf(YAML.stringify({ sidwave: "1.8", tempo: 150, call_rate: 50, player: { soft_start: false }, samples: { method: "oscillator", on_voice: 3, rate: 7000, defs, triggers: [1, 2, 3].flatMap((bar, k) => [{ sample: `s${k}`, bar, beat: 1 }, { sample: `s${(k + 1) % 3}`, bar, beat: 3 }]) },
    instruments: { a: { waveform: "saw", adsr: [0, 6, 4, 2] } }, voices: [1, 2].map((id) => ({ id, instrument: "a", patterns: { p: { length: 0.5, groove: "C4 E4 G4 C5" } } })), timeline: [{ bars: 4, layers: { v1: "p", v2: "p" } }] }));
  const { score } = await reconstructSid(sid, { engine, seconds, audible: true });
  const [tune, replica] = [await engine.trace({ sid, seconds, clock: "PAL" }), await engine.trace({ sid: bytesOf(score), seconds, clock: "PAL" })];
  const [own, again] = [findSampleStream(tune, HZ), findSampleStream(replica, HZ)], attacks = attacksOf(replica);
  // The notes of one call are not equally far apart in both programs, so the middle distance is the lag.
  const lags = attacksOf(tune).slice(0, 20).map(({ cycle }, i) => attacks[i].cycle - cycle).sort((a, b) => a - b);
  const loud = []; for (let i = 60, last = -1e9; i < own.values.length; i += 1) if (Math.abs(own.values[i] - own.values[i - 1]) > 12) { if (own.cycles[i] - last > 60_000) loud.push(i); last = own.cycles[i]; }
  assert.ok(loud.length >= 5, `${loud.length} sounds`);
  // The first sound begins before the first call of the player, where a score cannot start one.
  const { distance } = sampleShifts(own, again, loud.slice(1).map((from, i) => ({ name: `${i}`, from })), lags[10]);
  assert.ok(distance < 200, `${distance} cycles`);
});

test("samples at two pitches that are close to each other keep both", () => {
  // The distance of the samples is 126 cycles, then 141, then 126 again, as when a tune plays its bass at two pitches.
  const wave = (i) => Math.round(128 + 80 * Math.sin(2 * Math.PI * i / 40)), records = [];
  let cycle = 5000;
  const sections = [[126, 6000], [141, 4000], [126, 3000]].map(([distance, n]) => { const from = cycle; for (let i = 0; i < n; i += 1, cycle += distance) records.push(0, 15, wave(i), cycle); return from; });
  const { period, values, cycles } = findSampleStream({ records: Float64Array.from(records), count: records.length / 4, clock: "PAL", originCycle: 0, horizonCycles: cycle }, HZ);
  assert.equal(period, 126);
  // One value per 126 cycles: the slower part has more values, and its wave is longer by 141 / 126.
  const waveLength = (from) => { const start = cycles.findIndex((at) => at >= from + 1000), rises = []; for (let i = start; rises.length < 41; i += 1) if (values[i] < 128 && values[i + 1] >= 128) rises.push(i); return (rises[40] - rises[0]) / 40; };
  assert.deepEqual(sections.map((from) => Math.round(waveLength(from) * 10) / 10), [40, 44.8, 40]);
  assert.ok(Math.abs(values.length * period - (cycle - 5000)) < 3 * period);
});

test("a player that sample interrupts delay keeps its own distance between calls", () => {
  const frameCycles = 19_656, irOf = (starts) => ({ frameCycles, calls: starts.map((startCycle) => ({ startCycle })) });
  // 20,481 cycles with jitter; one call in 50 is missing and one in 70 is seen as two.
  const starts = Array.from({ length: 900 }, (_, i) => Math.round(20_481 * i + 700 * Math.sin(i * i))).filter((_, i) => i % 50 !== 49).flatMap((at, i) => i % 70 === 69 ? [at, at + 6000] : [at]);
  assert.ok(Math.abs(delayedPeriod(irOf(starts)) - 20_481) < 5, `${delayedPeriod(irOf(starts))}`);
  // A player at one call per frame, one that is much slower, and one without a steady distance have no such distance.
  assert.equal(delayedPeriod(irOf(starts.map((_, i) => i * frameCycles))), undefined);
  assert.equal(delayedPeriod(irOf(starts.map((_, i) => i * 1.5 * frameCycles))), undefined);
  assert.equal(delayedPeriod(irOf(starts.map((_, i) => Math.round(i * 20_481 + 9000 * Math.sin(i * i))))), undefined);
  assert.equal(delayedPeriod(irOf([0])), undefined);
});

test("a piece that plays early in the tune still follows a later one without a gap", () => {
  // Sound b plays alone first. Then a new sound a runs into b, a little before the middle of a call, so rounding decides.
  const size = 158, call = size * PERIOD, [a, b, c] = [noise(size * 3, 11), noise(size * 2, 12), noise(size * 3, 13)], still = (n) => new Uint8Array(n).fill(128);
  const values = Uint8Array.from([...still(size * 3), ...b, ...still(size * 4), ...a, ...b, ...still(size * 4), ...c, ...b, ...still(size * 3)]);
  const at = (i) => i * PERIOD;
  for (const shift of [0.1, 0.3, 0.45, 0.55, 0.7, 0.9]) {
    const { block } = recoverSamples({ sid: 0, voice: 2, period: PERIOD, values, cycles: Float64Array.from(values, (_, i) => at(i)) }, HZ, call, (cycle) => cycle / call * 1.03 + shift);
    const plays = block.triggers.flatMap(({ sample, at: calls }) => calls.map((k) => ({ sample, k }))).sort((x, y) => x.k - y.k);
    assert.equal(plays.length, 5, JSON.stringify(plays));
    // The first and third of these four run into the next one, with 24 samples more than they need.
    for (const k of [1, 3]) {
      const length = (Buffer.from(block.defs[plays[k].sample].levels, "base64").length - 24) / size;
      assert.ok(Math.abs(plays[k + 1].k - plays[k].k - length) <= 0.51, `${shift}: ${length} calls, ${JSON.stringify(plays)}`);
    }
  }
});
