// SPDX-License-Identifier: GPL-2.0-or-later
// SIDSource 1.9: `continue`, `delay` and `wrap` of a filter table and `type: none` (spec 0004), as the register values that the player writes.
import test from "#test/runner";
import assert from "#test/assert";
import { stringify } from "yaml";
import { compileSidSource } from "../src/sidSourceGame.js";
import { parseSidSource } from "../src/sidsource.js";
import { compileSidSourceToPrg } from "../src/sidSourceCompiler.js";
import { runPrg } from "./helpers/sidSourceEmulator.mjs";
import { gameMachine } from "./helpers/sidSourceGameHarness.mjs";

const rising = [{ cutoff: 400, resonance: 3, type: "bandpass" }, { add: 8, frames: 60 }];
const falling = [{ cutoff: 800, resonance: 5, type: "highpass" }, { add: -6, frames: 80 }];
const onward = { continue: true, steps: [{ add: 3, frames: 80 }] };
/** Rows of 8 calls. `tables`: the filter table of each instrument; `grooves`: one for each voice, undefined for none. */
const score = (tables, grooves, fields = {}) => parseSidSource(stringify({
  sidsource: 1.9, tempo: { frames: [8], row: 0.25 }, player: { soft_start: false },
  instruments: Object.fromEntries(Object.entries({ plain: undefined, ...tables }).map(([name, filtertable]) =>
    [name, { waveform: "saw", hard_restart: { frames: 0 }, ...(filtertable ? { filtertable } : {}) }])),
  voices: grooves.flatMap((groove, i) => (groove ? [{ id: i + 1, instrument: "plain", patterns: { p: { length: 0.25, groove } } }] : [])),
  tracks: Object.fromEntries(grooves.flatMap((groove, i) => (groove ? [[`v${i + 1}`, { play: "p" }]] : []))),
  ...fields,
}));
const play = (doc, count = 64) => {
  const compiled = compileSidSourceToPrg(doc);
  return runPrg({ ...compiled, playAddress: compiled.playTickAddress }, count).calls.map(({ regs }) => regs);
};
const filterOf = (regs, at = 0) => ({ cutoff: regs[at + 21] | regs[at + 22] << 3, resonance: regs[at + 23] >> 4, route: regs[at + 23] & 15, type: regs[at + 24] >> 4 & 7 });
const cutoffs = (calls, from, to) => calls.slice(from, to).map((regs) => filterOf(regs).cutoff);
const types = (calls, from, to) => calls.slice(from, to).map((regs) => filterOf(regs).type);
const LOW = 1, BAND = 2, HIGH = 4;
const note = (inst, more = {}) => ({ note: "C3", inst, ...more });

test("a table with continue goes on from the present filter of its voice", () => {
  const calls = play(score({ a: rising, b: { continue: true, steps: [{ add: -8, frames: 30 }] } }, [[note("a"), note("b"), "~", "~"]]));
  assert.deepEqual(cutoffs(calls, 7, 11), [456, 448, 440, 432]);
  assert.deepEqual(filterOf(calls[8]), { cutoff: 448, resonance: 3, route: 1, type: BAND });
});

test("the first table of a song that continues starts from the fixed values", () => {
  const calls = play(score({ b: onward }, [[note("b"), "~", "~", "~"]]));
  assert.deepEqual(filterOf(calls[0]), { cutoff: 1027, resonance: 8, route: 1, type: LOW });
});

test("a table that continues takes over the voices in the filter", () => {
  const calls = play(score({ a: [{ cutoff: 400 }, { add: 8, frames: 80 }], b: onward }, [[note("a"), "~", "~", "~"], ["-", note("b"), "~", "~"]]));
  assert.deepEqual(cutoffs(calls, 7, 10), [456, 459, 462]);
  assert.deepEqual([7, 8, 9].map((call) => filterOf(calls[call]).route), [1, 1, 1]);
});

test("the present filter is that of the newest table, and the last one written when no table runs", () => {
  const two = play(score({ a: rising, b: falling, c: onward }, [["-", note("a"), "~", "~"], ["-", "-", note("c"), "~"], [note("b", { len: 1 })]]));
  assert.deepEqual(cutoffs(two, 15, 18), [456, 459, 462]);
  const ended = play(score({ a: rising, c: onward }, [[note("a"), note("plain"), note("c"), "~"]]));
  assert.deepEqual(filterOf(ended[16]), { cutoff: 459, resonance: 3, route: 1, type: BAND });
});

test("the present filter is the one that a rest hands back in the same call", () => {
  const calls = play(score({ a: falling, b: [{ cutoff: 400, resonance: 3, type: "bandpass", route: [2] }, { add: 8, frames: 80 }], c: onward },
    [[note("a", { len: 1 })], [note("b"), "-", "~", "~"], ["-", note("c"), "~", "~"]]));
  assert.deepEqual(cutoffs(calls, 7, 10), [456, 761, 764]);
  assert.deepEqual(filterOf(calls[8]), { cutoff: 761, resonance: 5, route: 1, type: HIGH });
});

test("a table that starts in the same call gives only what its set names", () => {
  const change = { cutoff: 610, resonance: 7, type: "highpass", route: [2] };
  const start = (set) => play(score({ a: rising, b: [{ add: 8, frames: 80 }], c: onward }, [[note("a"), note("b", set && { set }), "~", "~"], ["-", note("c"), "~", "~"]]));
  assert.deepEqual(filterOf(start()[8]), { cutoff: 459, resonance: 3, route: 1, type: BAND });
  assert.deepEqual(filterOf(start({ cutoff: 610 })[8]), { cutoff: 613, resonance: 3, route: 1, type: BAND });
  assert.deepEqual(filterOf(start(change)[8]), { cutoff: 613, resonance: 7, route: 2, type: HIGH });
  // Also the values of a set that starts a table for a voice without one.
  assert.deepEqual(cutoffs(play(score({ c: onward }, [[note("plain", { set: { cutoff: 600 } }), "~", "~", "~"], [note("c"), "~", "~", "~"]])), 0, 2), [603, 606]);
});

test("a set that moves the running table to one with continue keeps the present filter and its own values", () => {
  const tables = { filtertable: { on: onward } };
  const moved = (set) => play(score({ a: rising }, [[note("a"), { note: "~", set: { filtertable: { use: "on", step: 0 }, ...set } }, "~", "~"]], { tables }));
  assert.deepEqual(cutoffs(moved({}), 7, 10), [456, 459, 462]);
  assert.deepEqual(filterOf(moved({ cutoff: 900, type: "highpass" })[8]), { cutoff: 903, resonance: 3, route: 1, type: HIGH });
  // The table of voice 1 is not the one that drives: its set counts beside the filter of voice 2.
  const behind = play(score({ a: rising, b: falling }, [[note("a"), "~", { note: "~", set: { filtertable: { use: "on", step: 0 }, cutoff: 900 } }, "~"], ["-", note("b"), "~", "-"]], { tables }));
  assert.deepEqual(filterOf(behind[24]), { cutoff: 927, resonance: 5, route: 3, type: HIGH });
});

test("a delay that is over in the call of a set starts the table first", () => {
  const b = { delay: 8, steps: [{ cutoff: 900 }, { add: 8, frames: 30 }] };
  const calls = play(score({ a: rising, b }, [[note("a"), note("b"), { note: "~", set: { resonance: 12, cutoff: 700 } }, "~"]]));
  assert.deepEqual(cutoffs(calls, 15, 18), [520, 900, 908]);
  assert.equal(filterOf(calls[16]).resonance, 12);
});

test("delay starts the table later, and the older table goes on until then", () => {
  const calls = play(score({ a: rising, b: { delay: 1, steps: [{ cutoff: 900, type: "lowpass" }, { add: 8, frames: 30 }] } }, [[note("a"), note("b"), "~", "~"]]));
  assert.deepEqual(cutoffs(calls, 7, 11), [456, 464, 900, 908]);
  assert.deepEqual(types(calls, 7, 11), [BAND, BAND, LOW, LOW]);
});

test("the present filter is read when the delay is over, after the set of another voice", () => {
  const calls = play(score({ a: rising, b: { continue: true, delay: 2, steps: [{ add: 3, frames: 30 }] } },
    [[note("a"), { note: "~", set: { cutoff: 700 } }, "~", "~"], ["-", note("b"), "~", "~"]]));
  assert.deepEqual(cutoffs(calls, 8, 12), [708, 716, 719, 722]);
});

test("an attack cancels a table that waits, and a rest does not", () => {
  const b = { delay: 12, steps: [{ cutoff: 900 }, { add: 8, frames: 30 }] };
  assert.deepEqual(cutoffs(play(score({ a: rising, b }, [[note("a"), note("b"), note("a"), "~"]])), 15, 22), [520, 400, 408, 416, 424, 432, 440]);
  assert.deepEqual(cutoffs(play(score({ a: rising, b }, [[note("a"), note("b"), "-", "~"]])), 20, 22), [900, 908]);
  assert.notEqual(cutoffs(play(score({ a: rising, b }, [[note("a"), note("b"), note("plain"), "~"]])), 20, 21)[0], 900);
});

test("the first call of a hard restart cancels a table that waits", () => {
  const instruments = (frames) => ({ instruments: { plain: { waveform: "saw", hard_restart: { frames } }, b: { waveform: "saw", hard_restart: { frames: 0 }, filtertable: { delay: 6, steps: [{ cutoff: 900 }, { add: 8, frames: 30 }] } } } });
  const started = (frames) => cutoffs(play(score({}, [[note("b"), note("plain"), "~", "~"]], instruments(frames))), 6, 7)[0] === 900;
  assert.deepEqual([started(1), started(2)], [true, false]);
});

test("a rest behind the end of the delay gives the filter back", () => {
  const b = { delay: 12, steps: [{ cutoff: 900, type: "lowpass" }, { add: 8, frames: 60 }] };
  const calls = play(score({ a: falling, b }, [[note("a", { len: 1 })], [note("b"), "-", "-", "~"]]));
  assert.deepEqual(cutoffs(calls, 11, 18), [734, 900, 908, 916, 924, 704, 698]);
});

test("a set gives its values beside a table that waits, and set.filtertable cancels it", () => {
  const delayed = { delay: 1, steps: [{ cutoff: 900, type: "lowpass" }, { add: 8, frames: 60 }] };
  assert.deepEqual(cutoffs(play(score({ b: delayed }, [[note("b", { set: { cutoff: 500, route: [1] } }), "~", "~", "~"]])), 0, 3), [500, 900, 908]);
  const tables = { filtertable: { t: { steps: [{ cutoff: 700 }, { add: 1, frames: 30 }] } } };
  const calls = play(score({ a: rising, b: { ...delayed, delay: 12 } }, [[note("a"), note("b"), { note: "~", set: { filtertable: { use: "t", step: 0 } } }, "~"]], { tables }));
  assert.deepEqual(cutoffs(calls, 16, 22), [700, 701, 702, 703, 704, 705]);
});

test("delay counts frames at every speed, also more calls than one byte holds", () => {
  const start = (speed, delay) => {
    const b = { delay, steps: [{ cutoff: 900 }, { add: 1, frames: 2 }] };
    const calls = play(score({ b }, [[note("b"), ...Array(79).fill("~")]], { speed }), 540);
    return calls.findIndex((regs) => filterOf(regs).cutoff === 900);
  };
  assert.deepEqual([[1, 2], [2, 2], [1, 254], [1, 255], [2, 127], [2, 128], [2, 255]].map((args) => start(...args)), [2, 4, 254, 255, 254, 256, 510]);
});

test("wrap moves the cutoff through the end of its range, and a table without it stops there", () => {
  const sweep = (wrap, first, add) => cutoffs(play(score({ b: { ...(wrap ? { wrap } : {}), steps: [{ cutoff: first }, { add, frames: 30 }] } }, [[note("b"), "~", "~", "~"]])), 0, 3);
  assert.deepEqual(sweep(true, 2040, 16), [2040, 8, 24]);
  assert.deepEqual(sweep(true, 10, -16), [10, 2042, 2026]);
  assert.deepEqual(sweep(false, 2040, 16), [2040, 2047, 2047]);
});

test("type none in a step switches the mode off and keeps the voice in the filter", () => {
  const calls = play(score({ b: [{ cutoff: 500, type: "none", route: [1] }, { type: "lowpass", add: 8, frames: 30 }] }, [[note("b"), note("b"), "~", "~"]]));
  assert.deepEqual(types(calls, 7, 10), [LOW, 0, LOW]);
  assert.deepEqual([7, 8, 9].map((call) => filterOf(calls[call]).route), [1, 1, 1]);
});

test("type none in a set stays while the table runs", () => {
  const calls = play(score({ a: rising }, [[note("a"), { note: "~", set: { type: "none" } }, "~", "~"]]));
  assert.deepEqual(cutoffs(calls, 8, 10), [464, 472]);
  assert.deepEqual(types(calls, 7, 10), [BAND, 0, 0]);
});

test("a new table has its own mode, and one that continues or that a set starts keeps none", () => {
  const silent = [{ cutoff: 400, type: "none", route: [2] }, { add: 8, frames: 80 }], plain = [{ cutoff: 700, route: [2] }];
  const after = (second, entry, fields) => filterOf(play(score({ a: silent, b: second }, [["-", "~", "~", "~"], [note("a"), entry, "~", "~"]], fields))[8]);
  assert.deepEqual(after(plain, note("b")), { cutoff: 700, resonance: 8, route: 2, type: LOW });
  assert.deepEqual(after(onward, note("b")), { cutoff: 459, resonance: 8, route: 2, type: 0 });
  assert.deepEqual(after(plain, { note: "~", set: { filtertable: { use: "t", step: 0 } } }, { tables: { filtertable: { t: { steps: plain } } } }), { cutoff: 700, resonance: 8, route: 2, type: 0 });
});

test("each SID has its own present filter", () => {
  const sids = [{ id: "s1", address: "$D400" }, { id: "s2", address: "$D420" }];
  const calls = play(score({ a: rising, b: falling, c: onward }, [[note("a"), note("plain"), note("c"), "~"], undefined, undefined, [note("b"), note("plain"), note("c"), "~"]], { sids }));
  assert.deepEqual([filterOf(calls[16]), filterOf(calls[16], 32)], [{ cutoff: 459, resonance: 3, route: 1, type: BAND }, { cutoff: 761, resonance: 5, route: 1, type: HIGH }]);
});

test("the first table of a filter owner that continues starts from the fixed values", () => {
  const sids = [{ id: "s1", address: "$D400", filter: { owner: "v1", route: [1, 2] } }];
  const calls = play(score({ a: rising, c: onward }, [[note("plain"), note("c"), "~", "~"], [note("a"), "~", "~", "~"]], { sids }));
  assert.deepEqual(filterOf(calls[8]), { cutoff: 1027, resonance: 8, route: 3, type: LOW });
});

test("a table that continues keeps the voices in the filter on a SID beside one with an owner", () => {
  const sids = [{ id: "s1", address: "$D400" }, { id: "s2", address: "$D420", filter: { owner: "v4", route: [1] } }];
  const calls = play(score({ a: rising, c: onward }, [[note("a"), "~", "~", "~"], ["-", note("c"), "~", "~"], undefined, [note("a"), "~", "~", "~"]], { sids }));
  assert.deepEqual(filterOf(calls[8]), { cutoff: 459, resonance: 3, route: 1, type: BAND });
});

test("a game build plays the same filter as a PRG", () => {
  const doc = score({ a: rising, b: { continue: true, delay: 3, wrap: true, steps: [{ add: 90, frames: 30 }] }, c: [{ cutoff: 300, type: "none" }, { add: 5, frames: 20 }] }, [[note("a"), note("b"), "~", note("c")]]);
  const machine = gameMachine(compileSidSource(doc, { target: "game", origin: 0x1000, measure: false }), { clockFlag: 0, garbage: true });
  machine.init(0, 0);
  const regs = new Uint8Array(25), expected = play(doc);
  let at = 0;
  for (let call = 0; call < 64; call += 1) {
    machine.play();
    for (; at < machine.writes.length; at += 1) if (machine.writes[at].address >= 0xd400 && machine.writes[at].address < 0xd419) regs[machine.writes[at].address - 0xd400] = machine.writes[at].value;
    assert.deepEqual([...regs], [...expected[call].slice(0, 25)], `call ${call}`);
  }
});
