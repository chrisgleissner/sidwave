// Slides and vibratos (in semitones and in register units, SIDWave) of the CheeseCutter, SID Factory II, SID-Wizard and Furnace
// exporters, and the tempo of the SID Factory II exporter for an uneven tempo list.
import test from "#test/runner";
import assert from "#test/assert";
import yaml from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { exportCheeseCutter } from "../src/interchange/cheesecutterExport.js";
import { exportSf2 } from "../src/interchange/sf2Export.js";
import { importSf2 } from "../src/interchange/sf2Import.js";
import { exportSwm } from "../src/interchange/swmExport.js";
import { importSwm } from "../src/interchange/swmImport.js";
import { parseSwm } from "../src/interchange/swm.js";
import { exportFurnace } from "../src/interchange/furnaceExport.js";
import { importFurnace } from "../src/interchange/furnaceImport.js";
import { parseFurnace } from "../src/interchange/furnace.js";
import { exportGoatTracker } from "../src/interchange/goattrackerExport.js";
import { importGoatTracker } from "../src/interchange/goattrackerImport.js";
import { CT, parseCheeseCutter } from "../src/interchange/cheesecutter.js";
import { cell, parseSf2, readOrderList, readSequence } from "../src/interchange/sf2.js";
import { driver11Tables } from "../src/interchange/sf2Import.js";
import { ctFile, smallSong } from "./helpers/ctFixtures.mjs";
import { smallSf2 } from "./helpers/sf2Fixtures.mjs";

const score = (instrument, tempo = 120) => parseSidwave(`sidwave: "1.7"
title: T
tempo: ${tempo}
instruments:
  lead: ${instrument}
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: 1, groove: "C4 ~ ~ ~ E4 ~ ~ ~" } } }
timeline:
  - { section: Main, bars: 2, layers: { v1: a } }
`);

const exporters = {
  cheesecutter: (doc) => exportCheeseCutter(doc, { driver: ctFile(smallSong()) }),
  sf2: (doc) => exportSf2(doc, { driver: smallSf2() }),
  sidwizard: (doc) => exportSwm(doc),
  furnace: (doc) => exportFurnace(doc),
};
const codes = (result) => (result.losses ?? result.report?.losses ?? []).map((l) => (typeof l === "string" ? l : l.code));
const lossTexts = (result) => (result.losses ?? result.report?.losses ?? []).map((l) => (typeof l === "string" ? l : l.message));

test("a slide in semitones is written as wave table steps (or reported once as approximate), not dropped, in every format", () => {
  const doc = score("{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: -3, speed: 6 } }");
  for (const [format, run] of Object.entries(exporters)) {
    const result = run(doc);
    assert.ok(!codes(result).includes("slide.dropped"), `${format}: the slide is not dropped (${codes(result)})`);
    assert.ok(codes(result).includes("bend.approximated"), `${format}: the slide is reported as approximate`);
  }
});

test("a slide that starts above the note is written as steps below the note where the format holds negative offsets", () => {
  const doc = score("{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: 3, speed: 6 } }");
  assert.ok(!codes(exporters.sf2(doc)).includes("slide.dropped"));
  assert.ok(codes(exporters.cheesecutter(doc)).includes("slide.dropped"), "a CheeseCutter wave table adds semitones only upwards");
});

test("a slide in register units is a slide command in SID Factory II, CheeseCutter and GoatTracker and wave table steps elsewhere", () => {
  for (const add of [24, -300]) {
    const doc = score(`{ waveform: saw, adsr: [0, 4, 12, 3], slide: { add: ${add} } }`);
    for (const [format, run] of Object.entries(exporters)) assert.ok(!codes(run(doc)).includes("slide.dropped"), format);
    for (const format of ["sidwizard", "furnace"]) assert.ok(codes(exporters[format](doc)).includes("bend.approximated"), `${format}: the slide is reported as approximate`);
    for (const format of ["sf2", "cheesecutter"]) assert.ok(!codes(exporters[format](doc)).includes("bend.approximated"), `${format}: the command holds the slide exactly`);
    const sf2 = parseSf2(exporters.sf2(doc).bytes), commands = driver11Tables(sf2).cmd;
    assert.deepEqual([0, 1, 2].map((c) => cell(sf2, commands, 0, c)), [0, (add >> 8) & 255, add & 255], "command T0 with the signed value");
    assert.ok(readSequence(sf2, readOrderList(sf2, 0).entries[0].sequence).some((e) => e.note > 0 && e.note < 0x70 && e.command === 0), "the note carries the command");
    const ct = parseCheeseCutter(exporters.cheesecutter(doc).bytes), table = ct.pointers[CT.OFS.commandTable];
    assert.deepEqual([0, 0x40, 0x80].map((o) => ct.image[table + o + 1]), [add > 0 ? 0 : 1, Math.abs(add) >> 8, Math.abs(add) & 255], "command 1 slides up or down");
    const gt = exportGoatTracker(doc);
    assert.ok(!codes(gt).some((c) => c.startsWith("slide.")), "a wavetable command that repeats holds the slide");
    const back = Object.values(yaml.parse(importGoatTracker(gt.bytes).yaml).instruments)[0];
    assert.deepEqual(back.slide, { add });
  }
});

/** Semitones over the note per player call of the wave program of the first instrument of a score. */
const pitches = (text, calls) => {
  const inst = Object.values(yaml.parse(text).instruments)[0];
  const steps = inst.wavetable, out = [];
  for (let i = 0; out.length < calls;) {
    for (let k = 0; k < (steps[i].calls ?? steps[i].frames ?? 1) && out.length < calls; k++) out.push([steps[i].wave, Number(steps[i].note ?? 0)]);
    i = i === steps.length - 1 ? inst.loop ?? i : i + 1;
  }
  return out;
};

test("a slide of an instrument with its own wave program moves the steps of the program and leaves its loop in phase", () => {
  const arpeggio = "wavetable: [{ note: '+0', frames: 2 }, { note: '+4', frames: 2 }, { note: '+7', frames: 2 }], loop: 0";
  const importers = { sidwizard: importSwm, goattracker: importGoatTracker, furnace: importFurnace };
  const writers = { ...exporters, goattracker: (doc) => exportGoatTracker(doc) };
  for (const [depth, sign] of [[3, -1], [-3, 1]]) {
    const doc = score(`{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: ${depth}, speed: 6 }, ${arpeggio} }`, 125.3114);
    for (const [format, read] of Object.entries(importers)) {
      const result = writers[format](doc);
      assert.ok(!codes(result).includes("slide.dropped"), `${format}: ${codes(result)}`);
      // The slide covers 3, 3, 2, 2, 1, 1 semitones while the program plays +0, +0, +4, +4, +7, +7; then the program goes on alone.
      const expected = [0, 0, 4, 4, 7, 7].map((x, i) => x + sign * [3, 3, 2, 2, 1, 1][i]).concat([0, 0, 4, 4, 7, 7, 0, 0, 4, 4, 7, 7]);
      assert.deepEqual(pitches(read(result.bytes).yaml, 18).map(([, note]) => note), expected, format);
    }
  }
  const above = score(`{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: -3, speed: 6 }, ${arpeggio} }`);
  const below = score(`{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: 3, speed: 6 }, ${arpeggio} }`);
  for (const format of ["sf2", "cheesecutter"]) {
    assert.ok(!codes(exporters[format](above)).includes("slide.dropped"), `${format}: steps above the note`);
    assert.ok(codes(exporters[format](below)).includes("slide.dropped"), `${format}: the wave table has no steps below the note`);
    assert.ok(!codes(exporters[format](below)).includes("wavetable.dropped"), `${format}: the program itself is kept`);
  }
});

test("a wave program that ends in the middle of a slide holds its last step, and a program that cannot be combined keeps its steps", () => {
  const noise = score("{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: 2, speed: 4 }, wavetable: [{ wave: noise, frames: 1 }, { wave: pulse, frames: 1 }, { wave: saw }] }");
  assert.deepEqual(pitches(importSwm(exporters.sidwizard(noise).bytes).yaml, 6), [["noise", -2], ["pulse", -2], ["saw", -1], ["saw", -1], ["saw", 0], ["saw", 0]]);
  // A slide of 60 calls over a looping program: the loop starts beyond the rows that a SID-Wizard table can jump to.
  const long = score("{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: 24, speed: 60 }, wavetable: [{ note: '+0', frames: 1 }, { note: '+7', frames: 1 }], loop: 0 }");
  assert.ok(codes(exporters.sidwizard(long)).includes("slide.dropped"));
  assert.deepEqual(pitches(importSwm(exporters.sidwizard(long).bytes).yaml, 4).map(([, n]) => n), [0, 7, 0, 7]);
  // GoatTracker: a register slide starts after the steps of a table without a loop; a glide inside the table cannot take a slide.
  const register = exportGoatTracker(score("{ waveform: saw, adsr: [0, 4, 12, 3], slide: { add: -24 }, wavetable: [{ wave: noise, frames: 1 }, { wave: saw }] }"));
  assert.ok(codes(register).includes("slide.approximated"));
  assert.deepEqual(Object.values(yaml.parse(importGoatTracker(register.bytes).yaml).instruments)[0].slide, { add: -24 });
  const glide = exportGoatTracker(score("{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: 2, speed: 4 }, wavetable: [{ note: '+0', slide_to: '+5', frames: 6 }, { note: '+5' }] }"));
  assert.ok(codes(glide).includes("slide.dropped"));
});

test("a vibrato in register units is converted for each format instead of being dropped", () => {
  const doc = score("{ waveform: pulse, pulse_width: 0.5, adsr: [0, 4, 12, 3], vibrato: { depth_reg: 40, rate: 2.088521 } }");
  for (const [format, run] of Object.entries(exporters)) {
    const result = run(doc);
    assert.ok(!codes(result).includes("vibrato.dropped"), `${format}: the vibrato is not dropped (${codes(result)})`);
    assert.ok(lossTexts(result).some((t) => /register units/.test(t)), `${format}: the conversion is reported`);
  }
});

test("SID-Wizard writes the vibrato of an instrument and reads it back with its depth, rate and delay", () => {
  const doc = score("{ waveform: pulse, pulse_width: 0.5, adsr: [0, 4, 12, 3], vibrato: { depth: 0.5, rate: 5, delay: 6 } }");
  const bytes = exportSwm(doc).bytes;
  const instrument = parseSwm(bytes).instruments[0];
  assert.notEqual(instrument.data[5], 0, "the vibrato byte");
  assert.equal(instrument.data[6], 6, "the delay in calls");
  const back = importSwm(bytes).yaml;
  const vibrato = yaml.parse(back).instruments.i1.vibrato;
  assert.ok(vibrato, "the importer reads the instrument vibrato");
  assert.ok(Math.abs(vibrato.depth - 0.5) < 0.1, `depth ${vibrato.depth}`);
  assert.ok(Math.abs(vibrato.rate - 5) < 1, `rate ${vibrato.rate}`);
  assert.equal(vibrato.delay, 6);
});

test("SID Factory II keeps the tempo of a song with an uneven tempo list", () => {
  // A score with the tempo of a bar of 4, 4, 6 frame rows (162.57 and 158.29 BPM in alternate bars).
  const tempos = [162.5661, 158.288].map((bpm, i) => `  - { section: S${i}, bars: 1, tempo: ${bpm}, layers: { v1: a } }`).join("\n");
  const doc = parseSidwave(`sidwave: "1.7"
title: T
tempo: 162.5661
instruments:
  lead: { waveform: saw, adsr: [0, 4, 12, 3] }
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: 0.25, groove: "C4 ~ E4 ~ G4 ~ C5 ~ C4 ~ E4 ~ G4 ~ C5 ~" } } }
timeline:
${tempos}
${tempos.replace(/S(\d)/g, "T$1")}
`);
  const back = importSf2(exportSf2(doc, { driver: smallSf2() }).bytes).yaml;
  // The importer writes `tempo: <bpm>` or a frame grid (`tempo: { frames }`); `song.tempo` is the BPM in both cases.
  const mean = parseSidwave(back).song.tempo;
  assert.ok(Math.abs(mean / 160.4 - 1) < 0.03, `read back as ${mean} BPM`);
});

test("a document with a frame grid is exported with its own row lengths by SID Factory II and CheeseCutter", () => {
  const doc = parseSidwave(`sidwave: "1.7"
title: T
tempo: { frames: [3, 3, 5] }
instruments:
  lead: { waveform: saw, adsr: [0, 4, 12, 3] }
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: 1, groove: "C4 E4 G4 C5 C4 E4 G4 C5" } } }
timeline:
  - { section: Main, bars: 4, layers: { v1: a } }
`);
  const sf2 = exportSf2(doc, { driver: smallSf2() });
  assert.ok(Math.abs(sf2.framesPerRow - 11 / 3) < 1e-9, `${sf2.framesPerRow} frames per row`);
  assert.equal(sf2.maxTimingErrorFrames, 0);
  const ct = exportCheeseCutter(doc, { driver: ctFile(smallSong()) });
  assert.ok(Math.abs(ct.framesPerRow - 11 / 3) < 1e-9, `${ct.framesPerRow} frames per row`);
});
