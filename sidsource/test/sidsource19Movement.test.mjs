// SPDX-License-Identifier: GPL-2.0-or-later
// SIDSource 1.9 in the compiled player: sound that goes on behind a release and across an attack, and that rests on the rows.
// The expected registers follow from specs 0001, 0002, 0003 and 0011, by hand and not from a run.
import test from "#test/runner";
import assert from "#test/assert";
import { compileSidSourceBytes, lintSidSource } from "../src/sidSourceOps.js";
import { parseSidSource } from "../src/sidsource.js";
import { cutoffOf, playerCalls, voiceOf } from "./helpers/playerCalls.mjs";

const SWEEP = { waveform: "pulse", adsr: [0, 9, 9, 2], pulsetable: [{ set: 512 }, { add: 16, frames: 60 }] };
const score = (instruments, groove, fields = {}) => ({
  sidsource: 1.9, tempo: { frames: [8], row: 0.25 }, instruments,
  voices: [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, groove } } }], tracks: { v1: { play: "p" } }, ...fields,
});
const bytes = (raw) => Buffer.from(compileSidSourceBytes(parseSidSource(raw), { format: "sid" }).bytes);
const times = (count, value) => new Array(count).fill(value);
const TWO_WAVES = [{ wave: "pulse", frames: 4 }, { wave: "saw", gate: true, frames: 4 }];

test("tables_end: next_attack keeps the tables moving through a hard restart and behind a rest", () => {
  const a = { ...SWEEP, wavetable: TWO_WAVES, loop: 0, tables_end: "next_attack" };
  const voice = voiceOf(playerCalls(score({ a }, ["C3", "-", "C3", "C3"]), 33));
  assert.deepEqual(voice.pulse.slice(0, 17), [...Array.from({ length: 16 }, (_, i) => 512 + 16 * i), 512]);
  assert.deepEqual(voice.control.slice(0, 16), [...times(4, 0x41), ...times(4, 0x21), ...times(4, 0x40), ...times(4, 0x20)]);
  assert.deepEqual(voice.control.slice(20, 25), [0x21, 0x21, 0x20, 0x20, 0x41]);
  assert.deepEqual(voice.pulse.slice(21, 25), [592, 608, 624, 512]);
});

test("tables_end: release is the default and adds no byte", () => {
  const groove = ["C3", "C3", "-"];
  assert.deepEqual(bytes(score({ a: { ...SWEEP, tables_end: "release" } }, groove)), bytes(score({ a: SWEEP }, groove)));
  assert.deepEqual(voiceOf(playerCalls(score({ a: { ...SWEEP, tables_end: "release" } }, groove), 9)).pulse.slice(4), [576, 592, 592, 592, 512]);
});

test("tables_end: hard_restart moves the pulse table behind a rest and stops it in the restart", () => {
  const a = { ...SWEEP, tables_end: { pulsetable: "hard_restart" } };
  assert.deepEqual(voiceOf(playerCalls(score({ a }, ["C3", "-", "C3"]), 17)).pulse.slice(6), [608, 624, 640, 656, 672, 688, 704, 720, 720, 720, 512]);
});

test("a wavetable that ends takes the step that is due", () => {
  const wavetable = [{ wave: "pulse", frames: 6 }, { wave: "noise" }, { wave: "saw" }];
  const control = (end) => voiceOf(playerCalls(score({ a: { ...SWEEP, wavetable, ...end } }, ["C3", "C3"]), 9)).control.slice(5);
  assert.deepEqual(control({}), [0x41, 0x80, 0x80, 0x41]);
  assert.deepEqual(control({ tables_end: "hard_restart" }), [0x41, 0x80, 0x80, 0x41]);
  assert.deepEqual(control({ tables_end: "next_attack" }), [0x41, 0x80, 0x20, 0x41]);
});

test("the waveform and the test bit of a hard restart win over a wavetable that goes on", () => {
  const wavetable = [{ wave: "pulse", frames: 7 }, { wave: "saw", frames: 9 }];
  const played = (hard_restart) => voiceOf(playerCalls(score({ a: { ...SWEEP, wavetable, tables_end: "next_attack" }, b: { ...SWEEP, hard_restart } }, ["C3", "C3@b"]), 9));
  assert.deepEqual(played({ frames: 2, wave: "noise" }).control.slice(5), [0x41, 0x80, 0x80, 0x41]);
  assert.deepEqual(played({ frames: 2, wave: "noise" }).pulse.slice(5), [592, 608, 624, 512]);
  assert.deepEqual(played({ frames: 2, test: true }).control.slice(5), [0x41, 0x48, 0x28, 0x41]);
  assert.deepEqual(played({ frames: 2 }).control.slice(5), [0x41, 0x40, 0x20, 0x41]);
});

test("tables_end of the filter table: hard_restart holds the cutoff in the restart, next_attack moves it", () => {
  const cutoffs = (end) => cutoffOf(playerCalls(score({ a: { ...SWEEP, filtertable: [{ cutoff: 400 }, { add: 8, frames: 30 }], tables_end: end } }, ["C3", "C3"]), 9));
  assert.deepEqual(cutoffs({ filtertable: "hard_restart" }), [400, 408, 416, 424, 432, 440, 440, 440, 400]);
  assert.deepEqual(cutoffs("hard_restart"), cutoffs({ filtertable: "hard_restart" }));
  assert.deepEqual(cutoffs({ filtertable: "next_attack" }), [400, 408, 416, 424, 432, 440, 448, 456, 400]);
});

test("one word of tables_end keeps the filter behind a rest, and the default hands it back", () => {
  const filtertable = [{ cutoff: 800 }, { add: 8, frames: 60 }];
  const played = (end) => cutoffOf(playerCalls({ ...score({ a: { filtertable: [{ cutoff: 100 }, { add: 4, frames: 200 }] }, b: { filtertable, tables_end: end } }, [{ note: "C3", len: 1 }]),
    voices: [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, groove: [{ note: "C3", len: 1 }] } } }, { id: 2, instrument: "b", patterns: { p: { length: 0.25, groove: ["C3", "-"] } } }],
    tracks: { v1: { play: "p" }, v2: { play: "p" } } }, 10)).slice(6);
  assert.deepEqual(played("next_attack"), [848, 856, 864, 872]);
  assert.deepEqual(played("release"), [848, 856, 132, 136]);
});

test("one word of tables_end names no table: no finding for a missing one", () => {
  const codes = (tables_end) => lintSidSource(parseSidSource(score({ a: { ...SWEEP, tables_end } }, ["C3"]))).findings.map(({ code }) => code);
  assert.equal(codes("next_attack").includes("TABLE-END-UNUSED"), false);
  assert.equal(codes({ filtertable: "next_attack" }).includes("TABLE-END-UNUSED"), true);
});

test("on a SID with filter.owner one word leaves the filter table as it is, and a mapping that names it is refused", () => {
  const owned = (tables_end) => score({ a: { ...SWEEP, filtertable: [{ cutoff: 400 }, { add: 8, frames: 30 }], ...(tables_end ? { tables_end } : {}) } }, ["C3", "-"],
    { sids: [{ id: "one", address: "$D400", filter: { owner: 1 } }] });
  assert.deepEqual(cutoffOf(playerCalls(owned("next_attack"), 12)), cutoffOf(playerCalls(owned(), 12)));
  assert.deepEqual(cutoffOf(playerCalls(owned("next_attack"), 12)).slice(6), times(6, 456).fill(448, 0, 1));
  assert.throws(() => parseSidSource(owned({ filtertable: "next_attack" })), /the filter owner already stops its table/);
});

const SLIDE = { waveform: "saw", adsr: [0, 9, 9, 2], slide: { add: 10 } };
const HELD = [{ note: "C3", len: 1 }];
const grid = (frames, pitch, row = 0.25) => ({ frames, row, ...(pitch === undefined ? {} : { row_pause: { pitch } }) });
/** How far the pitch has moved since the first call from `start`. */
const moved = (calls, voice = 1, start = 0) => voiceOf(calls.slice(start), voice).frequency.map((value, _, all) => value - all[0]);

test("tempo.row_pause rests the pitch once in each row", () => {
  const played = (frames, pitch, count) => moved(playerCalls(score({ a: SLIDE }, HELD, { tempo: grid(frames, pitch) }), count));
  assert.deepEqual(played([8], 0, 11), [0, 10, 20, 30, 40, 50, 60, 70, 70, 80, 90]);
  assert.deepEqual(played([5], 1, 10), [0, 10, 20, 30, 30, 40, 50, 60, 70, 70]);
  assert.deepEqual(played([7, 5], 0, 14), [0, 10, 20, 30, 40, 50, 60, 60, 70, 80, 90, 100, 100, 110]);
});

test("tempo.row_pause rests a portamento and a vibrato, which then go on where they stood", () => {
  const played = (a, groove, pitch, count) => voiceOf(playerCalls(score({ a }, groove, { tempo: grid([4], pitch) }), count)).frequency;
  const pauseOnce = (values, calls) => values.flatMap((value, call) => calls.includes(call) ? [values[call - 1], value] : [value]);
  const glide = [{ note: "C3" }, { note: "E3", legato: true, portamento: 6 }, "~", "~"], saw = { waveform: "saw", adsr: [0, 9, 9, 2] };
  const plain = played(saw, glide, undefined, 16), paused = played(saw, glide, 0, 16);
  assert.deepEqual(paused.slice(4, 14), [...plain.slice(4, 8), ...plain.slice(7, 13)]);
  const vibrato = { ...saw, vibrato: { rate: 6, depth: 2 } };
  assert.deepEqual(played(vibrato, HELD, 0, 12), pauseOnce(played(vibrato, HELD, undefined, 12), [4, 7]).slice(0, 12));
});

test("each track has rows of its own, which start again at the loop target", () => {
  const pattern = (len) => ({ length: 0.25, groove: [{ note: "C3", len }] });
  const voices = [1, 2].map((id) => ({ id, instrument: "a", patterns: { p: pattern(0.75), q: pattern(0.25) } }));
  const calls = playerCalls(score({ a: SLIDE }, [], { voices, tempo: grid([7, 5], 0), tracks: { v1: { play: "q p", loop_to: 2 }, v2: { play: "p", tempo: grid([6], 1) } } }), 62);
  // Without the new start, the pattern behind the first row would begin with the row of 5 calls.
  const rows = [0, 10, 20, 30, 40, 50, 60, 60, 70, 80, 90, 100, 100, 110];
  for (const start of [7, 26, 45]) assert.deepEqual(moved(calls, 1, start).slice(0, 14), rows);
  assert.deepEqual(moved(calls, 2).slice(0, 13), [0, 10, 20, 30, 40, 40, 50, 60, 70, 80, 90, 90, 100]);
});

test("rows of more than 255 calls keep their pause", () => {
  const played = (frames) => moved(playerCalls(score({ a: { ...SLIDE, slide: { add: 1 } } }, [], { speed: 2, tempo: grid(frames, 1, 4),
    voices: [{ id: 1, instrument: "a", patterns: { p: { length: 4, groove: [{ note: "C3", len: 8 }] } } }] }), 325)).slice(316, 323);
  assert.deepEqual(played([160]), [316, 317, 318, 318, 319, 320, 321]);
  assert.deepEqual(played([160, 150]), [316, 317, 318, 318, 319, 320, 321]);
});

test("a section and a song change the rows", () => {
  const voices = [{ id: 1, instrument: "a", patterns: { p: { length: 1, groove: ["C3"] } } }];
  const base = score({ a: SLIDE }, [], { voices, tempo: grid([8], 0), length_bars: undefined });
  const { tracks: _tracks, length_bars: _bars, ...rest } = base;
  const section = (tempo) => ({ bars: 1, layers: { v1: "p" }, ...(tempo ? { tempo } : {}) });
  const one = [section(), section(grid([5], 0))], two = [section(grid([3], 0)), section(grid([5]))];
  const calls = playerCalls({ ...rest, timeline: one }, 140);
  assert.deepEqual(moved(calls).slice(6, 10), [60, 70, 70, 80]);
  assert.deepEqual(moved(calls, 1, 128).slice(0, 7), [0, 10, 20, 30, 40, 40, 50]);
  const songs = { ...rest, songs: [{ name: "one", timeline: one }, { name: "two", timeline: two }] };
  assert.deepEqual(playerCalls(songs, 140), calls);
  const second = playerCalls(songs, 136, 1);
  for (const start of [0, 128]) assert.deepEqual(moved(second, 1, start).slice(0, 8), [0, 10, 20, 20, 30, 40, 40, 50]);
  assert.deepEqual(moved(second, 1, 48).slice(0, 8), [0, 10, 20, 30, 40, 50, 60, 70]);
});

test("a row pause that nothing uses adds no byte", () => {
  const still = { waveform: "saw", adsr: [0, 9, 9, 2] };
  assert.deepEqual(bytes(score({ a: still }, HELD, { tempo: grid([8], 0) })), bytes(score({ a: still }, HELD, { tempo: grid([8]) })));
});

const widths = (instruments, groove, count, fields) => voiceOf(playerCalls(score(instruments, groove, fields), count)).pulse;

test("row_pause of an instrument rests its pulse table, but for a table that starts in the call", () => {
  assert.deepEqual(widths({ a: { ...SWEEP, row_pause: { pulsetable: 2 } } }, HELD, 16), [512, 528, 544, 560, 576, 592, 592, 608, 624, 640, 656, 672, 688, 704, 704, 720]);
  assert.deepEqual(widths({ a: { ...SWEEP, row_pause: { pulsetable: 1 } }, b: SWEEP }, [{ note: "C3", inst: "b", len: 1 }, "C3"], 10), [512, 528, 544, 560, 576, 592, 608, 624, 640, 656]);
  assert.deepEqual(widths({ a: { ...SWEEP, row_pause: { pulsetable: 0 } } }, HELD, 10), [512, 528, 544, 560, 576, 592, 608, 624, 624, 640]);
  assert.deepEqual(widths({ a: { ...SWEEP, row_pause: { pulsetable: 0 } } }, HELD, 8, { tempo: grid([1, 4]) }), [512, 512, 528, 544, 560, 576, 576, 592]);
});

test("the pulse table and the pitch rest in the calls that each of them names", () => {
  const calls = playerCalls(score({ a: { ...SWEEP, slide: { add: 10 }, row_pause: { pulsetable: 2 } } }, HELD, { tempo: grid([8], 0) }), 10);
  assert.deepEqual(voiceOf(calls).pulse, [512, 528, 544, 560, 576, 592, 592, 608, 624, 640]);
  assert.deepEqual(moved(calls), [0, 10, 20, 30, 40, 50, 60, 70, 70, 80]);
});

test("set: { pulsetable: pause } holds the table for one call, also together with a row pause", () => {
  const groove = ["C3", { note: "~", set: { pulsetable: "pause" } }];
  const expected = [608, 624, 624, 640, 656];
  assert.deepEqual(widths({ a: SWEEP }, groove, 11).slice(6), expected);
  assert.deepEqual(widths({ a: { ...SWEEP, row_pause: { pulsetable: 0 } } }, groove, 11).slice(6), expected);
});

test("pulsetable: continue goes on with the table and the width of the voice", () => {
  const b = { waveform: "pulse", adsr: [0, 4, 6, 8], pulse_width: 900, pulsetable: "continue" };
  assert.deepEqual(widths({ a: { ...SWEEP, tables_end: "next_attack" }, b }, ["C3", "C3@b"], 11).slice(6), [608, 624, 624, 640, 656]);
  // The table stands still from the restart on, and a note of the first instrument starts it again.
  assert.deepEqual(widths({ a: SWEEP, b }, ["C3", "C3@b", "C3"], 18).slice(4), [576, 592, 592, 592, 592, 608, 624, 640, 656, 672, 672, 672, 512, 528]);
  assert.deepEqual(widths({ a: { ...SWEEP, pulsetable: undefined, pulse_width: 700 }, b }, ["C3", "C3@b"], 11).slice(6), [700, 700, 700, 700, 700]);
});

test("a continued table keeps its loop, and its end stays an end", () => {
  const b = { waveform: "pulse", adsr: [0, 4, 6, 8], pulsetable: "continue", tables_end: "next_attack" };
  const turning = { ...SWEEP, pulsetable: [{ set: 512 }, { add: 16, frames: 5 }, { add: -16, frames: 5 }], loop: 1, tables_end: "next_attack" };
  assert.deepEqual(widths({ a: turning, b }, ["C3", "C3@b"], 16), [512, 528, 544, 560, 576, 592, 576, 560, 560, 544, 528, 512, 528, 544, 560, 576]);
  const short = { ...SWEEP, pulsetable: [{ set: 512 }, { add: 16, frames: 9 }] };
  assert.deepEqual(widths({ a: short, b }, ["C3", "C3@b", "C3@b"], 20).slice(8), [592, 608, 624, 640, ...times(8, 656)]);
});

test("a copy of a voice rests on the same rows", () => {
  const voices = [{ id: 1, sid: "one", channel: 1, instrument: "a", patterns: { p: { length: 1, groove: ["C3"] } } }, { id: 2, sid: "two", channel: 1, unison: { voice: 1, detune: 0 } },
    { id: 3, sid: "two", channel: 2, echo: { voice: 1, delay: 3, volume: 1 } }];
  const { tracks: _tracks, ...rest } = score({ a: { ...SWEEP, slide: { add: 10 }, row_pause: { pulsetable: 2 } } }, [], { voices, tempo: grid([8], 0),
    sids: [{ id: "one", address: "$D400" }, { id: "two", address: "$D420" }], timeline: [{ bars: 1, layers: { v1: "p" } }] });
  const calls = playerCalls(rest, 12), unison = voiceOf(calls, 1, 1), echo = voiceOf(calls, 2, 1);
  assert.deepEqual(unison, voiceOf(calls));
  assert.deepEqual(echo.pulse.slice(3), [512, 528, 544, 544, 560, 576, 592, 608, 624]);
  assert.deepEqual(echo.frequency.slice(3).map((value, _, all) => value - all[0]), [0, 10, 20, 30, 40, 40, 50, 60, 70]);
});

test("tables_end: hard_restart of the sounding note also stops a continued table with reset: false", () => {
  const a = { ...SWEEP, pulsetable: { steps: [{ set: 512 }, { add: 16, frames: 60 }], reset: false } };
  const played = (fields) => widths({ a, b: { waveform: "pulse", adsr: [0, 4, 6, 8], pulsetable: "continue", ...fields } }, ["C3", "C3@b", "C3"], 18).slice(13);
  // The attack in call 8 holds the table once. Call 14 starts the restart of the third note, whose attack in call 16 takes the
  // width of its instrument and goes on with the same table.
  assert.deepEqual(played({}), [704, 720, 736, 2064, 2080]);
  assert.deepEqual(played({ tables_end: "hard_restart" }), [704, 704, 704, 2064, 2080]);
});
