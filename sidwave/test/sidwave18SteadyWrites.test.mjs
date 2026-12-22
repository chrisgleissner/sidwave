// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: `player.steady_writes`, the dictionary of wavetable steps, and instruments that differ only in the hard restart.
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { buildIr } from "../src/reconstruct/ir.js";
import { recoverScore } from "../src/reconstruct/recover.js";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { buildWaveDictionary, WAVE_DICTIONARY_PAGE } from "../src/sidwave18/waveDictionary.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const FRAME = 19656;

/** The writes of a score as [sid, register, value, cycle]. */
async function trace(score, seconds, loop = true) {
  const { bytes } = compileSidwaveBytes(parseSidwave(YAML.stringify(score)), { format: "sid", loop });
  const { records, count } = await sharedEngine().trace({ sid: new Uint8Array(bytes), seconds, sampleRate: 8000, maxRecords: 2_000_000 });
  return Array.from({ length: count }, (_, i) => [...records.slice(4 * i, 4 * i + 4)]);
}

/** What the SIDs hold after each call. */
function calls(writes) {
  const rows = [], state = {};
  let last = -Infinity;
  for (const [sid, reg, value, cycle] of writes) {
    if (cycle - last > FRAME / 2) rows.push(undefined);
    last = cycle;
    state[`${sid}:${reg}`] = value;
    rows[rows.length - 1] = JSON.stringify(Object.entries(state).sort());
  }
  return rows;
}

/** Three voices per SID whose work differs from call to call. */
const busy = (player, extra = {}) => ({
  sidwave: "1.8", title: "Steady", tempo: 150, player: { soft_start: false, ...player },
  instruments: {
    lead: { waveform: "pulse", pulse_width: 700, adsr: [4, 0, 3, 9], vibrato: { depth: 0.3, rate: 5, delay: 2 }, pulsetable: { steps: [{ set: 900, frames: 1 }, { add: 30, frames: 9 }] } },
    drum: { waveform: "noise", adsr: [0, 5, 0, 3], wavetable: [{ wave: "noise", note: "A5" }, { wave: "tri", note: "+7" }, { wave: "tri", note: "+0", frames: 3 }] },
  },
  voices: [
    { id: 1, instrument: "lead", patterns: { a: { length: 1, groove: ["C4", "E4", "G4", "C5", "C4", "E4", "G4", "C5"] } } },
    { id: 2, instrument: "drum", patterns: { a: { length: 1, groove: ["C3", ".", ".", "C3", ".", "C3", ".", "."] } } },
    { id: 3, instrument: "lead", patterns: { a: { length: 1, groove: ["C2", ".", "C2", "."] } } },
  ],
  timeline: [{ bars: 4, layers: { v1: "a", v2: "a", v3: "a" } }],
  ...extra,
});

test("steady_writes sends the values of every call one call later, each register at a constant time", async () => {
  const [plain, steady] = [await trace(busy({}), 6), await trace(busy({ steady_writes: true }), 6)];
  const [a, b] = [calls(plain), calls(steady)];
  const n = Math.min(a.length, b.length) - 2;
  assert.ok(n > 250, `${n} calls`);
  assert.deepEqual(b.slice(1, n + 1), a.slice(0, n));
  /** The largest difference between the distances of two writes of the control register of voice 3. */
  const spread = (writes) => {
    // While the gate is off the register is written twice in a call.
    const all = writes.filter(([, reg]) => reg === 18).map(([, , , cycle]) => cycle);
    const times = all.filter((cycle, i) => !(all[i + 1] - cycle < 100)).slice(4, n);
    const steps = times.slice(1).map((time, i) => time - times[i]);
    return Math.max(...steps) - Math.min(...steps);
  };
  assert.ok(spread(plain) > 200, `${spread(plain)} cycles without the option`);
  assert.ok(spread(steady) <= 20, `${spread(steady)} cycles with the option`);
});

test("steady_writes keeps player.init, the last state of a song that ends, and works for two SIDs", async () => {
  const init = await trace(busy({ steady_writes: true, init: [{ reg: "$D417", value: 0x31 }] }), 0.1);
  assert.deepEqual([...new Set(init.filter(([, reg]) => reg === 23).map(([, , value]) => value))].filter(Boolean), [0x31]);
  const ended = calls(await trace(busy({ steady_writes: true }), 9, false)).at(-1);
  const plain = calls(await trace(busy({}), 9, false)).at(-1);
  assert.equal(ended, plain);
  const two = (player) => {
    const score = busy(player, { sids: [{ id: "a", address: "$D400" }, { id: "b", address: "$D420" }] });
    score.voices = [...score.voices, { id: 4, instrument: "lead", patterns: { a: { length: 1, groove: ["G3", "."] } } }];
    score.timeline = [{ bars: 4, layers: { v1: "a", v2: "a", v3: "a", v4: "a" } }];
    return score;
  };
  const [a, b] = [calls(await trace(two({}), 4)), calls(await trace(two({ steady_writes: true }), 4))];
  assert.deepEqual(b.slice(1, 150), a.slice(0, 149));
});

test("steady_writes is part of 1.8 and names what it cannot be combined with", () => {
  const parse = (score) => () => parseSidwave(YAML.stringify(score));
  assert.throws(parse({ ...busy({ steady_writes: true }), sidwave: "1.7" }), /steady_writes/);
  assert.throws(parse(busy({ steady_writes: 1 })), /steady_writes.*expected true or false/);
  assert.throws(parse(busy({ steady_writes: true, idle_writes: false })), /cannot be combined with idle_writes/);
});

test("a dictionary stores each step content once and keeps one table on one page", () => {
  const tables = Array.from({ length: 40 }, (_, t) => Array.from({ length: 200 }, (_, k) => t * 10 + k % 20));
  const { pages, page, numbers } = buildWaveDictionary(tables, String, 8);
  assert.deepEqual(numbers.map((list, t) => list.map((number) => pages[page[t]][number])), tables);
  assert.ok(pages.length > 1 && pages.every((rows) => rows.length <= WAVE_DICTIONARY_PAGE));
  assert.equal(buildWaveDictionary([[1, 2, 3], []], String, 8), undefined);
});

/** `count` instruments with long wavetables from few different steps, or with `distinct` from many. */
const tables = (version, count, distinct = false) => ({
  sidwave: version, title: "Tables", tempo: 600, player: { soft_start: false },
  instruments: Object.fromEntries(Array.from({ length: count }, (_, n) => [`i${n}`, { waveform: "saw", adsr: [0, 9, 9, 3],
    wavetable: Array.from({ length: 60 }, (_, k) => {
      const s = ((n * 7919 + k * 104729 + n * k * 1299709) % 10007) % 23;
      return { wave: s % 3 ? "saw" : "tri", ...(s % 2 ? { reg: 2000 + 90 * s + (distinct ? 977 * n % 3000 : 0) } : { note: `+${s}` }), frames: 1 + s % 2 };
    }) }])),
  voices: [{ id: 1, instrument: "i0", patterns: { a: { length: 1, groove: Array.from({ length: Math.ceil(count / 4) * 4 }, (_, n) => `C4@i${n % count}`) } } }],
  timeline: [{ bars: Math.ceil(count / 4), layers: { v1: "a" } }],
});

for (const distinct of [false, true]) {
  test(`wavetables with ${distinct ? "more than 255" : "few"} different steps play the same with the dictionary of 1.8 and need less memory`, async () => {
    const values = (writes) => writes.map(([, reg, value]) => `${reg}=${value}`);
    const [a, b] = [values(await trace(tables("1.7", 40, distinct), 9)), values(await trace(tables("1.8", 40, distinct), 9))];
    const n = Math.min(a.length, b.length);
    assert.ok(n > 2500, `${n} writes`);
    assert.equal(a.findIndex((write, i) => i < n && write !== b[i]), -1);
    const size = (version) => compileSidwaveToPrg(parseSidwave(YAML.stringify(tables(version, 40, distinct)))).endAddress;
    assert.ok(size("1.7") - size("1.8") > (distinct ? 1000 : 8000), `${size("1.7")} and ${size("1.8")}`);
  });
}

test("1.8 stores more than 4,080 wavetable steps", () => {
  assert.throws(() => compileSidwaveToPrg(parseSidwave(YAML.stringify(tables("1.7", 100)))), /exceeds 4080 steps/);
  assert.ok(compileSidwaveToPrg(parseSidwave(YAML.stringify(tables("1.8", 100)))).endAddress < 0xd000);
});

test("instruments that differ only in the hard restart count once and keep their restart", async () => {
  const score = (count) => ({
    sidwave: "1.8", title: "Restarts", tempo: 300, player: { soft_start: false },
    instruments: Object.fromEntries(Array.from({ length: count }, (_, n) => [[`a${n}`, 0], [`b${n}`, 0xf]].map(([name, release]) => [name,
      { waveform: "pulse", pulse_width: 200 + n, adsr: [0, 9, 9, 3], hard_restart: { frames: 2, adsr: [0, 15, 0, release] } }])).flat()),
    voices: [{ id: 1, instrument: "a0", patterns: { a: { length: 1, groove: Array.from({ length: Math.ceil(count / 2) * 4 }, (_, n) => `C4@${n % 2 ? "b" : "a"}${(n >> 1) % count}`) } } }],
    timeline: [{ bars: Math.ceil(count / 2), layers: { v1: "a" } }],
  });
  const restarts = new Set((await trace(score(300), 8)).filter(([, reg]) => reg === 6).map(([, , value]) => value));
  assert.deepEqual([...restarts].sort((a, b) => a - b), [0, 0x0f, 0x93]);
  assert.throws(() => compileSidwaveToPrg(parseSidwave(YAML.stringify(score(482)))), /more than 481 distinct/);
});

test("an audible recovery writes steadily although a voice starts late, unless that voice modulates another", () => {
  const FRAME = 19656, late = (frequency, sync = 0) => {
    // The init routine sets the frequency of voice 2, which may be 0.
    const writes = [0, 8, frequency, 10, 0, 24, 15, 20];
    for (let k = 3; k < 200; k += 1) {
      const on = k % 20 < 12, playing = k >= 60;
      [0, 0x10, 0, 8, on ? 0x21 : 0x20, 0, 0xf5].forEach((value, reg) => writes.push(0, reg, value, k * FRAME + 10 * reg));
      // Until its first note only the control register of voice 2 is written.
      writes.push(0, 14, 0, k * FRAME + 500, 0, 15, 0x30, k * FRAME + 510, 0, 18, (on ? 0x21 : 0x20) | sync, k * FRAME + 520, 0, 19, 0, k * FRAME + 530, 0, 20, 0xf5, k * FRAME + 540);
      if (playing) [0, 0x20, 0, 8, on ? 0x21 : 0x20, 0, 0xf5].forEach((value, reg) => writes.push(0, 7 + reg, value, k * FRAME + 300 + 10 * reg));
      else writes.push(0, 11, 0, k * FRAME + 340);
    }
    return recoverScore(buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 200 * FRAME }), { audible: true, playPeriodCycles: FRAME });
  };
  const silent = late(0x30), modulating = late(0x30, 2);
  assert.equal(silent.document.player.steady_writes, true);
  assert.equal(silent.document.player.idle_writes, undefined);
  assert.equal(silent.idleWrites, "control");
  assert.equal(modulating.document.player.steady_writes, undefined);
  assert.equal(modulating.document.player.idle_writes, "control");
});
