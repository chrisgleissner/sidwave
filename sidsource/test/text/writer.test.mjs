// The writer on meanings that an importer makes: what it does with a fine grid, with changes where nothing sounds and with
// what the language cannot say; and that an edit of the meaning changes only the lines concerned.
import test from "#test/runner";
import assert from "#test/assert";
import { emptyTables } from "../../src/interchange/text/meaning.ts";
import { writeText } from "../../src/interchange/text/write.ts";
import { textToMeaning } from "../../src/interchange/text/read.ts";
import { registers } from "./kit.mjs";

const note = (pitch, length = 0.25, more = {}) => ({ kind: "attack", length, pitch, sound: "a", ...more });

function meaning(patterns, order, { tempo = { frames: [6], row: 0.25 }, instruments = {} } = {}) {
  return {
    title: "Made", mode: "PAL", speed: 1, tempo, sids: [{ id: "sid1", address: 0xd400, volume: 15 }], globalFx: {},
    instruments: new Map(Object.entries({ a: { adsr: [0, 5, 9, 3], waveform: "saw" }, ...instruments })), tables: emptyTables(),
    voices: [{ id: 1, name: "Voice1", waveform: "pulse", adsr: [2, 2, 10, 3], order: order.map((pattern) => ({ pattern, transpose: 0, count: 1 })), patterns: new Map(Object.entries(patterns).map(([n, entries]) => [n, { entries }])) }],
    songs: [{}], losses: [],
  };
}

test("a grid of one or two frames a row is written with a beat tempo and compiles", () => {
  for (const [frames, calls] of [[[1], 6], [[2], 3], [[1, 2], 6]]) {
    const entries = Array.from({ length: 8 }, (_, i) => note(60 + i, 0.25 * calls * (1 + (i % 2))));
    const { text } = writeText(meaning({ p: entries }, ["p"], { tempo: { frames, row: 0.25 } }));
    assert.ok(/row: 0\.0[48]/.test(text), text);
    // The first note lasts `calls` rows of `frames` frames.
    const changes = registers(text, { extra: 0 }).map((r) => r.slice(0, 4)).findIndex((f, _, all) => f !== all[0]);
    assert.equal(changes, frames.length === 1 ? frames[0] * calls : 9, text);
    // Writing the text again keeps the rows.
    assert.equal(writeText(textToMeaning(text)).text, text);
  }
});

test("a change that follows a rest is part of the rest and is counted", () => {
  const change = { kind: "tie", length: 0.5, change: { pulse_width: 100 } };
  const inside = writeText(meaning({ p: [note(60, 1), { kind: "rest", length: 0.25 }, change, note(62, 1)] }, ["p"]));
  assert.deepEqual(inside.losses.map(({ code, items, calls }) => ({ code, items, calls })), [{ code: "change where no note sounds", items: 1, calls: 12 }]);
  assert.ok(!inside.text.includes("pulse_width: 100"), inside.text);
});

test("a pattern that starts with a change gets a second form where it follows a rest", () => {
  const p = [{ kind: "tie", length: 0.5, change: { volume: 7 } }, note(64, 0.5)];
  const { text, losses } = writeText(meaning({ held: [note(60, 1)], gap: [note(62, 0.5), { kind: "rest", length: 0.5 }], p }, ["held", "p", "gap", "p"]));
  assert.equal(losses[0].items, 1);
  const read = textToMeaning(text);
  assert.deepEqual(read.voices[0].order.map((item) => item.pattern), ["held", "p", "gap", "p_2"]);
  assert.equal(read.voices[0].patterns.get("p").entries[0].change.volume, 7);
  assert.equal(read.voices[0].patterns.get("p_2").entries[0].kind, "rest");
});

test("a pattern name that a play list would read as silence is changed", () => {
  const { text } = writeText(meaning({ rest: [note(60, 1)] }, ["rest"]));
  assert.deepEqual(textToMeaning(text).voices[0].order.map((item) => item.pattern), ["rest_p"]);
});

test("what the language cannot say is counted", () => {
  const m = meaning({ p: [note(110, 1), note(60, 1, { vibrato: { depth: 9, rate: 5 } })] }, ["p"]);
  m.copyright = "2027 Nobody";
  const { text, losses } = writeText(m);
  assert.equal(textToMeaning(text).copyright, m.copyright);
  assert.deepEqual(losses.map((loss) => loss.code).sort(), ["pitch outside the playable range", "vibrato depth outside 0.03..6"]);
});

/** The lines that differ between two texts of equal length. */
function changed(a, b) {
  const x = a.split("\n"), y = b.split("\n");
  assert.equal(x.length, y.length, b);
  return x.flatMap((line, i) => (line === y[i] ? [] : [y[i].trim()]));
}

test("an edit in the meaning changes only the lines concerned", () => {
  const make = () => {
    const m = meaning({
      one: Array.from({ length: 16 }, (_, i) => note(48 + (i * 5) % 12)),
      two: Array.from({ length: 16 }, (_, i) => note(60 + (i * 7) % 12, 0.25, { sound: "b" })),
    }, ["one", "two", "one"], { instruments: { b: { adsr: [0, 6, 8, 4], waveform: "pulse", pulsetable: { use: "slow", step: 0 } }, c: { adsr: [0, 1, 1, 1], pulsetable: { use: "slow", step: 0 } } } });
    m.tables.pulsetable.set("slow", { steps: [{ value: 1000, add: false, frames: 1 }, { value: 8, add: true, frames: 20 }] });
    return m;
  };
  const base = writeText(make()).text;
  const edits = [
    [(m) => { m.voices[0].patterns.get("one").entries[3].pitch += 1; }, /groove/],
    [(m) => { m.instruments.get("a").adsr = [1, 5, 9, 3]; }, /^a:/],
    [(m) => { m.tables.pulsetable.get("slow").steps[1].value = 9; }, /^slow:|steps/],
    [(m) => { m.voices[0].order[1].transpose = 2; }, /play/],
  ];
  for (const [edit, line] of edits) {
    const m = make();
    edit(m);
    const lines = changed(base, writeText(m).text);
    assert.equal(lines.length, 1, lines.join("\n"));
    assert.ok(line.test(lines[0]), lines[0]);
  }
});
