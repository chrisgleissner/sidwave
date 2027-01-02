// SPDX-License-Identifier: GPL-2.0-or-later
// SIDSource 1.9: `set` on new notes and rests and `late` on rests (spec 0006), as the register values that the player writes.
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
/** Rows of 8 calls. `grooves`: one for each voice; `a` is plain, `up`, `down` and `bare` have a filter table. */
const score = (grooves, fields = {}) => parseSidSource(stringify({
  sidsource: 1.9, tempo: { frames: [8], row: 0.25 }, player: { soft_start: false },
  tables: { filtertable: { sweep: { steps: [{ cutoff: 1500, type: "highpass" }, { add: -12, frames: 9 }, { add: 30, frames: 7 }], loop: 1 } } },
  instruments: Object.fromEntries([["a"], ["up", rising], ["down", falling], ["bare", [{ cutoff: 400 }, { add: 8, frames: 60 }]]].map(([name, filtertable]) =>
    [name, { waveform: "saw", hard_restart: { frames: 0 }, ...(filtertable ? { filtertable } : {}) }])),
  voices: grooves.map((groove, i) => (Array.isArray(groove) ? { id: i + 1, instrument: "a", patterns: { p: { length: 0.25, groove } } } : groove)),
  ...(grooves.every(Array.isArray) ? { tracks: Object.fromEntries(grooves.map((_, i) => [`v${i + 1}`, { play: "p" }])) } : { timeline: [{ bars: 2, layers: { v1: "p" } }] }),
  ...fields,
}));
const play = (doc, count = 64) => {
  const compiled = compileSidSourceToPrg(doc);
  return runPrg({ ...compiled, playAddress: compiled.playTickAddress }, count).calls.map(({ regs }) => regs);
};
const filterOf = (regs, at = 0) => ({ cutoff: regs[at + 21] | regs[at + 22] << 3, resonance: regs[at + 23] >> 4, route: regs[at + 23] & 15, type: regs[at + 24] >> 4 & 7, volume: regs[at + 24] & 15, off: regs[at + 24] >> 7 });
const cutoffs = (calls, from, to) => calls.slice(from, to).map((regs) => filterOf(regs).cutoff);
const LOW = 1, BAND = 2, HIGH = 4;

test("a set on a new note changes the table that the note starts, whose first step wins where it names a value", () => {
  const calls = play(score([["C3", { note: "E3", inst: "bare", set: { cutoff: 600, resonance: 9, type: "bandpass" } }, "~", "~"]]));
  assert.deepEqual(cutoffs(calls, 8, 12), [400, 408, 416, 424]);
  assert.deepEqual(filterOf(calls[9]), { cutoff: 408, resonance: 9, route: 1, type: BAND, volume: 15, off: 0 });
});

test("a set on a new note without a table holds its values, and the next note ends them", () => {
  const calls = play(score([[{ note: "C3", set: { cutoff: 600, type: "lowpass" } }, "~", "E3", "~"]]));
  assert.deepEqual(filterOf(calls[0]), { cutoff: 600, resonance: 8, route: 1, type: LOW, volume: 15, off: 0 });
  assert.deepEqual(calls[15].slice(21, 25), calls[0].slice(21, 25));
  assert.equal(filterOf(calls[16]).type, 0);
  assert.equal(filterOf(calls[16]).route, 0);
});

test("a set on a rest changes the table that goes on after the release", () => {
  const calls = play(score([[{ note: "C3", inst: "up" }, { note: "-", set: { cutoff: 700, type: "lowpass" } }, "~", "~"]]));
  assert.deepEqual(cutoffs(calls, 6, 11), [448, 456, 708, 716, 724]);
  assert.deepEqual(filterOf(calls[8]), { cutoff: 708, resonance: 3, route: 1, type: LOW, volume: 15, off: 0 });
  assert.equal(calls[8][4] & 1, 0);
});

test("a set on a rest starts a table of its own when an older one takes the filter back", () => {
  const calls = play(score([[{ note: "G3", inst: "down", len: 1 }], [{ note: "C3", inst: "up" }, { note: "-", set: { cutoff: 700, type: "lowpass" } }, "-", "~"]]));
  assert.deepEqual(cutoffs(calls, 7, 10), [456, 700, 700]);
  assert.equal(filterOf(calls[8]).type, LOW);
  // The next rest releases it, and the table of voice 1 has gone on in the meantime.
  assert.deepEqual(cutoffs(calls, 16, 18), [704, 698]);
  assert.equal(filterOf(calls[16]).type, HIGH);
});

test("set.filtertable starts a table on a rest and on a note, and the voice keeps its instrument", () => {
  const sweep = { filtertable: { use: "sweep", step: 0 } };
  const calls = play(score([["C3", { note: "-", set: sweep }, { note: "E3", set: sweep }, { note: "~", set: { adsr: [0, 9, 9, 2] } }]]));
  assert.deepEqual(cutoffs(calls, 8, 11), [1500, 1488, 1476]);
  assert.deepEqual(cutoffs(calls, 16, 19), [1500, 1488, 1476]);
  assert.equal(calls[20][4], 0x21);
});

test("volume and voice3_off belong to the SID, also on a rest before the first note", () => {
  const calls = play(score([["C3", "~", "~", "~"], [{ note: "-", set: { volume: 6, voice3_off: true } }, "-", { note: "C3", set: { volume: 9, voice3_off: false } }, "~"]]));
  assert.deepEqual([filterOf(calls[0]).volume, filterOf(calls[0]).off], [6, 1]);
  assert.deepEqual([filterOf(calls[15]).volume, filterOf(calls[15]).off], [6, 1]);
  assert.deepEqual([filterOf(calls[16]).volume, filterOf(calls[16]).off], [9, 0]);
});

test("a section that changes the volume wins over a set in the same call", () => {
  const voice = { id: 1, instrument: "a", patterns: { p: { length: 0.25, groove: [{ note: "C3", set: { volume: 3 } }, { note: "-", set: { volume: 5 } }, "~", "~"] } } };
  const volumes = play(score([voice], { timeline: [{ bars: 1, layers: { v1: "p" } }, { bars: 1, volume: 11, layers: { v1: "p" } }] }), 170).map((regs) => filterOf(regs).volume);
  assert.deepEqual([volumes[8], volumes[32], volumes[127], volumes[128], volumes[136], volumes[160]], [5, 3, 5, 11, 5, 3]);
});

test("late moves a rest with the end of the note before it", () => {
  const gates = (late) => play(score([["C3", { note: "-", late }, "E3", "~"]])).slice(0, 17).map((regs) => regs[4] & 1).lastIndexOf(1, 15) + 1;
  assert.deepEqual([gates(-3), gates(0), gates(4)], [5, 8, 12]);
  const calls = play(score([["C3", { note: "-", late: 2, set: { volume: 4 } }, "~", "~"]]));
  assert.deepEqual([filterOf(calls[9]).volume, filterOf(calls[10]).volume], [15, 4]);
});

test("a copy on another SID makes the change in the call of its source", () => {
  const source = { id: 1, instrument: "a", patterns: { p: { length: 0.25, groove: [{ note: "C3", set: { cutoff: 600, type: "lowpass" } }, { note: "-", set: { cutoff: 900 } }, "~", "~"] } } };
  const sids = [{ id: "s1", address: "$D400" }, { id: "s2", address: "$D420" }];
  for (const copy of [{ unison: { voice: 1 } }, { follow: { voice: 1 } }, { echo: { voice: 1, delay: 3, volume: 1 } }]) {
    const calls = play(score([source, { id: 4, ...copy }], { sids }));
    assert.deepEqual([0, 7, 8, 9].map((call) => filterOf(calls[call], 32).cutoff), copy.echo ? [600, 1024, 900, 900] : [600, 600, 900, 900], Object.keys(copy)[0]);
  }
});

test("with a filter owner only its own sets change the filter, also while it is silent", () => {
  const sids = [{ id: "s1", address: "$D400", filter: { owner: "v1", route: [1, 2] } }];
  const calls = play(score([[{ note: "C3", inst: "up" }, { note: "-", set: { cutoff: 900 } }, "~", "~"], ["C3", "~", { note: "E3", set: { cutoff: 100 } }, { note: "-", set: { cutoff: 100 } }]], { sids }));
  assert.deepEqual(cutoffs(calls, 7, 10), [456, 900, 900]);
  assert.deepEqual(filterOf(calls[30]), { cutoff: 900, resonance: 3, route: 3, type: BAND, volume: 15, off: 0 });
});

test("in the second round a set on the first rest changes the table that goes on", () => {
  const calls = play(score([[{ note: "-", set: { cutoff: 300, type: "lowpass" } }, "-", { note: "C3", inst: "up" }, "~"]]), 64);
  assert.deepEqual([0, 7, 32, 39].map((call) => filterOf(calls[call]).cutoff), [300, 300, 308, 364]);
  assert.deepEqual([filterOf(calls[40]).type, filterOf(calls[48]).type], [LOW, BAND]);
});

test("a voice whose first rest has a set plays the third round like the second", () => {
  const voice = { id: 1, instrument: "a", patterns: { p: { length: 0.25, groove: [{ note: "-", set: { filtertable: { use: "sweep", step: 1 } } }, "C3", "~", "~"] } } };
  const calls = play(score([voice], { timeline: [{ bars: 1, layers: { v1: "p" } }] }), 384);
  for (let call = 128; call < 256; call += 1) assert.deepEqual([...calls[call + 128]], [...calls[call]], `call ${call}`);
});

test("the first rest of the next round ends a table that a set started in the last rest", () => {
  const calls = play(score([["-", "C3", "~", { note: "-", set: { filtertable: { use: "sweep", step: 0 } } }], ["~", "~", { note: "G3", inst: "down" }, "~"]]));
  assert.deepEqual(cutoffs(calls, 30, 34), [1428, 1416, 704, 698]);
});

test("a game build writes the same registers", () => {
  const doc = score([["C3", { note: "-", set: { cutoff: 700, type: "lowpass" } }, { note: "E3", inst: "up", set: { resonance: 9 } }, { note: "-", late: 2, set: { volume: 7 } }]]);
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

test("a late rest behind the end of the music is refused", () => {
  const voice = { id: 1, instrument: "a", patterns: { p: { length: 0.25, groove: ["C3", "~", "~", { note: "-", late: 8 }] } } };
  assert.throws(() => compileSidSourceToPrg(score([voice], { timeline: [{ bars: 1, layers: { v1: "p" } }] })), /late/);
});

const instrument = { waveform: "pulse", hard_restart: { frames: 0 } };

test("a second rest in front of the first note hands the filter back to an older table", () => {
  const voice = (id, name, groove) => ({ id, instrument: name, patterns: { p: { length: 0.25, groove } } });
  const calls = play(score([voice(1, "older", ["C3", "~", "~", "~"]), voice(2, "a", [{ note: "-", set: { filtertable: { use: "s", step: 0 } } }, "-", "C3", "~"])], {
    timeline: [{ bars: 1, layers: { v1: "p", v2: "p" } }],
    tables: { filtertable: { s: { steps: [{ cutoff: 400 }, { add: 9, frames: 80 }] } } },
    instruments: { a: instrument, older: { ...instrument, filtertable: [{ cutoff: 700 }, { add: 2, frames: 120 }] } },
  }));
  assert.deepEqual([0, 7, 8, 9].map((call) => filterOf(calls[call]).cutoff), [400, 463, 716, 718]);
});

test("of two sets in one call the one on the higher channel wins, whatever the order of the voices", () => {
  const voice = (id, channel, cutoff) => ({ id, sid: "one", channel, instrument: "a", patterns: { p: { length: 0.25, groove: [{ note: "C3", set: { cutoff } }, "~", "~", "~"] } } });
  const raw = score([voice(1, 2, 400), voice(2, 1, 900)], { sids: [{ id: "one", address: "$D400" }] });
  assert.equal(filterOf(play(raw)[0]).cutoff, 400);
});

/** Two voices and their copies on a second SID: v4 follows v1, which has a sweep from 700 on, and v5 repeats v2 two frames later. */
const withCopies = (groove, fields) => {
  const voice = (id, name, patterns) => ({ id, instrument: name, patterns });
  const row = (notes) => ({ length: 0.25, groove: notes });
  return play(score([voice(1, "older", { p: row(["C3", "~", "~", "~"]) }), voice(2, "a", { p: row(groove), q: row(["C3", "~", "~", "~"]) }),
    { id: 4, follow: { voice: 1 } }, { id: 5, echo: { voice: 2, delay: 2, volume: 1 } }], {
    sids: [{ id: "one", address: "$D400" }, { id: "two", address: "$D420" }],
    timeline: [{ bars: 1, layers: { v1: "p", v2: "p" } }],
    tables: { filtertable: { s: { steps: [{ cutoff: 400 }, { add: 9, frames: 80 }] } } },
    instruments: { a: instrument, older: { ...instrument, filtertable: [{ cutoff: 700 }, { add: 2, frames: 120 }] } },
    ...fields,
  }), 70);
};
const START = { note: "-", set: { filtertable: { use: "s", step: 0 } } };

test("a delayed copy that plays no note gives the filter back with its source", () => {
  const cutoffs = (calls, sid, ...at) => at.map((call) => filterOf(calls[call], sid * 32).cutoff);
  const before = withCopies([START, "-", "C3", "~"]), behind = withCopies(["C3", "-", START, "-"]);
  const intro = withCopies([START, "-", "C3", "~"], { timeline: [{ bars: 1, layers: { v1: "p", v2: "p" } }, { bars: 1, layers: { v1: "p", v2: "q" } }], loop_to: 2 });
  for (const sid of [0, 1]) {
    assert.deepEqual(cutoffs(before, sid, 7, 8), [463, 716], `SID ${sid + 1}, in front of the first note`);
    assert.deepEqual(cutoffs(behind, sid, 23, 24, 55, 56), [463, 748, 463, 748], `SID ${sid + 1}, behind a note, in two rounds`);
    assert.deepEqual(cutoffs(intro, sid, 7, 8), [463, 716], `SID ${sid + 1}, in an intro`);
  }
});

test("a voice that follows with a row_pause needs a frame grid like any other", () => {
  const voices = [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, groove: ["C3", "~", "~", "~"] } } }, { id: 2, follow: { voice: 1, instrument: "b" } }];
  const instruments = { a: instrument, b: { ...instrument, pulsetable: [{ set: 512 }, { add: 9, frames: 60 }], row_pause: { pulsetable: 0 } } };
  assert.ok(score(voices, { instruments }));
  assert.throws(() => score(voices, { instruments, tempo: 120 }), /\$\.instruments\.b\.row_pause\.pulsetable: row_pause\.pulsetable needs a frame grid/);
  // The same through a copy of the copy.
  const chain = [voices[0], { id: 3, follow: { voice: 1 } }, { id: 2, follow: { voice: 3, instrument: "b" } }];
  assert.throws(() => score(chain, { instruments, tempo: 120 }), /\$\.instruments\.b\.row_pause\.pulsetable: row_pause\.pulsetable needs a frame grid/);
});

test("an older version names a wrong pitch before a set that it does not have", () => {
  const voices = [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, groove: [{ note: "H3", set: { volume: 3 } }] } } }];
  assert.throws(() => score(voices, { sidsource: 1.8 }), /groove\[0\]\.note: invalid note "H3"/);
});

test("voices that follow each other get the message of the compiler", () => {
  const voices = [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, groove: [{ note: "-", set: { volume: 4 } }, "C3", "~", "~"] } } }, { id: 2, follow: { voice: 3 } }, { id: 3, follow: { voice: 2 } }];
  assert.throws(() => play(score(voices)), (error) => !(error instanceof RangeError) && /circular|cycle|each other|itself/i.test(error.message));
});
