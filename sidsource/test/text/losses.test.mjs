// What the writer and the reader cannot keep is named, and what the language can hold is written.
import fs from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";
import { textToMeaning } from "../../src/interchange/text/read.ts";
import { writeText } from "../../src/interchange/text/write.ts";
import { assertSame, firstDifference, registers } from "./kit.mjs";

const HEAD = (more = "") => `sidsource: 1.8
title: T
${more}instruments:
  lead: { adsr: [1, 6, 10, 4] }
`;
const VOICE = "voices: [{ id: 1, instrument: lead, patterns: { a: { groove: \"C4 D4 E4 F4\" }, b: { groove: \"G4 A4 B4 C5\" } } }]\n";
/** As `VOICE`, but the second pattern is not the first one transposed, so that it stays a pattern of its own. */
const TWO = VOICE.replace("G4 A4 B4 C5", "G4 G4 E4 C4");
const ONE = `${HEAD("tempo: 125\n")}${VOICE}timeline: [{ layers: { v1: a } }]\n`;
const TRACKS = `${HEAD("tempo: 125\n")}${VOICE}tracks: { v1: { play: "a b", loop_to: 2 } }\n`;

const codes = (losses) => losses.map((loss) => loss.code).sort();

/** The text and losses of a score whose meaning an importer changed. */
function written(score, edit) {
  const m = textToMeaning(score);
  edit(m);
  const out = writeText(m);
  assert.equal(writeText(textToMeaning(out.text)).text, out.text);
  return out;
}

test("speed, tempo and playing once of a single song without a name are written", () => {
  const timeline = written(ONE, (m) => Object.assign(m.songs[0], { speed: 2, tempo: 90, loop: false }));
  assert.match(timeline.text, /^tempo: 90$/m);
  assert.match(timeline.text, /^speed: 2$/m);
  assert.match(timeline.text, /^end: true$/m);
  // `end: true` releases the last notes and keeps the volume; a song that does not loop fades out.
  assert.deepEqual(codes(timeline.losses), ["the fade of a song that plays once"]);
  const tracks = written(TRACKS, (m) => { m.songs[0].loop = false; });
  assert.match(tracks.text, /loop: false/);
  assert.ok(!tracks.text.includes("loop_to"), tracks.text);
  assert.deepEqual(codes(tracks.losses), []);
});

test("songs in a list keep the speed of the document", () => {
  const { text } = written(ONE, (m) => { m.speed = 2; m.songs = [{ ...m.songs[0], name: "A" }, { ...m.songs[0], name: "B", speed: 1 }]; });
  assert.deepEqual(textToMeaning(text).songs.map((song) => song.speed), [2, 1]);
});

test("the end of one song among several is a loss, and the song plays once", () => {
  const { text, losses } = written(ONE, (m) => {
    m.songs = [{ ...m.songs[0], name: "A", end: { holdBeats: 2, release: true } }, { ...m.songs[0], name: "B" }];
  });
  assert.deepEqual(losses.map(({ place, code }) => [place, code]), [["songs[0]", "end of a song in a songs list"]]);
  assert.deepEqual(textToMeaning(text).songs.map((song) => song.loop), [false, true]);
});

test("the end and the loop place of a song with order lists are losses", () => {
  const { losses } = written(TRACKS, (m) => Object.assign(m.songs[0], { loopTo: 1, end: { holdBeats: 0, release: true } }));
  assert.deepEqual(codes(losses), ["end of a song with order lists", "loop place of a song with order lists"]);
});

test("a filter type without a mode survives in a change and in a table", () => {
  const { text, losses } = written(ONE, (m) => {
    m.voices[0].patterns.get("a").entries[1] = { kind: "tie", length: 1, change: { cutoff: 500, type: 0 } };
    m.voices[0].patterns.get("a").entries[2] = { kind: "tie", length: 1, change: { type: 0 } };
    m.tables.filtertable.set("f", { steps: [{ value: 300, add: false, frames: 1, resonance: 9, type: 0 }] });
    m.instruments.get("lead").filtertable = { use: "f", step: 0 };
  });
  assert.deepEqual(losses, []);
  assert.equal((text.match(/type: none/g) ?? []).length, 3);
  assertSame(text);
});

test("an unknown field of a note is a loss", () => {
  const { losses } = written(ONE, (m) => { m.voices[0].patterns.get("a").entries[0].tremolo = 3; });
  assert.deepEqual(losses.map(({ place, code, items }) => [place, code, items]), [["voices[1].patterns.a", "unknown field of a note", 1]]);
});

const readLosses = (text) => codes(textToMeaning(text).losses);

test("the reader names sound effects, the sampler, digi voices and order lists of one song of several", () => {
  assert.deepEqual(readLosses(`${ONE}effects:\n  pew: { priority: 8, steps: [{ freq: 2400, wave: pulse, adsr: [0, 0, 15, 6] }, { gate: false, wait: 3 }] }\n`), ["sound effects"]);
  assert.ok(readLosses(`${HEAD("tempo: 125\n")}sampler:
  defs: { snare: { kit: snare, rate: 16000 } }
voices:
  - { id: 1, instrument: lead, patterns: { a: { groove: "C4 D4 E4 F4" } } }
  - { id: u1, sampler: 0, patterns: { hits: { length: 1, drums: { kit: { s: "sample:snare" }, steps: "s.s." } } } }
timeline: [{ layers: { v1: a, u1: hits } }]
`).includes("Ultimate Audio sampler"));
  assert.ok(readLosses(fs.readFileSync(new URL("../../data/sound/examples/digi_groove.yaml", import.meta.url), "utf8")).includes("digi voices"));
  assert.deepEqual(readLosses(`${HEAD("tempo: 125\n")}${VOICE}songs:
  - { name: A, timeline: [{ layers: { v1: a } }] }
  - { name: B, tracks: { v1: { play: "a b" } } }
`).filter((code) => code.startsWith("order")), ["order lists of one song of several"]);
});

const SONGS = `${HEAD("tempo: 125\n")}voices: [{ id: 1, instrument: lead, patterns: { a: { groove: "C4 D4 E4 F4" }, b: { groove: "G4 A4 B4 C5" } } }]
sections: { intro: { layers: { v1: a } } }
songs:
  - { name: Title, timeline: [intro, { layers: { v1: b } }, { layers: { v1: b } }] }
  - { name: Game, timeline: [{ section: intro, layers: { v1: b } }, { layers: { v1: a } }, { layers: { v1: a } }] }
`;

test("sections of different songs that differ get different names", () => {
  const { text, losses } = writeText(textToMeaning(SONGS));
  assert.deepEqual(losses, []);
  for (const song of [0, 1]) assert.equal(firstDifference(registers(SONGS, { song }), registers(text, { song })), -1, text);
  assert.equal(writeText(textToMeaning(text)).text, text);
});

const order = (text) => textToMeaning(text).voices[0].order.map(({ pattern, count }) => [pattern, count]);
const tracks = (play, loop) => `${HEAD("tempo: 125\n")}${VOICE}tracks: { v1: { play: "${play}", loop_to: ${loop} } }\n`;

test("equal items of an order list are not joined across its loop place, which keeps its item", () => {
  for (const score of [tracks("a a b", 2), tracks("a a b", 3), tracks("a a b b", 4)]) assertSame(score);
  assert.deepEqual(order(writeText(textToMeaning(tracks("a a a", 2))).text), [["a", 1], ["a", 2]]);
});

test("a pattern that slides from the same note is not the transposition of another", () => {
  const p = (note) => `{ groove: [{ note: ${note}, slide_from: C4 }, E4, F4, G4] }`;
  const q = "{ groove: [{ note: D4, slide_from: C4 }, F#4, G4, A4] }";
  assertSame(`${HEAD("tempo: 125\n")}voices: [{ id: 1, instrument: lead, patterns: { a: ${p("C4")}, b: ${q} } }]
timeline: [{ bars: 2, layers: { v1: "a b" } }]
`);
});

test("two fades are not joined into a count, which would drop the fade", () => {
  const m = textToMeaning(ONE);
  m.songs[0].sections[0].play.v1 = [{ pattern: "a", transpose: 0, count: 1 }, { pattern: "a", transpose: 0, count: 1, fade: true }];
  assert.throws(() => writeText(m), /fade/);
});

test("a note with a fermata or a bend is not split at a bar line", () => {
  for (const entry of ["{ note: C4, len: 3, fermata: 1 }", "{ note: C4, len: 3, bend: { to: 2, frames: 6 } }"]) {
    assertSame(`${HEAD("tempo: 125\n")}voices: [{ id: 1, instrument: lead, patterns: { a: { groove: [D4, E4, F4, ${entry}, G4, A4] } } }]
timeline: [{ bars: 2, layers: { v1: a } }]
`);
  }
});

test("swing_unit and call_spacing are read and written", () => {
  // Notes of half a beat, so that the unit of the swing decides which of them are late.
  assertSame(`${HEAD("tempo: 125\nswing: 0.66\nswing_unit: 0.5\n")}${VOICE.replace("{ groove: \"C4 D4 E4 F4\" }", "{ length: 0.5, groove: \"C4 D4 E4 F4 G4 A4 B4 C5\" }")}timeline: [{ layers: { v1: a } }]\n`);
  const spaced = assertSame(`${HEAD("tempo: 125\ncall_rate: 100\ncall_spacing: [1, 3]\n")}${VOICE}timeline: [{ layers: { v1: a } }]\n`);
  assert.match(spaced.text, /^call_spacing: \[1, 3\]$/m);
});

test("an NTSC score may use the note that is above the PAL range", () => {
  const ntsc = written(`${HEAD("tempo: 125\nmode: NTSC\n")}${VOICE}timeline: [{ layers: { v1: a } }]\n`, (m) => { m.voices[0].patterns.get("a").entries[0].pitch = 107; });
  assert.deepEqual(codes(ntsc.losses), []);
  const pal = written(ONE, (m) => { m.voices[0].patterns.get("a").entries[0].pitch = 107; });
  assert.deepEqual(codes(pal.losses), ["pitch outside the playable range"]);
});

test("a pattern that starts with a change and ends in a rest repeats within a section", () => {
  const m = textToMeaning(`${HEAD("tempo: 125\n")}${TWO}timeline: [{ bars: 1, layers: { v1: a } }, { bars: 3, layers: { v1: b } }]\n`);
  m.voices[0].patterns.set("b", { entries: [{ kind: "tie", length: 1, change: { volume: 7 } }, { kind: "attack", length: 0.5, pitch: 64, sound: "lead" }, { kind: "rest", length: 0.5 }] });
  const { text, losses } = writeText(m);
  assert.deepEqual(losses.map(({ code, items }) => [code, items]), [["change where no note sounds", 5]]);
  assert.equal(writeText(textToMeaning(text)).text, text);
});

test("the first repeat of a looping order list gets its own form where it starts silent", () => {
  const m = textToMeaning(TRACKS.replace(VOICE, TWO));
  m.voices[0].patterns.set("b", { entries: [{ kind: "tie", length: 1, change: { volume: 7 } }, { kind: "attack", length: 2, pitch: 64, sound: "lead" }, { kind: "rest", length: 1 }] });
  const { text, losses } = writeText(m);
  assert.deepEqual(losses.map(({ code, items }) => [code, items]), [["change where no note sounds", 1]]);
  assert.match(text, /play: a b b_2, loop_to: 3/);
  assert.equal(writeText(textToMeaning(text)).text, text);
});

test("a bar of silence in an order list keeps its length", () => {
  for (const frames of ["[2]", "[1]", "[1, 2]", "[2, 3]"]) {
    assertSame(`${HEAD(`tempo: { frames: ${frames} }\n`)}${TWO}tracks: { v1: { play: "a - b" } }\n`);
  }
});

test("rows are not shortened where something lasts a number of beats", () => {
  const head = HEAD("tempo: { frames: [2] }\n");
  for (const score of [
    `${head}${TWO.replace("b: { groove:", "b: { fx: { vibrato: { depth: 0.2, rate: 6 } }, groove:")}tracks: { v1: { play: "a b" } }\n`,
    `${head}voices: [{ id: 1, instrument: lead, patterns: { a: { groove: [C4, { note: D4, len: 2, bend: { to: E4, beats: 1 } }] } } }]\ntracks: { v1: { play: a } }\n`,
  ]) {
    const { text } = assertSame(score);
    assert.match(text, /^tempo: \{ frames: \[2\] \}$/m);
  }
});

const TURNS = "{ length: 1, transpositions: [0, 5], groove: \"C4 E4 G4 E4\" }";

test("patterns with transpositions stay apart, equal or transposed", () => {
  for (const b of [TURNS, TURNS.replace("C4 E4 G4 E4", "D4 F#4 A4 F#4")]) {
    assertSame(`${HEAD("tempo: 125\n")}voices: [{ id: 1, instrument: lead, patterns: { a: ${TURNS}, b: ${b} } }]\ntimeline: [{ bars: 4, layers: { v1: "a b" } }]\n`);
  }
});

test("a second form of a pattern does not restart the count of its transpositions", () => {
  const m = textToMeaning(`${HEAD("tempo: 125\n")}${TWO}timeline: [{ layers: { v1: a } }, { bars: 4, layers: { v1: a } }]\n`);
  const pattern = (first) => ({ transpositions: [0, 5], entries: [first, { kind: "attack", length: 1, pitch: 64, sound: "lead" }, { kind: "rest", length: 1 }] });
  m.songs[0].sections[1].play.v1 = [{ pattern: "b", transpose: 0, count: 1 }];
  const pitches = (first) => {
    const meaning = structuredClone(m);
    meaning.voices[0].patterns.set("b", pattern(first));
    const registersOf = registers(writeText(meaning).text, { extra: 0 });
    // The note of each of the four passes, after the bar of the first section: its frequency.
    return [1, 2, 3, 4].map((p) => registersOf[Math.round(96 * p + 63)].slice(0, 4));
  };
  const plain = pitches({ kind: "rest", length: 2 });
  assert.deepEqual(pitches({ kind: "tie", length: 2, change: { volume: 7 } }), plain);
  assert.notEqual(plain[0], plain[1]);
});

test("order lists of several songs are refused with a reason", () => {
  const m = textToMeaning(TRACKS);
  m.songs = [{ name: "A" }, { name: "B" }];
  assert.throws(() => writeText(m), /order lists for one song/);
});

test("an unknown field of anything is a loss", () => {
  const { losses } = written(ONE, (m) => {
    m.foo = 1;
    m.voices[0].foo = 1;
    m.voices[0].patterns.get("a").foo = 1;
    m.songs[0].foo = 1;
    m.songs[0].sections[0].foo = 1;
    m.songs[0].sections[0].play.v1[0].foo = 1;
  });
  assert.deepEqual(codes(losses), ["meaning", "order item", "pattern", "section", "song", "voice"].map((kind) => `unknown field of a ${kind}`));
});

test("a new name of a repeated section does not take one that is in use", () => {
  const score = `${HEAD("tempo: 125\n")}${TWO}timeline: [{ section: part1, layers: { v1: a } }, { layers: { v1: b } }, { layers: { v1: b } }]\n`;
  const { text } = assertSame(score);
  assert.match(text, /part2/);
});

// A trill of the default rate divides 4 beats into 31 strokes. A rounded length adds up to more or less than the bar.
test("a length without a short fraction is written exactly", () => {
  for (const tempo of ["125", "{ frames: [2] }", "{ frames: [6] }"]) {
    // At `frames: [2]` a stroke is one call long: there is no room for a hard restart between two notes.
    const score = `${HEAD(`tempo: ${tempo}\n`).replace("10, 4] }", "10, 4], hard_restart: { frames: 0 } }")}voices: [{ id: 1, instrument: lead, patterns: { a: { length: 4, groove: [{ note: C4, len: 4, trill: 2 }] }, b: { groove: "G4 G4 E4 C4" } } }]
tracks: { v1: { play: "a b" } }
`;
    const out = writeText(textToMeaning(score));
    // 31 strokes, or 31 in rows made shorter.
    assert.match(out.text, /\d\/(31|62|93|124)\b/, out.text);
    assert.deepEqual(out.losses, []);
    assert.equal(firstDifference(registers(score), registers(out.text)), -1, `${tempo}\n${out.text}`);
    assert.equal(writeText(textToMeaning(out.text)).text, out.text);
  }
});

// `spare` is in no play list. `a` needs a second form, because its change sounds on no pass behind the rest.
test("a pattern that no song plays stays beside a second form of another", () => {
  const score = `${HEAD("tempo: 125\n")}voices: [{ id: 1, instrument: lead, patterns: { a: { groove: "C4 D4 E4 F4" }, spare: { groove: "G4 G4 E4 C4" } } }]
timeline: [{ bars: 3, layers: { v1: "a" } }]
`;
  const out = written(score, (m) => {
    const a = m.voices[0].patterns.get("a");
    a.entries = [{ kind: "tie", length: 1, change: { volume: 7 } }, ...a.entries, { kind: "rest", length: 3 }];
  });
  assert.deepEqual(codes(out.losses), ["change where no note sounds"]);
  const patterns = textToMeaning(out.text).voices[0].patterns;
  assert.equal(patterns.size, 2, out.text);
  assert.deepEqual(patterns.get("spare")?.entries, textToMeaning(score).voices[0].patterns.get("spare").entries, out.text);
});

test("a rest after a rest that starts a filter table releases that table", () => {
  const score = `sidsource: 1.9
title: T
tempo: { frames: [6] }
tables:
  filtertable:
    sweep: { steps: [{ cutoff: 500, route: [1] }, { add: 8, frames: 60 }] }
voices:
  - id: 1
    patterns:
      a: { groove: [C4, { note: "-", set: { filtertable: { use: sweep } } }, "-", E4] }
timeline: [{ layers: { v1: a } }]
`;
  assert.deepEqual(assertSame(score).losses, []);
});

test("fractional vibrato and filter times and a single tables_end word round trip", () => {
  const score = `sidsource: 1.9
title: T
speed: 2
tempo: { frames: [6] }
instruments:
  lead:
    waveform: saw
    tables_end: next_attack
    vibrato: { depth_reg: 60, period: 7, rise: 1/2 }
    filtertable: { continue: true, delay: 1/2, wrap: true, steps: [{ add: 40, type: none }] }
voices:
  - id: 1
    instrument: lead
    patterns:
      a: { groove: "C4 - E4 -" }
timeline: [{ layers: { v1: a } }]
`;
  assert.deepEqual(assertSame(score).losses, []);
});

test("a rest behind a rest that starts a filter table stays an entry of its own", () => {
  const text = `${HEAD().replace("1.8", "1.9")}  sweep: { adsr: [1, 6, 10, 4], filtertable: [{ cutoff: 700 }, { add: 2, frames: 120 }] }
voices:
  - { id: 1, instrument: sweep, patterns: { a: { groove: "C4 ~ ~ ~" } } }
  - { id: 2, instrument: lead, patterns: { a: { groove: [{ note: "-", set: { cutoff: 400 } }, "-", C4, "~"] } } }
timeline: [{ layers: { v1: a, v2: a } }]
`;
  const written = writeText(textToMeaning(text));
  assert.deepEqual(written.losses, []);
  assert.equal(firstDifference(registers(text), registers(written.text)), -1, written.text);
});
