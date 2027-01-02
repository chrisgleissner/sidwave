// SPDX-License-Identifier: GPL-2.0-or-later
// SIDSource 1.9: `period` and `rise` of a vibrato (spec 0007), as the register values that the player writes.
import test from "#test/runner";
import assert from "#test/assert";
import { stringify } from "yaml";
import { compileSidSource } from "../src/sidSourceGame.js";
import { parseSidSource } from "../src/sidsource.js";
import { compileSidSourceToPrg } from "../src/sidSourceCompiler.js";
import { runPrg } from "./helpers/sidSourceEmulator.mjs";
import { gameMachine } from "./helpers/sidSourceGameHarness.mjs";

const score = (vibrato, { note = {}, instruments = {}, fields = {}, fx } = {}) => parseSidSource(stringify({
  sidsource: 1.9, tempo: { frames: [8], row: 0.25 }, player: { soft_start: false },
  instruments: { a: { waveform: "saw", adsr: [0, 9, 9, 2], ...(vibrato ? { vibrato } : {}) }, ...instruments },
  voices: [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, ...(fx ? { fx } : {}), groove: [].concat({ note: "C4", len: 4, ...note }) } } }],
  tracks: { v1: { play: "p" } }, ...fields,
}));
const frequencies = (doc, count) => {
  const compiled = compileSidSourceToPrg(doc);
  return runPrg({ ...compiled, playAddress: compiled.playTickAddress }, count).calls.map(({ regs }) => regs[0] | regs[1] << 8);
};
/** The distances of the calls from the pitch of the first one. */
const swing = (vibrato, count, options) => {
  const values = frequencies(score(vibrato, options), count);
  return values.map((value) => value - values[0]);
};
/** The offset in call `call` from the specification, in whole numbers: half steps of N / H, rounded down. */
const offset = (depth, half, rise, call) => {
  const up = Math.ceil(rise);
  let halves = 0;
  for (let k = 1; k <= call; k += 1) halves += (k === 1 && rise % 1 ? 1 : 2) * (k <= up || Math.floor((k - 1 - up) / half) % 2 ? 1 : -1);
  return Math.floor((halves * depth) / half);
};

test("a period of six calls turns at the depth, also behind a delay", () => {
  assert.deepEqual(swing({ depth_reg: 30, period: 6 }, 9), [0, 10, 30, 10, -10, -30, -10, 10, 30]);
  assert.deepEqual(swing({ depth_reg: 40, period: 8, delay: 2 }, 11), [0, 0, 0, 20, 40, 20, 0, -20, -40, -20, 0]);
});

test("rise sets the length of the first rise", () => {
  assert.deepEqual(swing({ depth_reg: 30, period: 6, rise: 1 }, 9), [0, 20, 0, -20, -40, -20, 0, 20, 0]);
  assert.deepEqual(swing({ depth_reg: 30, period: 6, rise: 3 }, 8), [0, 20, 40, 60, 40, 20, 0, 20]);
  assert.deepEqual(swing({ depth_reg: 30, period: 6, rise: 0 }, 8), [0, -20, -40, -60, -40, -20, 0, -20]);
  assert.deepEqual(swing({ depth_reg: 30, period: 2, rise: 0 }, 5), [0, -60, 0, -60, 0]);
});

test("fractions of a frame count player calls", () => {
  const values = frequencies(score({ depth_reg: 30, period: "3/2", rise: "1/4" }, { fields: { speed: 4, tempo: { frames: [2], row: 0.25 } } }), 9);
  assert.deepEqual(values.map((value) => value - values[0]), [0, 20, 0, -20, -40, -20, 0, 20, 0]);
});

test("each offset is the exact value rounded down, for short and long periods", () => {
  for (const [depth, half, rise] of [[97, 7, 3], [4095, 15, 8], [1000, 13, undefined], [255, 16, 0], [97, 101, 33], [4093, 255, undefined]]) {
    const got = swing({ depth_reg: depth, period: 2 * half, ...(rise === undefined ? {} : { rise }) }, 3 * half, { note: { note: "C6", len: 32 } });
    assert.deepEqual(got, got.map((_, call) => offset(depth, half, rise ?? half / 2, call)), `depth ${depth}, half period ${half}, rise ${rise}`);
  }
});

test("rate and period in one score keep their own rounding", () => {
  const rate = swing({ depth_reg: 97, rate: 4.2 }, 40);
  const groove = [{ note: "C4", len: 1.25 }, { note: "C4", inst: "b", len: 1.25 }];
  const doc = score({ depth_reg: 97, rate: 4.2 }, { instruments: { b: { waveform: "saw", adsr: [0, 9, 9, 2], vibrato: { depth_reg: 97, period: 34, rise: 5 } } },
    fields: { voices: [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, groove } } }] } });
  const values = frequencies(doc, 80).map((value, _, all) => value - all[0]);
  assert.deepEqual(values.slice(0, 40), rate);
  assert.deepEqual(values.slice(40), values.slice(40).map((_, call) => offset(97, 17, 5, call)));
});

test("a note merges its vibrato, every other place replaces it", () => {
  const base = { depth_reg: 30, period: 6, rise: 1 };
  assert.deepEqual(swing(base, 8, { note: { vibrato: { rate: 5 } } }), [0, 10, 20, 30, 20, 10, 0, -10]);
  assert.deepEqual(swing({ depth_reg: 30, rate: 5 }, 6, { note: { vibrato: { period: 6 } } }), [0, 10, 30, 10, -10, -30]);
  assert.deepEqual(swing({ depth_reg: 30, rate: 5, delay: 4 }, 6, { note: { with: { vibrato: { depth_reg: 30, period: 6 } } } }), [0, 10, 30, 10, -10, -30]);
  assert.deepEqual(swing(undefined, 6, { fx: { vibrato: base } }), [0, 20, 0, -20, -40, -20]);
});

test("set starts a vibrato with period in its own call", () => {
  const groove = [{ note: "C4" }, { note: "~", len: 1, set: { vibrato: { depth_reg: 30, period: 6, rise: 1, delay: 1 } } }];
  const doc = score(undefined, { fields: { voices: [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, groove } } }] } });
  const values = frequencies(doc, 15).map((value, _, all) => value - all[0]);
  assert.deepEqual(values.slice(7), [0, 0, 0, 20, 0, -20, -40, -20]);
});

test("the game build plays the same pitch", () => {
  const doc = score({ depth_reg: 97, period: 14, rise: 2 });
  const machine = gameMachine(compileSidSource(doc, { target: "game", origin: 0x1000, measure: false }), { clockFlag: 0 });
  machine.init(0, 0);
  const regs = [0, 0], values = [];
  for (let call = 0; call < 40; call += 1) {
    const from = machine.writes.length;
    machine.play();
    for (const { address, value } of machine.writes.slice(from)) if (address === 0xd400 || address === 0xd401) regs[address - 0xd400] = value;
    values.push(regs[0] | regs[1] << 8);
  }
  assert.deepEqual(values, frequencies(doc, 40));
});

test("a period or a delay beyond the counters of the player is refused", () => {
  assert.throws(() => compileSidSourceToPrg(score({ depth_reg: 30, period: 512 })), /vibrato\.period is 512 player calls; the player supports at most 510/);
  assert.throws(() => compileSidSourceToPrg(score({ depth_reg: 30, period: 6, delay: 255 })), /vibrato\.delay is 255 player calls; beside period the player supports at most 254/);
});
