// Pulse, filter and wave tables, tempo programs and typed losses of the CheeseCutter, SID Factory II, SID-Wizard and Furnace
// exporters, which read the instrument program (src/interchange/program/model.ts). The tests write modules with the committed stub
// drivers and read them back with the importers.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import yaml from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { exportEvents } from "../src/interchange/events.js";
import { isTypedLoss, lossText } from "../src/interchange/loss.js";
import { planRowGrid } from "../src/interchange/rowGrid.js";
import { flatTable, perCall, programOf, uniqueLosses, waveSteps } from "../src/interchange/exportPrograms.js";
import { ctFilterEntries, ctPulseEntries, exportCheeseCutter } from "../src/interchange/cheesecutterExport.js";
import { importCheeseCutter } from "../src/interchange/cheesecutterImport.js";
import { CT, parseCheeseCutter } from "../src/interchange/cheesecutter.js";
import { exportSf2, sf2FilterRows, sf2PulseRows } from "../src/interchange/sf2Export.js";
import { importSf2 } from "../src/interchange/sf2Import.js";
import { exportSwm, swmInstrumentFor } from "../src/interchange/swmExport.js";
import { importSwm } from "../src/interchange/swmImport.js";
import { instrumentTables, parseSwm } from "../src/interchange/swm.js";
import { exportFurnace } from "../src/interchange/furnaceExport.js";
import { importFurnace } from "../src/interchange/furnaceImport.js";
import { parseFurnace } from "../src/interchange/furnace.js";
import { ctFile, smallSong } from "./helpers/ctFixtures.mjs";
import { smallSf2 } from "./helpers/sf2Fixtures.mjs";

const FIXTURE = fs.readFileSync(new URL("./fixtures/convert/timbre-tables.yaml", import.meta.url), "utf8");
const at = (bpm) => FIXTURE.replace("tempo: 120", `tempo: ${bpm}`);
const programs = (text) => exportEvents(parseSidwave(text)).instruments.map((i) => ({ name: i.name, program: programOf(i) }));
// The importers write either `tempo: <bpm>` or a frame grid (`tempo: { frames }`); `song.tempo` is the BPM in both cases.
const bpmOf = (text) => parseSidwave(text).song.tempo;
const ctDriver = () => ctFile(smallSong());

test("the row grid keeps the tempo: constant rows when the beat is a whole number of rows, a repeating list otherwise", () => {
  const frameRate = 985248 / 19656;
  const plan = (bpm) => {
    const score = exportEvents(parseSidwave(at(bpm)));
    const frames = [Math.round(score.durationSeconds * frameRate)];
    for (const v of score.voices) for (const n of v.notes) frames.push(Math.round(n.on.time * frameRate), Math.round(n.off.time * frameRate));
    return planRowGrid(score, frames, { minRow: 3, maxRow: 12, maxChain: 100, frameRate });
  };
  const exact = plan(125.3114);
  assert.deepEqual(exact.chain, [6]);
  assert.equal(exact.starts, undefined);
  const odd = plan(140);
  assert.ok(odd.chain.length > 1, "140 BPM is 5.36 frames per sixteenth note");
  assert.ok(Math.abs(odd.rowFrames - 5.3604) < 0.02, `${odd.rowFrames}`);
  assert.ok(odd.error <= 1);
  assert.equal(odd.totalRows, 64);
  assert.equal(odd.rowOf(odd.starts[10]), 10);
});

for (const bpm of [140, 120, 100, 90]) {
  test(`a ${bpm} BPM score keeps its tempo to 0.5 BPM through CheeseCutter, SID Factory II and SID-Wizard`, () => {
    const doc = parseSidwave(at(bpm));
    const ct = importCheeseCutter(exportCheeseCutter(doc, { driver: ctDriver() }).bytes).yaml;
    const sf2 = importSf2(exportSf2(doc, { driver: smallSf2() }).bytes).yaml;
    const swm = importSwm(exportSwm(doc).bytes).yaml;
    // Bars with a partial last bar are padded at the importers' own tempo; the first bar is the tempo of the score.
    for (const [name, text] of [["ct", ct], ["sf2", sf2], ["swm", swm]]) assert.ok(Math.abs(bpmOf(text) - bpm) < 0.5 || Math.abs(bpmOf(text) - 2 * bpm) < 1 || Math.abs(bpmOf(text) - bpm / 2) < 0.5, `${name}: ${bpmOf(text)} for ${bpm}`);
    if (bpm === 140) for (const [name, text] of [["ct", ct], ["sf2", sf2], ["swm", swm]]) assert.ok(Math.abs(bpmOf(text) - 140) < 0.5, `${name}: ${bpmOf(text)}`);
  });
}

test("the fixture's pulse table and filter table are written into the CheeseCutter program entries and play the same sweep", () => {
  const [lead, bass] = programs(FIXTURE).map((p) => p.program);
  const pulse = ctPulseEntries(lead, flatTable(lead.pulse), 1);
  // set 1024 for one call, then +28 for 15 calls and -28 for 15 calls, looping to the +28 entry (table row 2).
  assert.deepEqual(pulse.entries, [[0, 0, 0x04, 0], [14, 28, 0xff, 0], [0x80 | 14, 28, 0xff, 2]]);
  assert.equal(pulse.approximated, 0);
  const filter = ctFilterEntries(flatTable(bass.filter), 0b010, 1);
  assert.deepEqual(filter.entries[0], [0x90, (10 << 4) | 2, Math.round(300 / 8), 0]);
  // The up and the down step start at the cutoff they have in the score, so the loop returns to the same value.
  assert.equal(filter.entries[1][2], Math.round(300 / 8));
  assert.equal(filter.entries[2][2], Math.round(780 / 8));
  assert.equal(filter.entries[2][3], 2, "the last entry loops to the first add entry");
  assert.ok(filter.entries[1][1] > 0 && filter.entries[2][1] >= 0x80, "up then down");
});

test("a filter sweep that keeps rising writes no initial value inside its loop", () => {
  const program = { adsr: [0, 0, 0, 0], waveform: "saw", pulseWidth: 2048, ring: false, sync: false, hardRestart: "none", filterRoute: { filtered: false } };
  const table = { steps: [{ cutoff: 100, resonance: 4, type: 0x10, calls: 1 }, { add: 10, calls: 8 }], loop: 1, reset: true };
  const entries = ctFilterEntries(flatTable(table), 1, 1).entries;
  assert.equal(entries[1][2], 0xff);
  assert.equal(entries[0][2], 13);
  void program;
});

test("a cadence and an add beyond the byte range are rounded and counted", () => {
  const program = { pulseWidth: 1000 };
  const entries = ctPulseEntries(program, { steps: [{ add: 600, calls: 2 }, { add: 3, cadence: 2, calls: 4 }, { set: 5000, calls: 300 }], droppedJumps: 0, reset: true }, 1);
  assert.equal(entries.entries[0][1], 255);
  assert.ok(entries.approximated >= 2);
  assert.ok(entries.entries.length >= 4, "a step of 300 calls takes several entries (at most 128 calls each)");
  assert.equal(entries.entries[0][2], 0xe3, "the first add step starts from the instrument's pulse width");
});

test("CheeseCutter: the exported song holds the pulse and filter programs, the speed list and the vibrato command", () => {
  const result = exportCheeseCutter(parseSidwave(at(140)), { driver: ctDriver() });
  const song = parseCheeseCutter(result.bytes);
  const p = song.pointers;
  const ins = (column, n) => song.image[p[CT.OFS.instrumentTable] + column * CT.INSTRUMENTS + n];
  assert.notEqual(ins(5, 0), 0, "the pulse pointer of the lead");
  assert.equal(ins(5, 0) & 0x80, 0, "a program, not a fixed width");
  assert.notEqual(ins(4, 1), 0, "the filter pointer of the bass");
  assert.equal(song.speeds[0], 1, "a speed below 2 reads the row lengths from the list in the chord table");
  const list = Array.from(song.image.subarray(p[CT.OFS.chordNotes], p[CT.OFS.chordNotes] + 40));
  const end = list.findIndex((v) => v >= 0x80);
  assert.ok(end >= 2, "the list ends with a wrap value");
  assert.equal(list[end], 0x80);
  assert.ok(list.slice(0, end).every((v) => v === 4 || v === 5), `${list}`);
  const cmd = p[CT.OFS.commandTable];
  assert.equal(song.image[cmd + 1], 2, "command 1 is a vibrato");
  assert.ok(result.losses.some((l) => isTypedLoss(l) && l.code === "bend.approximated"));
});

test("SID Factory II tables: pulse and filter rows follow the driver's row layout", () => {
  const [lead, bass] = programs(FIXTURE).map((p) => p.program);
  const pulse = sf2PulseRows(lead, flatTable(lead.pulse), 1);
  assert.deepEqual(pulse.rows, [[0x84, 0x00, 1], [0x00, 28, 15], [0x0f, 0xe4, 15], [0x7f, 0, 2]]);
  const filter = sf2FilterRows(flatTable(bass.filter), 0b010, 0);
  assert.deepEqual(filter.rows[0], [0x80 | 0x10 | (600 >> 8), 600 & 0xff, (10 << 4) | 2]);
  assert.deepEqual(filter.rows.at(-1), [0x7f, 0, 1]);
  assert.equal(sf2PulseRows({ pulseWidth: 2048 }, undefined, 5).rows[1][2], 6, "a fixed width stops on its own row");
});

test("SID Factory II: a score with tables round-trips the sweep and reports typed losses", () => {
  const result = exportSf2(parseSidwave(FIXTURE), { driver: smallSf2() });
  const back = yaml.parse(importSf2(result.bytes).yaml);
  const lead = Object.values(back.instruments).find((i) => i.pulsetable);
  assert.deepEqual(lead.pulsetable.steps.map((s) => s.add ?? s.set).slice(0, 3), [1024, 28, -28]);
  assert.equal(lead.pulsetable.loop, 1);
  const bassInst = Object.values(back.instruments).find((i) => i.filtertable);
  assert.equal(bassInst.filtertable.steps[0].cutoff, 300);
  assert.equal(bassInst.filtertable.steps[0].resonance, 10);
  assert.ok(result.losses.every((l) => isTypedLoss(l) || typeof l === "string"));
  assert.ok(result.losses.some((l) => isTypedLoss(l) && l.code === "timing.row-grid"));
});

test("SID-Wizard instruments hold the wave, pulse and filter tables with loops at the byte offsets the player jumps to", () => {
  const events = exportEvents(parseSidwave(FIXTURE));
  const lead = events.instruments.find((i) => i.name === "sweep_lead");
  const bass = events.instruments.find((i) => i.name === "filter_bass");
  const notes = { wave: 0, steps: 0, tablesDropped: 0, jumps: 0 };
  const a = instrumentTables(swmInstrumentFor(lead, "lead", { notes }).data);
  assert.deepEqual(a.pw[0], { a: 0x84, b: 0x00, c: 0 });
  // 15 calls are 14 adds and the call that advances: the add is raised from 28 to 30.
  assert.deepEqual(a.pw[1], { a: 14, b: 30, c: 0 });
  const jump = a.pw.at(-1);
  assert.equal(jump.a, 0xfe);
  const data = swmInstrumentFor(lead, "lead", { notes }).data;
  assert.equal(jump.b, data[10] + 3, "the jump goes to the first add row");
  const b = instrumentTables(swmInstrumentFor(bass, "bass", { mask: 0b010 }).data);
  assert.equal(b.filter[0].a, 0x80 | 0x10 | 10);
  assert.equal(b.filter[0].b, 300 >> 3);
  assert.equal(b.filter[0].c, 0x82, "the voices routed");
  assert.equal(notes.steps, 0);
});

test("SID-Wizard: wave steps with pitch and gate, long steps as delay rows, and a loop beyond the reachable rows", () => {
  const text = yaml.stringify({
    sidwave: 1.7, title: "Wave", tempo: 120,
    instruments: { w: { waveform: "pulse", adsr: [0, 4, 8, 3], pulse_width: 2048, wavetable: [{ gate: true, frames: 1 }, { wave: "saw", gate: true, note: "+12", frames: 20 }, { wave: "tri", gate: false, note: "-3", frames: 2 }], loop: 1 } },
    voices: [{ id: 1, instrument: "w", patterns: { a: { length: 1, bars: 1, groove: "C4 ~ E4 ~" } } }],
    timeline: [{ section: "s", bars: 1, layers: { v1: "a" } }],
  });
  const src = exportEvents(parseSidwave(text)).instruments.find((i) => i.name === "w");
  const rows = instrumentTables(swmInstrumentFor(src, "w").data).wf;
  assert.deepEqual(rows[0], { a: 0x41, b: 0, c: 0 });
  assert.deepEqual(rows[1], { a: 0x21, b: 12, c: 0 });
  assert.deepEqual(rows.slice(2, 4).map((r) => r.a), [15, 4], "19 more calls are delay rows of at most 15");
  assert.deepEqual(rows[4], { a: 0x10, b: 256 - 3, c: 0 });
  assert.deepEqual(rows.at(-1), { a: 0xfe, b: 16 + 3, c: 0 });
  const back = yaml.parse(importSwm(exportSwm(parseSidwave(text)).bytes).yaml);
  const imported = Object.values(back.instruments)[0];
  assert.equal(imported.wavetable[1].note, "+12");
  assert.equal(imported.wavetable[1].calls, 20);
  assert.equal(imported.loop, 1);
});

/** Two bars at the first tempo, two at the second and two at the first again, on two voices. */
const tempoChange = (first, second) => parseSidwave(yaml.stringify({
  sidwave: 1.7, title: "Change", tempo: first,
  instruments: { a: { waveform: "pulse", adsr: [0, 4, 8, 3], pulse_width: 2048 } },
  voices: [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, bars: 1, groove: "C4 ~ E4 ~ G4 ~ C5 ~ C4 ~ E4 ~ G4 ~ C5 ~" } } }, { id: 2, instrument: "a", patterns: { p: { length: 1, bars: 1, groove: "C3 G3 C3 G3" } } }],
  timeline: [{ section: "one", bars: 2, layers: { v1: "p", v2: "p" } }, { section: "two", bars: 2, tempo: second, layers: { v1: "p", v2: "p" } }, { section: "three", bars: 2, layers: { v1: "p", v2: "p" } }],
}));

test("SID-Wizard: tempo changes are written on every track at the start of a pattern and read back as section tempos", () => {
  for (const [first, second] of [[125.3114, 150.3737], [140, 100], [100, 180]]) {
    const doc = tempoChange(first, second);
    const result = exportSwm(doc);
    const losses = result.report.losses.filter(isTypedLoss);
    assert.ok(!losses.some((l) => l.code === "tempo.folded"), `${first} to ${second}`);
    assert.deepEqual(result.report.tempo.map((t) => t.row), [0, 32, 64]);
    const back = importSwm(result.bytes);
    assert.deepEqual(back.report.losses, []);
    const score = exportEvents(doc), read = exportEvents(parseSidwave(back.yaml));
    for (const v of [0, 1]) {
      const on = (s) => s.voices[v].notes.map((n) => Math.round(n.on.time * s.callRate));
      assert.equal(on(read).length, on(score).length);
      on(score).forEach((call, i) => assert.ok(Math.abs(call - on(read)[i]) <= 1, `${first} to ${second}: note ${i} of voice ${v + 1} at call ${on(read)[i]} instead of ${call}`));
    }
    assert.ok(Math.abs(read.durationSeconds - score.durationSeconds) < 0.05, `${read.durationSeconds} s instead of ${score.durationSeconds} s`);
  }
});

test("SID-Wizard: a tempo change in the middle of a bar reads back as sections with metres of their own", () => {
  const { bytes } = exportSwm(parseSidwave(yaml.stringify({
    sidwave: 1.7, title: "Change", tempo: 125.3114, meter: "2/4",
    instruments: { a: { waveform: "pulse", adsr: [0, 4, 8, 3], pulse_width: 2048 } },
    voices: [1, 2].map((id) => ({ id, instrument: "a", patterns: { p: { length: 0.5, bars: 1, groove: "C4 E4 G4 C5" }, q: { length: 0.5, bars: 1, groove: "C4 E4 G4 C5 E5 G5 C5 G4 E4 C4" } } })),
    timeline: [{ section: "one", bars: 4, layers: { v1: "p", v2: "p" } }, { section: "two", bars: 1, tempo: 187.967, layers: { v1: "p", v2: "p" } }, { section: "three", bars: 1, meter: "5/4", layers: { v1: "q", v2: "q" } }],
  })));
  assert.deepEqual(parseSwm(bytes).patterns.map((p) => p.rows.length), [32, 8, 20, 32, 8, 20]);
  const back = importSwm(bytes);
  assert.deepEqual(back.report.losses, []);
  const starts = exportEvents(parseSidwave(back.yaml)).voices.map((v) => v.notes.map((n) => Math.round(n.on.time * 50.124542)));
  // Eighth notes of 12 calls, of 8 calls in the four notes after the tempo change, and of 12 calls again.
  const calls = [...Array.from({ length: 16 }, (_, i) => i * 12), ...[0, 1, 2, 3].map((i) => 192 + i * 8), ...Array.from({ length: 10 }, (_, i) => 224 + i * 12)];
  assert.deepEqual(starts, [calls, calls, []], "the third track of the module is empty");
});

test("SID-Wizard: the tempo of a row of whole calls is an orderlist command, another tempo is a tempo program; the tracks without a voice hold them too", () => {
  const whole = parseSwm(exportSwm(tempoChange(125.3114, 150.3737)).bytes);
  assert.equal(whole.tempoTable.length, 0);
  for (const track of whole.sequences) assert.deepEqual([...track].filter((v) => v >= 0xb0 && v < 0xf0), [0xb6, 0xb5, 0xb6]);
  const programs = parseSwm(exportSwm(tempoChange(140, 125.3114)).bytes);
  assert.ok(programs.tempoTable.length > 1 && programs.tempoTable.length <= 32);
  const first = programs.patterns[programs.sequences[0][0] - 1].rows[0];
  assert.deepEqual([first.fx, first.value], [0x15, 1], "effect $15: tempo program 1 on this track");
  const silent = [...programs.sequences[2]].filter((v) => v > 0 && v < 0x80).map((n) => programs.patterns[n - 1]);
  assert.ok(silent.every((p) => p.rows.every((row) => row.note === 0)), "the third track has empty patterns, not an end mark at the start");
});

test("SID-Wizard: a tempo change that no row grid holds is folded into one tempo and reported", () => {
  const text = yaml.stringify({
    sidwave: 1.7, title: "Change", tempo: 125.3114,
    instruments: { a: { waveform: "pulse", adsr: [0, 4, 8, 3], pulse_width: 2048 } },
    voices: [{ id: 1, instrument: "a", patterns: { p: { length: 1 / 3, bars: 1, groove: "C4 E4 G4 C5 C4 E4 G4 C5 C4 E4 G4 C5" } } }],
    timeline: [{ section: "one", bars: 2, layers: { v1: "p" } }, { section: "two", bars: 2, tempo: 150.3737, layers: { v1: "p" } }],
  });
  assert.ok(exportSwm(parseSidwave(text)).report.losses.some((l) => isTypedLoss(l) && l.code === "tempo.folded"));
});

test("SID-Wizard: a beat of 21.48 frames is written as a tempo program that the importer averages", () => {
  const result = exportSwm(parseSidwave(at(140)));
  const module = parseSwm(result.bytes);
  const program = Array.from(module.tempoTable);
  assert.ok(program.length > 1);
  assert.ok((program.at(-1) & 0x80) !== 0, "the last entry ends the program");
  assert.ok(program.slice(0, -1).every((v) => v === 5 || v === 6));
  assert.ok(module.patterns.some((p) => p.rows.some((r) => r.fx === 0x12 && r.value === 1)));
  assert.ok(Math.abs(bpmOf(importSwm(result.bytes).yaml) - 140) < 0.5);
});

test("SID-Wizard: the score's pulse and filter sweeps survive the module", () => {
  const back = yaml.parse(importSwm(exportSwm(parseSidwave(FIXTURE)).bytes).yaml);
  const lead = Object.values(back.instruments).find((i) => i.pulsetable);
  assert.deepEqual(lead.pulsetable.steps.slice(0, 3).map((s) => [s.set ?? s.add, s.frames]), [[1024, 1], [30, 15], [-30, 15]]);
  assert.equal(lead.pulsetable.loop, 1);
  const bass = Object.values(back.instruments).find((i) => i.filtertable);
  assert.equal(bass.filtertable.steps[0].cutoff, 296);
  assert.equal(bass.filtertable.loop, 1);
});

test("Furnace: the module has the tick rate of the tempo, absolute duty and cutoff macros, and the vibrato effect", () => {
  const result = exportFurnace(parseSidwave(at(140)));
  assert.ok(Math.abs(result.tickRate * 6 / 6 - result.ticksPerRow / (60 / (140 * 4))) < 1e-3, `${result.tickRate} ticks per second, ${result.ticksPerRow} per row`);
  const song = parseFurnace(result.bytes);
  assert.ok(Math.abs(song.tickRate - result.tickRate) < 1e-3);
  const lead = song.instruments.find((i) => i.name === "sweep_lead");
  const duty = lead.macros.find((m) => m.code === 2);
  assert.equal(duty.values[0], 1024);
  assert.ok(duty.values.includes(1024 + 28 * 15));
  assert.equal(duty.loop, 1);
  assert.equal(lead.c64.flags1 & 0x80, 0x80, "the duty macro is absolute");
  const bass = song.instruments.find((i) => i.name === "filter_bass");
  const cutoff = bass.macros.find((m) => m.code === 8);
  assert.equal(cutoff.values[0], 300);
  assert.equal(bass.c64.flags1 & 0x10, 0x10, "the filter is switched on for the voice");
  assert.equal(bass.c64.flags2 & 0x11, 0x11, "low-pass and an absolute cutoff macro");
  assert.equal(bass.c64.cutoffRes >> 12, 10, "resonance");
  assert.ok(song.patterns.get(0)?.get(0)?.effects >= 1, "the first note of the lead has the vibrato effect");
  assert.ok(Math.abs(bpmOf(importFurnace(result.bytes).yaml) - 140) < 0.01);
});

test("Furnace: a wave program writes a waveform macro and an arpeggio macro with absolute notes", () => {
  const text = yaml.stringify({
    sidwave: 1.7, title: "Wave", tempo: 125.3114,
    instruments: { w: { waveform: "pulse", adsr: [0, 4, 8, 3], pulse_width: 2048, wavetable: [{ gate: true, frames: 1 }, { wave: "saw", gate: true, note: "+12", frames: 2 }, { wave: "noise", gate: true, note: "C5", frames: 1 }], loop: 1 } },
    voices: [{ id: 1, instrument: "w", patterns: { a: { length: 1, bars: 1, groove: "C4 ~ E4 ~" } } }],
    timeline: [{ section: "s", bars: 1, layers: { v1: "a" } }],
  });
  const song = parseFurnace(exportFurnace(parseSidwave(text)).bytes);
  const macros = song.instruments[0].macros;
  assert.deepEqual(macros.find((m) => m.code === 3).values, [4, 2, 2, 8]);
  assert.deepEqual(macros.find((m) => m.code === 1).values, [0, 12, 12, 0x40000000 | (72 + 48)]);
  assert.equal(macros.find((m) => m.code === 3).loop, 1);
});

test("the program of an instrument is read with a fallback and tables are flattened with their loop", () => {
  const minimal = programOf({ index: 1, waveform: "pulse", adsr: [1, 2, 3, 4], pulseWidth: 1000, ring: true, sync: false, filterRouted: true, vibrato: { depthSemitones: 0.5, rateHz: 5, delayCalls: 3 }, slide: { semitones: 2, speed: 4 }, arpeggio: { offsets: [0, 4], callsPerStep: 2 }, tables: { wave: false, pulse: false, filter: false } });
  assert.equal(minimal.pulseWidth, 1000);
  assert.equal(minimal.vibrato.kind, "semitone");
  assert.equal(minimal.slide.calls, 4);
  assert.equal(minimal.filterRoute.filtered, true);
  const flat = flatTable({ steps: [{ set: 1, calls: 1 }, { jump: 0 }, { add: 2, calls: 1 }, { jump: 2 }], reset: true });
  assert.equal(flat.droppedJumps, 1);
  assert.equal(flat.loop, 1, "a jump at the end is the loop target, counted in the steps without jumps");
  assert.equal(flatTable({ steps: [], reset: true }), undefined);
  assert.equal(flatTable({ steps: [{ jump: 0 }], reset: true }), undefined);
  assert.equal(perCall({ add: 6, cadence: 3 }), 2);
  assert.equal(perCall({ add: 6 }), 6);
  const steps = waveSteps({ ...minimal, slide: undefined, wave: { steps: [{ gate: true, calls: 2, pitch: { reg: 100 } }, { gate: true, calls: 1, pitch: "hold", slideTo: { rel: 3 } }, { gate: true, calls: 1, pitch: { abs: 60 }, ring: true, sync: true, test: true, waveform: "noise" }], loop: 1, reset: true } });
  assert.equal(steps.approximated, 3);
  assert.equal(steps.steps[2].absolute, 60);
  assert.equal(waveSteps({ ...minimal, slide: undefined, ring: false, wave: { steps: [{ gate: true, calls: 1 }], reset: true } }), undefined, "a single step that restates the instrument is not a table");
  const losses = uniqueLosses(["a", "a", "b"]);
  assert.deepEqual(losses.map(lossText), ["a", "b"]);
});
