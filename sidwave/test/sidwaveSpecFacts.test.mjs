// Statements of data/sound/sidwave.md that were wrong in earlier versions of the specification. The test reads the
// specification, extracts each corrected sentence, and compares the value in it with the behaviour of the parser and
// compiler. Reverting a sentence in the specification therefore fails the test, and so does a change of behaviour.
// Expected values come from the validators or from arithmetic on note numbers (C0 is MIDI 12), not from the text.
import { readFileSync } from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";
import { parseChordArp, parseMotif, parseSidwave } from "../src/sidwave.js";
import { hzToSidFrequency, maxSidwaveMidi } from "../src/sidwaveCompiler.js";

const spec = readFileSync(new URL("../data/sound/sidwave.md", import.meta.url), "utf8");
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const noteName = (midi) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
const must = (re, what) => {
  const m = spec.match(re);
  assert.ok(m, `the specification has no sentence for ${what}`);
  return m;
};

const score = (extra = "", top = "tempo: 120\n") => `sidwave: "1.7"
title: T
${top}${extra}voices:
  - { id: 1, instrument: lead, patterns: { a: { length: 1, bars: 1, groove: "A4 - C5 -" } } }
instruments:
  lead: { waveform: pulse, adsr: [0, 4, 12, 3] }
timeline:
  - { section: Main, bars: 2, layers: { v1: a } }
`;

test("specification: the PAL and NTSC note ranges match the 16-bit frequency register", () => {
  assert.equal(maxSidwaveMidi("PAL"), 106);
  assert.equal(maxSidwaveMidi("NTSC"), 107);
  assert.equal(noteName(106), "A#7");
  assert.equal(noteName(107), "B7");
  assert.equal(noteName(12), "C0");
  const highestPal = must(/the highest PAL note is ([A-G]#?\d)/, "the highest PAL note")[1];
  assert.equal(highestPal, noteName(maxSidwaveMidi("PAL")));
  const slide = must(/\(C0\.\.([A-G]#?\d) on PAL, C0\.\.([A-G]#?\d) on NTSC\)/, "the slide start note range");
  assert.equal(slide[1], noteName(maxSidwaveMidi("PAL")));
  assert.equal(slide[2], noteName(maxSidwaveMidi("NTSC")));
  const notes = must(/Notes range from C0 to ([A-G]#?\d)\./, "the note range")[1];
  assert.equal(notes, noteName(107));
});

test("specification: the chord quality table matches the parser, and the digit rule matches parseMotif", () => {
  const table = must(/Chord symbols \(root letter[\s\S]*?\n\n((?:\|.*\n)+)/, "the chord quality table")[1];
  const rows = table.split("\n").filter((row) => row.startsWith("| ") && !row.startsWith("| Quality") && !row.startsWith("| ---"));
  const listed = new Map();
  for (const row of rows) {
    const cells = row.split("|").slice(1, -1).map((c) => c.trim());
    for (let i = 0; i + 1 < cells.length; i += 2) {
      if (cells[i] === "") continue;
      listed.set(cells[i] === "(none)" ? "" : cells[i].replace(/`/g, ""), cells[i + 1].split(" ").map(Number));
    }
  }
  assert.equal(listed.size, 17);
  for (const [quality, tones] of listed) {
    // Chord arpeggios start at the root in octave 3: C3 is MIDI 48.
    const arp = parseChordArp({ chord: `C${quality}` }, "$");
    assert.deepEqual(arp.offsets, tones, `C${quality}`);
    // In a motif, 6, 7 and 9 after the root letter are octaves; every other quality expands to its tones.
    if (!["6", "7", "9"].includes(quality)) assert.deepEqual(parseMotif(`C${quality}`, "C3", "$.motif"), tones.map((t) => 48 + t), `C${quality}`);
  }
  must(/A digit directly after the root letter is an octave number, so `C6` and `C7` are\s+notes/, "the digit rule");
  assert.deepEqual(parseMotif("C6", "C3", "$.motif"), [84]);
  assert.deepEqual(parseMotif("C7", "C3", "$.motif"), [96]);
  assert.throws(() => parseMotif("C9", "C3", "$.motif"), /outside the supported range/);
});

test("specification: player accepts only its keys, and a score accepts imports", () => {
  must(/accepts only `soft_start`, `idle_writes`, `steady_writes` \(1\.8\), `gate_first` \(1\.8\), `gate_last` \(1\.8\), `write_order` \(1\.8\), `write_gap` \(1\.8\), `start` and `init`/, "the player keys");
  assert.doesNotThrow(() => parseSidwave(score('player: { init: [{ reg: "$D40C", value: 15 }] }\n')));
  assert.throws(() => parseSidwave(score("player: { bogus: 1 }\n")), /bogus/);
  const imports = "imports:\n  - { as: x, from: ./x.yaml }\n";
  const options = { imports: () => ({ score: { sidwave: "1.7", title: "T", tempo: 120, voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 1, bars: 1, groove: "A4 - C5 -" } } }], instruments: { lead: { waveform: "pulse", adsr: [0, 4, 12, 3] } }, timeline: [{ section: "Main", bars: 2, layers: { v1: "a" } }] }, libraries: [] }) };
  assert.doesNotThrow(() => parseSidwave(score(imports), options));
});

test("specification: the speed and tempo ranges of the document table match validation, also in songs", () => {
  const speed = must(/\| `speed` \| 1\.\.(\d+) \|/, "the speed row");
  const tempo = must(/\| `tempo` \| 30\.\.(\d+), or a frame grid \|/, "the tempo row");
  assert.equal(Number(speed[1]), 8);
  assert.equal(Number(tempo[1]), 900);
  assert.doesNotThrow(() => parseSidwave(score("speed: 8\n")));
  assert.throws(() => parseSidwave(score("speed: 9\n")), /speed/);
  assert.doesNotThrow(() => parseSidwave(score("", "tempo: 900\n")));
  assert.throws(() => parseSidwave(score("", "tempo: 901\n")), /tempo/);
  assert.throws(() => parseSidwave(score("", "tempo: 29\n")), /tempo/);
  // The song table says "as the document": a song accepts the same limits.
  must(/\| `tempo`, `speed` \| as the document \|/, "the song tempo and speed row");
  const song = (field) => score().replace(/timeline:\n.*\n$/, `songs:\n  - { name: s, ${field}, timeline: [{ bars: 1, layers: { v1: a } }] }\n`);
  assert.doesNotThrow(() => parseSidwave(song("speed: 8")));
  assert.doesNotThrow(() => parseSidwave(song("tempo: 900")));
  assert.throws(() => parseSidwave(song("speed: 9")), /speed/);
});

test("a frequency of B7 does not fit the 16-bit register on PAL and is clamped, but fits on NTSC", () => {
  const b7 = 440 * 2 ** ((107 - 69) / 12); // MIDI 107 = B7
  assert.equal(hzToSidFrequency(b7, "PAL"), 65535);
  assert.ok(hzToSidFrequency(b7, "NTSC") < 65535);
});
