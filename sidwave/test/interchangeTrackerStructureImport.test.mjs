// SID-Wizard and JCH import through the shared tracker structure builder: order lists, transposition, loops and
// tempo programs stay in the score as tracks, and the onsets are the frames of the tracker's own row clock.
import test from "#test/runner";
import assert from "#test/assert";
import { parseSwm, writeSwm } from "../src/interchange/swm.js";
import { importSwm } from "../src/interchange/swmImport.js";
import { importJch } from "../src/interchange/jchImport.js";
import { parseJch } from "../src/interchange/jch.js";
import { exportEvents } from "../src/interchange/events.js";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { HAND } from "./helpers/swmKit.mjs";
import { buildJch } from "./helpers/jchKit.mjs";
import { importFurnace } from "../src/interchange/furnaceImport.js";
import { parseFurnace } from "../src/interchange/furnace.js";
import { fur228 } from "./helpers/furFixtures.mjs";

const FPS = 985248 / 19656;
const notesOf = (yamlText) => exportEvents(parseSidwave(yamlText)).voices.map((v) => v.notes.map((n) => ({ pitch: n.pitch, time: n.on.time })));
const near = (a, frame) => Math.abs(a - frame / FPS) < 0.011;

/** Track 1 plays pattern 1 then pattern 2 (two semitones up) and loops; track 2 plays pattern 2, then pattern 1, and loops to pattern 1. */
function swmWithStructure() {
  const m = parseSwm(HAND());
  m.patterns = [
    { length: 8, rows: [{ note: 0x31, inst: 1 }, { note: 0 }, { note: 0 }, { note: 0 }, { note: 0x35, inst: 2, fx: 0x05, value: 0x2a }, { note: 0 }, { note: 0x7e }, { note: 0 }] },
    { length: 8, rows: [{ note: 0x38, inst: 1 }, { note: 0 }, { note: 0x3a }, { note: 0 }, { note: 0, inst: 0, fx: 0x06, value: 0x59 }, { note: 0 }, { note: 0 }, { note: 0 }] },
  ];
  m.sequences = [Uint8Array.of(0x01, 0x92, 0x02, 0xff, 0x00), Uint8Array.of(0x02, 0x01, 0xff, 0x01), Uint8Array.of(0xfe)];
  // Row lengths 4 and 3 calls, alternating: a tempo program of the subtune.
  m.subtuneTempos = [[4, 3]];
  return writeSwm(m);
}

test("SID-Wizard import keeps the order lists as tracks with their loops, transposition and tempo program", () => {
  const r = importSwm(swmWithStructure());
  assert.equal(r.report.layout, "tracks");
  assert.match(r.yaml, /^tempo: \{frames: \[4, 3\]/m);
  assert.match(r.yaml, /^tracks:/m);
  assert.match(r.yaml, /loop_to: 2/, "track 2 loops to its second entry (loop_to counts from 1)");
  assert.match(r.yaml, /\+2/, "the second entry of track 1 is transposed by two semitones");
  // The frame of row n of an alternating 4 and 3 call program: 7 per two rows, plus 4 for an odd row.
  const frame = (n) => 7 * Math.floor(n / 2) + (n % 2 ? 4 : 0);
  const [one, two] = notesOf(r.yaml);
  assert.deepEqual(one.slice(0, 4).map((n) => n.pitch), [60, 64, 69, 71]);
  [0, 4, 8, 10].forEach((row, i) => assert.ok(near(one[i].time, frame(row)), `track 1 note ${i}: ${one[i].time}`));
  assert.deepEqual(two.slice(0, 4).map((n) => n.pitch), [67, 69, 60, 64]);
  [0, 2, 8, 12].forEach((row, i) => assert.ok(near(two[i].time, frame(row)), `track 2 note ${i}: ${two[i].time}`));
  assert.ok(compileSidwaveBytes(parseSidwave(r.yaml), { format: "sid", loop: false }).bytes.length > 0);
});

test("SID-Wizard note-start ADSR becomes an instrument of its own and a tie row sets the sustain and release", () => {
  const r = importSwm(swmWithStructure());
  assert.match(r.yaml, /i2_v1:/, "attack and decay of the note at row 4 (fx 05)");
  assert.match(r.yaml, /set: \{adsr: \[/, "the sustain and release of pattern 2, row 4 (fx 06) are a mid-note change");
});

test("SID-Wizard import below 1.6 writes the tracks out with a typed version loss", () => {
  const r = importSwm(swmWithStructure(), { maxVersion: "1.4" });
  assert.equal(r.report.layout, "flat");
  assert.match(r.yaml, /^sidwave: "?1\.[0-4]"?$/m);
  assert.ok(r.report.losses.some((l) => /tracks|1\.6/.test(l)));
});

/** Voice 1: sequence 0 (six rows) then sequence 1 (five rows, two semitones up). Voice 2: sequence 2 (eight rows) on its own loop. */
function jchWithLoops({ header = false } = {}) {
  const row = (note, b0 = 0xa0) => [b0, note];
  const hold = [0x80, 0x7e], rest = [0x80, 0x00];
  const head = header ? [[0x80, 0x80]] : [];
  return buildJch({
    tempo: 4,
    instruments: [[0x09, 0xa8, 0x80, 0, 0, 0, 0, 0x00]],
    wave: [[0x00, 0x11], [0x7f, 0x00]],
    lists: [[[0x80, 0], [0x82, 1]], [[0x80, 2]], []],
    sequences: [
      [...head, row(0x24), hold, hold, row(0x28), hold, rest],
      [...head, row(0x30), hold, hold, hold, rest],
      [...head, row(0x1c), hold, hold, hold, row(0x1c), hold, hold, rest],
    ],
  });
}

test("JCH import writes independent per-voice loops and transposition as tracks", () => {
  const r = importJch(jchWithLoops());
  assert.equal(r.report.layout, "tracks");
  assert.match(r.yaml, /^tracks:/m);
  assert.match(r.yaml, /^tempo: \{frames: \[5\]/m);
  assert.match(r.yaml, /\+2/);
  assert.deepEqual(r.report.voices.map((v) => v.rows), [11, 8, 0]);
  const [one, two] = notesOf(r.yaml);
  assert.deepEqual(one.slice(0, 3).map((n) => n.pitch), [48, 52, 62]);
  [0, 3, 6].forEach((row, i) => assert.ok(near(one[i].time, 5 * row), `voice 1 note ${i}: ${one[i].time}`));
  assert.deepEqual(two.slice(0, 2).map((n) => n.pitch), [40, 40]);
  [0, 4].forEach((row, i) => assert.ok(near(two[i].time, 5 * row), `voice 2 note ${i}`));
});

test("JCH sequences that start with a header event ($80 $80) have the rows of the player", () => {
  const withHeader = importJch(jchWithLoops({ header: true }));
  const without = importJch(jchWithLoops());
  assert.deepEqual(withHeader.report.voices.map((v) => v.rows), [11, 8, 0]);
  assert.equal(withHeader.yaml, without.yaml);
});

test("JCH order list loops: $FF loops to the first entry and $FE nn to entry nn", () => {
  const bytes = jchWithLoops();
  assert.deepEqual(parseJch(bytes).orderEnds, [{ loopTo: 0 }, { loopTo: 0 }, { loopTo: 0 }]);
  const at = (0x2000 + 4) - 0xf00 + 2;
  const patched = Uint8Array.from(bytes);
  patched[at] = 0xfe; patched[at + 1] = 1;
  assert.deepEqual(parseJch(patched).orderEnds[0], { loopTo: 1 });
  assert.match(importJch(patched).yaml, /loop_to: 2/, "entry 1 is the second entry");
});

test("JCH import below 1.6 writes the voices out with a typed version loss", () => {
  const r = importJch(jchWithLoops(), { maxVersion: "1.4" });
  assert.equal(r.report.layout, "flat");
  assert.ok(r.report.losses.some((l) => /tracks|1\.6/.test(l)));
});

/** Channel 0: C-4 with 12xx (pulse width), a tie row with 11xx (cutoff), E-4 with 10xx (noise), G-4 with 4xy (vibrato), then 0Fxx (speed). */
function furnaceWithEffects() {
  const rows = [0x1b, 108, 0, 0x12, 0x40, 0x81, 0x18, 0x11, 0x30, 0x81, 0x1b, 112, 0, 0x10, 0x08, 0x81, 0x1b, 115, 0, 0x04, 0x48, 0x18, 0x0f, 0x04, 0xff];
  return fur228({ custom: { ordersLen: 1, orderBytes: [0, 0, 0], patterns: [{ channel: 0, index: 0, rows }, { channel: 1, index: 0, rows: [0xff] }, { channel: 2, index: 0, rows: [0xff] }] } });
}

test("Furnace reader keeps the effect codes and values of a pattern cell", () => {
  const song = parseFurnace(furnaceWithEffects());
  const cells = [...song.patterns.get(0).entries()].map(([row, cell]) => [row, cell.fx]);
  assert.deepEqual(cells, [[0, [{ code: 0x12, value: 0x40 }]], [4, [{ code: 0x11, value: 0x30 }]], [8, [{ code: 0x10, value: 0x08 }]], [12, [{ code: 4, value: 0x48 }]], [13, [{ code: 0x0f, value: 4 }]]]);
});

test("Furnace import keeps waveform, pulse width, cutoff and vibrato effects and names the effects it leaves out", () => {
  const r = importFurnace(furnaceWithEffects());
  const doc = parseSidwave(r.yaml);
  assert.match(r.yaml, /^sidwave: 1\.6$/m);
  const names = Object.keys(doc.instruments);
  assert.ok(names.some((n) => /_v\d$/.test(n)), `instrument variants: ${names}`);
  assert.match(r.yaml, /pulse_width: 1024/, "12xx 40: the note takes the pulse width 0x40 << 4");
  assert.match(r.yaml, /waveform: noise/, "10xx 08: the note takes the noise waveform");
  assert.match(r.yaml, /set: \{cutoff: 384\}/, "11xx 30 on the tie row: a mid-note cutoff of 0x30 << 3");
  assert.match(r.yaml, /vibrato:/);
  assert.ok(r.report.losses.some((l) => /not imported: .*speed \(1\)/.test(l)), r.report.losses.join("\n"));
  assert.ok(compileSidwaveBytes(parseSidwave(r.yaml), { format: "sid", loop: false }).bytes.length > 0);
});

test("Furnace import below 1.6 leaves the mid-note change out with a loss", () => {
  const r = importFurnace(furnaceWithEffects(), { maxVersion: "1.4" });
  assert.doesNotMatch(r.yaml, /set: \{cutoff/);
  assert.ok(r.report.losses.some((l) => /needs sidwave 1\.6|need sidwave 1\.6/.test(l)));
});

test("JCH image with a speed command stays on one timeline and says why", async () => {
  const { handBuilt } = await import("./helpers/jchKit.mjs");
  const r = importJch(handBuilt());
  assert.equal(r.report.layout, "flat");
  assert.ok(r.report.losses.some((l) => /speed command\(s\) change the tempo of all voices at once/.test(l)));
});
