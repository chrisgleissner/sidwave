// Order lists per voice in the SID Factory II and CheeseCutter exporters: a score with `tracks` keeps the length, the loop target and
// the transpositions of each voice, and passages that differ only in transposition share a sequence.
import test from "#test/runner";
import assert from "#test/assert";
import yaml from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { exportEvents } from "../src/interchange/events.js";
import { exportCheeseCutter } from "../src/interchange/cheesecutterExport.js";
import { importCheeseCutter } from "../src/interchange/cheesecutterImport.js";
import { CT, parseCheeseCutter } from "../src/interchange/cheesecutter.js";
import { exportSf2 } from "../src/interchange/sf2Export.js";
import { importSf2 } from "../src/interchange/sf2Import.js";
import { parseSf2, readOrderList, readSequence } from "../src/interchange/sf2.js";
import { ctFile, smallSong } from "./helpers/ctFixtures.mjs";
import { smallSf2 } from "./helpers/sf2Fixtures.mjs";

const pattern = (groove, length = 1, repeat = 1) => ({ length, groove: Array(repeat).fill(groove).join(" ") });
/** A score with one player call grid of six calls per sixteenth row; every pattern is one bar of 16 rows unless it says otherwise. */
const tracks = (order, extra = {}) => parseSidwave(yaml.stringify({
  sidwave: "1.7", title: "Tracks", tempo: { frames: [24], row: 1 },
  instruments: { a: { waveform: "pulse", pulse_width: 0.5, adsr: [0, 4, 8, 3] } },
  voices: [1, 2, 3].map((id) => ({ id, instrument: "a", patterns: { a: pattern("C3 E3 G3 E3"), b: pattern("D4 ~ A3 ~"), c: pattern("C4 E4"), ...extra } })),
  tracks: order,
}));
const uneven = () => tracks({ v1: { play: "a b c", loop_to: 2 }, v2: { play: "a a+5 b a-12 c" }, v3: { play: "b a", loop_to: 2 } });

const formats = {
  sf2: { write: (doc) => exportSf2(doc, { driver: smallSf2() }), read: importSf2 },
  cheesecutter: { write: (doc) => exportCheeseCutter(doc, { driver: Uint8Array.from(ctFile(smallSong())) }), read: importCheeseCutter },
};
const drifts = (result) => (result.report?.losses ?? result.losses).some((l) => /drift against the others at every repeat/.test(typeof l === "string" ? l : l.message));
/** The row, midi note and length of the notes of the first pass of a voice. */
const notes = (doc, voice) => { const score = exportEvents(doc); return score.voices[voice].notes.map((n) => [Math.round(n.on.time * score.callRate / 6), n.pitch]); };

for (const [name, format] of Object.entries(formats)) {
  test(`${name}: every voice keeps its own length and loop target`, () => {
    const doc = uneven(), result = format.write(doc);
    assert.ok(!drifts(result));
    const back = parseSidwave(format.read(result.bytes).yaml);
    assert.ok(back.tracks, "the import has tracks, not one timeline");
    const expected = exportEvents(doc).voices, read = exportEvents(back).voices;
    for (const v of [0, 1, 2]) {
      assert.ok(Math.abs(read[v].loop.end - expected[v].loop.end) < 0.01, `voice ${v + 1} ends at ${read[v].loop.end} s instead of ${expected[v].loop.end} s`);
      assert.ok(Math.abs(read[v].loop.start - expected[v].loop.start) < 0.01, `voice ${v + 1} loops to ${read[v].loop.start} s instead of ${expected[v].loop.start} s`);
      const pass = expected[v].loop.end * 50.1245 / 6 - 0.5;
      const first = (list) => list.filter(([row]) => row < pass);
      assert.deepEqual(first(notes(back, v)), first(notes(doc, v)), `notes of voice ${v + 1}`);
    }
  });

  test(`${name}: a voice that plays once ends in rests`, () => {
    const doc = tracks({ v1: { play: "a b" }, v2: { play: "c", loop: false } });
    const back = parseSidwave(format.read(format.write(doc).bytes).yaml);
    assert.deepEqual(notes(back, 1).map(([, midi]) => midi), [60, 64], "the second voice plays its two notes one time");
  });

  test(`${name}: a loop point between two rows is moved to a row and reported`, () => {
    const odd = parseSidwave(yaml.stringify({
      sidwave: "1.7", title: "Odd", tempo: 137, instruments: { a: { waveform: "pulse", pulse_width: 0.5, adsr: [0, 4, 8, 3] } },
      voices: [{ id: 1, instrument: "a", patterns: { a: pattern("C3 E3 G3 E3") } }, { id: 2, instrument: "a", patterns: { a: pattern("C3 E3 G3 E3"), t: { length: 1 / 3, groove: "C4 E4" } } }],
      tracks: { v1: { play: "a" }, v2: { play: "a t" } },
    }));
    assert.ok(drifts(format.write(odd)));
  });
}

test("sf2: the order lists hold the transpositions, and passages that differ only in transposition share a sequence", () => {
  const song = parseSf2(formats.sf2.write(uneven()).bytes);
  const [one, two, three] = [0, 1, 2].map((v) => readOrderList(song, v));
  assert.equal(one.loop, 1);
  assert.equal(two.loop, 0);
  assert.equal(three.loop, 1);
  assert.deepEqual(two.entries.map((e) => e.transposition), [0, 5, 0, -12, 0]);
  assert.equal(new Set([one.entries[0], two.entries[0], two.entries[1], two.entries[3], three.entries[1]].map((e) => e.sequence)).size, 1, "pattern a is one sequence");
  assert.equal(readSequence(song, one.entries[0].sequence).length, 16);
});

test("cheesecutter: the order lists hold the transpositions and the byte offset of the loop entry", () => {
  const song = parseCheeseCutter(formats.cheesecutter.write(uneven()).bytes);
  const list = (v) => { const at = song.pointers[CT.OFS.orderListVoice1 + v]; return Array.from(song.image.subarray(at, at + 14)); };
  const [one, two] = [list(0), list(1)];
  const end = one.findIndex((v, i) => i % 2 === 0 && v >= 0xf0);
  assert.deepEqual([end, one[end], one[end + 1]], [6, 0xf0, 2], "three entries, then a jump to the second");
  assert.deepEqual([0, 2, 4, 6, 8].map((i) => two[i]), [0xa0, 0xa5, 0xa0, 0x94, 0xa0]);
  assert.equal(two[1], two[3]); assert.equal(two[1], two[7]); assert.equal(one[1], two[1]);
});

test("order parts are cut at the loop row and at the longest sequence, and a sequence that does not fit is halved", async () => {
  const { packOrders, silentOrder, splitParts } = await import("../src/interchange/trackOrder.js");
  const order = { rows: 40, loopRow: 10, once: false, parts: [{ row: 0, rows: 40, transpose: 3 }], error: 0 };
  assert.deepEqual(splitParts(order, 16).map((p) => [p.row, p.rows]), [[0, 10], [10, 16], [26, 14]]);
  const options = { longest: 16, sequences: 8, inRange: (_v, from) => from !== 26, encode: (_v, from, to, transpose) => (to - from > 10 ? undefined : Uint8Array.of(from, to, transpose)), rest: () => Uint8Array.of(0) };
  const packed = packOrders([order, silentOrder(10)], options);
  assert.deepEqual(packed.sequences.map((s) => [...s]), [[0, 10, 3], [10, 18, 3], [18, 26, 3], [26, 33, 0], [33, 40, 3], [0, 10, 0]]);
  assert.equal(packed.lists[0].loop, 1);
  assert.equal(packOrders([order], { ...options, sequences: 4 }), undefined, "more sequences than the format holds");
  const once = packOrders([{ ...order, loopRow: 40, once: true }], options).lists[0];
  assert.equal(once.loop, once.entries.length - 1, "a voice that plays once loops on the rests");
});
