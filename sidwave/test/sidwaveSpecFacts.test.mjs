// Statements of data/sound/sidwave.md that were wrong in earlier versions of the specification. The test reads the
// specification, extracts each corrected sentence, and compares the value in it with the behaviour of the parser and
// compiler. Reverting a sentence in the specification therefore fails the test, and so does a change of behaviour.
// Expected values come from the validators or from arithmetic on note numbers (C0 is MIDI 12), not from the text.
import { readFileSync } from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";
import { parseMotif, parseSidwave } from "../src/sidwave.js";
import { hzToSidFrequency, maxSidwaveMidi } from "../src/sidwaveCompiler.js";

const spec = readFileSync(new URL("../data/sound/sidwave.md", import.meta.url), "utf8");
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const noteName = (midi) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
const must = (re, what) => {
  const m = spec.match(re);
  assert.ok(m, `the specification has no sentence for ${what}`);
  return m;
};

const score = (version, extra = "", top = "tempo: 120\n") => `sidwave: "${version}"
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

test("specification: chord symbols and the digit rule match parseMotif", () => {
  const line = must(/chord symbols, expanded to their chord tones in the octave of `root`: (.*)/, "the chord list")[1];
  const listed = [...line.split(". A digit")[0].matchAll(/`([^`]+)`/g)].flatMap((m) => m[1].split("/"));
  for (const wanted of ["Cm6", "Cmaj9"]) assert.ok(listed.includes(wanted), `${wanted} is listed in the specification`);
  for (const bad of ["C6", "C7", "C9"]) assert.ok(!listed.includes(bad), `${bad} is not listed as a chord`);
  for (const symbol of listed) assert.ok(parseMotif(symbol, "C3", "$.motif").length >= 3, `${symbol} expands to at least three notes`);
  assert.match(line, /`C6` and `C7` are the notes C6 and C7 and `C9` is rejected/);
  assert.deepEqual(parseMotif("C6", "C3", "$.motif"), [84]);
  assert.deepEqual(parseMotif("C7", "C3", "$.motif"), [96]);
  assert.throws(() => parseMotif("C9", "C3", "$.motif"), /outside the supported range/);
});

test("specification: player accepts init, and imports are accepted from 1.4 on", () => {
  must(/accepts only `soft_start`, `idle_writes`, `start` and `init`/, "the player keys");
  const init = 'player: { init: [{ reg: "$D40C", value: 15 }] }\n';
  assert.doesNotThrow(() => parseSidwave(score("1.5", init)));
  assert.doesNotThrow(() => parseSidwave(score("1.6", init)));
  assert.throws(() => parseSidwave(score("1.5", 'player: { bogus: 1 }\n')), /bogus/);

  must(/A `sidwave: 1\.4` \(or later\) score may import libraries/, "imports in 1.4 or later");
  must(/library is a SIDWave file with `sidwave: 1\.4`, `1\.5` or `1\.6`/, "library versions");
  must(/`imports` in a document older than `sidwave: 1\.4` is rejected/, "imports in an old document");
  const imports = "imports:\n  - { as: x, from: ./x.yaml }\n";
  const options = { imports: () => ({ score: parseYamlless(), libraries: [] }) };
  function parseYamlless() {
    return { sidwave: "1.4", title: "T", tempo: 120, voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 1, bars: 1, groove: "A4 - C5 -" } } }], instruments: { lead: { waveform: "pulse", adsr: [0, 4, 12, 3] } }, timeline: [{ section: "Main", bars: 2, layers: { v1: "a" } }] };
  }
  for (const version of ["1.4", "1.5", "1.6"]) assert.doesNotThrow(() => parseSidwave(score(version, imports), options), `imports accepted in ${version}`);
  assert.throws(() => parseSidwave(score("1.3", imports), options), /imports require sidwave: 1\.4 or later/);
});

test("specification: the song limits speed 8 (1.5) and tempo 900 (1.6) match validation", () => {
  const speed = must(/`speed` up to (\d+) in `sidwave: 1\.5`/, "the 1.5 speed limit");
  const tempo = must(/`tempo` up to (\d+) in `sidwave: 1\.6`/, "the 1.6 tempo limit");
  const speedTable = must(/from 1 to 4 \(to (\d+) in 1\.5;/, "the speed row");
  const tempoTable = must(/30[\u2013-]220 \(30[\u2013-](\d+) in 1\.6/, "the tempo row");
  // The limits seen by the validator: accepted at the limit, rejected one above it.
  assert.doesNotThrow(() => parseSidwave(score("1.5", "speed: 8\n")));
  assert.throws(() => parseSidwave(score("1.5", "speed: 9\n")), /speed/);
  assert.throws(() => parseSidwave(score("1.4", "speed: 5\n")), /speed/);
  assert.doesNotThrow(() => parseSidwave(score("1.6", "", "tempo: 900\n")));
  assert.throws(() => parseSidwave(score("1.6", "", "tempo: 901\n")), /tempo/);
  assert.throws(() => parseSidwave(score("1.5", "", "tempo: 900\n")), /tempo/);
  assert.equal(Number(speed[1]), 8);
  assert.equal(Number(speedTable[1]), 8);
  assert.equal(Number(tempo[1]), 900);
  assert.equal(Number(tempoTable[1]), 900);
});

test("a frequency of B7 does not fit the 16-bit register on PAL and is clamped, but fits on NTSC", () => {
  const b7 = 440 * 2 ** ((107 - 69) / 12); // MIDI 107 = B7
  assert.equal(hzToSidFrequency(b7, "PAL"), 65535);
  assert.ok(hzToSidFrequency(b7, "NTSC") < 65535);
});
