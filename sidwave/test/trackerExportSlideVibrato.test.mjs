// Slides and vibratos (in semitones and in register units, SIDWave 1.6) of the CheeseCutter, SID Factory II, SID-Wizard and Furnace
// exporters, and the tempo of the SID Factory II exporter for an uneven tempo list. Only symbols that exist in the base sources are
// imported, so the tests can run against them and fail by assertion.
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
import { parseFurnace } from "../src/interchange/furnace.js";
import { ctFile, smallSong } from "./helpers/ctFixtures.mjs";
import { smallSf2 } from "./helpers/sf2Fixtures.mjs";

const score = (instrument, version = "1.6") => parseSidwave(`sidwave: "${version}"
title: T
tempo: 120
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
  const doc = score("{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: -3, speed: 6 } }", "1.4");
  for (const [format, run] of Object.entries(exporters)) {
    const result = run(doc);
    assert.ok(!codes(result).includes("slide.dropped"), `${format}: the slide is not dropped (${codes(result)})`);
    assert.ok(codes(result).includes("bend.approximated"), `${format}: the slide is reported as approximate`);
  }
});

test("a slide that starts above the note is written as steps below the note where the format holds negative offsets", () => {
  const doc = score("{ waveform: saw, adsr: [0, 4, 12, 3], slide: { depth: 3, speed: 6 } }", "1.4");
  assert.ok(!codes(exporters.sf2(doc)).includes("slide.dropped"));
  assert.ok(codes(exporters.cheesecutter(doc)).includes("slide.dropped"), "a CheeseCutter wave table adds semitones only upwards");
});

test("a slide in register units is written as wave table steps in every format that holds pitch steps", () => {
  const doc = score("{ waveform: saw, adsr: [0, 4, 12, 3], slide: { add: 24 } }");
  for (const format of ["sf2", "sidwizard", "furnace"]) {
    const result = exporters[format](doc);
    assert.ok(!codes(result).includes("slide.dropped"), format);
    assert.ok(codes(result).includes("bend.approximated"), `${format}: the slide is reported as approximate`);
  }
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
  const doc = score("{ waveform: pulse, pulse_width: 0.5, adsr: [0, 4, 12, 3], vibrato: { depth: 0.5, rate: 5, delay: 6 } }", "1.4");
  const bytes = exportSwm(doc).bytes;
  const instrument = parseSwm(bytes).instruments[0];
  assert.notEqual(instrument.data[5], 0, "the vibrato byte");
  assert.equal(instrument.data[6], 6, "the delay in calls");
  const back = importSwm(bytes).yaml;
  const vibrato = yaml.parse(back).instruments.i1.vibrato;
  assert.ok(vibrato, "the importer reads the instrument vibrato");
  assert.ok(Math.abs(vibrato.depth - 0.5) < 0.2, `depth ${vibrato.depth}`);
  assert.ok(Math.abs(vibrato.rate - 5) < 1, `rate ${vibrato.rate}`);
  assert.equal(vibrato.delay, 6);
});

test("SID Factory II keeps the tempo of a song with an uneven tempo list", () => {
  // A score with the tempo of a bar of 4, 4, 6 frame rows (162.57 and 158.29 BPM in alternate bars).
  const tempos = [162.5661, 158.288].map((bpm, i) => `  - { section: S${i}, bars: 1, tempo: ${bpm}, layers: { v1: a } }`).join("\n");
  const doc = parseSidwave(`sidwave: "1.4"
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
  const doc = parseSidwave(`sidwave: "1.6"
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
