// GoatTracker export from instrument programs: tables, vibrato, hard restart, beat-preserving row lengths, and the
// round trip of the video score (export, then import with the speed multiplier and hard-restart ADSR of the export).
import test from "#test/runner";
import assert from "#test/assert";
import yaml from "yaml";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSidwave } from "../src/sidwave.js";
import { sidwaveFrameRate } from "../src/sidwaveCompiler.js";
import { exportEvents } from "../src/interchange/events.js";
import { parseGoatTracker } from "../src/interchange/goattracker.js";
import { importGoatTracker } from "../src/interchange/goattrackerImport.js";
import { exportGoatTracker, gtVibrato, GT_DEFAULT_HARD_RESTART_ADSR } from "../src/interchange/goattrackerExport.js";
import { waveformBits } from "../src/interchange/program/index.js";
import { runCli } from "../src/cli.js";
import { skipUnless } from "./helpers/differentialTools.mjs";
import { haveGt2reloc, haveEngine, gt2reloc, compileScoreToSid, irOf, agreement, GT2RELOC } from "./helpers/trackerDifferential.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const VIDEO = fs.readFileSync(path.join(here, "fixtures/goattracker/bridge-tune.yaml"), "utf8");
const TIMBRE = fs.readFileSync(path.join(here, "fixtures/convert/timbre-tables.yaml"), "utf8");

const programs = (text) => {
  const score = exportEvents(parseSidwave(text));
  return { score, byName: new Map(score.instruments.map((i) => [i.name.replace(/^i\d\d_/, ""), i.program])) };
};
/** Table rows of a GoatTracker table from a 1-based position up to and including its jump row. */
const tableRows = (song, table, start) => {
  const out = [];
  for (let k = start - 1; k < 255; k++) { out.push([song.ltable[table][k], song.rtable[table][k]]); if (song.ltable[table][k] === 0xff) break; }
  return out;
};
/** The mean BPM of an imported score's tempo: a frame grid (`tempo: { frames, row }`) at the PAL frame rate, or a number. */
const importedBpm = (text) => {
  const { tempo } = yaml.parse(text);
  if (typeof tempo === "number") return tempo;
  return (60 * sidwaveFrameRate("PAL") * (tempo.row ?? 0.25)) / (tempo.frames.reduce((a, b) => a + b, 0) / tempo.frames.length);
};
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

/** Wave steps as they sound: waveform bits, gate, pitch and calls; a glide becomes one step per call at the nearest semitone. */
function soundingWave(p) {
  const steps = p.wave?.steps ?? [{ gate: true, calls: 1 }];
  const out = [];
  const pitchOf = (x) => (x === undefined || ("rel" in x && x.rel === 0) ? "note" : "rel" in x ? `rel${x.rel}` : `abs${x.abs}`);
  for (const s of steps) {
    const wave = waveformBits(s.waveform ?? p.waveform);
    if (s.slideTo) {
      const from = hz(s.pitch.abs), to = hz(s.slideTo.abs);
      for (let c = 0; c < s.calls; c++) out.push({ wave, gate: s.gate, pitch: `abs${Math.round(69 + 12 * Math.log2((from + (to - from) * c / (s.calls - 1)) / 440))}`, calls: 1 });
    } else out.push({ wave, gate: s.gate, pitch: pitchOf(s.pitch), calls: s.calls });
  }
  // The last step of a table without a loop holds: its length does not matter.
  if (p.wave?.loop === undefined) out[out.length - 1].calls = "holds";
  return out;
}
const filterSteps = (p) => p.filter?.steps.map((s, i, all) => ({ cutoff: s.cutoff, add: s.add, resonance: s.resonance, type: s.type, calls: i === all.length - 1 && p.filter.loop === undefined ? "holds" : s.calls }));

/**
 * The typed instrument diff of the fields a GoatTracker round trip must keep: hard restart, vibrato (as GoatTracker
 * quantises it), filter table and the wave table as it sounds. Returns one line per difference.
 */
function instrumentDiff(original, imported, callRate) {
  const diff = [];
  const same = (field, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) diff.push(`${field}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
  same("hardRestart", original.hardRestart, imported.hardRestart);
  same("filter", filterSteps(original), filterSteps(imported));
  same("wave", soundingWave(original), soundingWave(imported));
  if (original.vibrato) {
    const gt = gtVibrato(original.vibrato, callRate);
    const v = imported.vibrato;
    if (!v) diff.push("vibrato: missing");
    else {
      same("vibrato.delayCalls", original.vibrato.delayCalls, v.delayCalls);
      if (Math.abs(v.depth - gt.depth) > 0.01) diff.push(`vibrato.depth: ${v.depth} != ${gt.depth}`);
      if (Math.abs(v.rateHz - gt.rateHz) > 0.01) diff.push(`vibrato.rateHz: ${v.rateHz} != ${gt.rateHz}`);
    }
  } else same("vibrato", undefined, imported.vibrato);
  return diff;
}

test("the video score keeps vibrato, filter table, drum wave tables, hard restart, tempo and bars through a GoatTracker round trip", () => {
  const result = exportGoatTracker(parseSidwave(VIDEO));
  assert.equal(result.multiplier, 2);
  assert.equal(result.hardRestartAdsr, 0x0000);
  assert.equal(result.tempo.rowsPerBeat, 4);
  assert.equal(result.maxTimingErrorCalls, 0);
  const back = importGoatTracker(result.bytes, { speed: result.multiplier, hardRestartAdsr: result.hardRestartAdsr });
  const original = programs(VIDEO), imported = programs(back.yaml);
  assert.match(back.yaml, /^speed: 2$/m);
  assert.equal(imported.score.callRate, original.score.callRate);
  const bpm = imported.score.tempoMap[0].bpm;
  assert.ok(Math.abs(bpm - 140) < 0.5, `tempo ${bpm}`);
  assert.equal(back.report.bars, 10, "2 intro bars and two 4-bar themes");
  assert.equal(Math.round(imported.score.totalTicks / imported.score.ppq), Math.round(original.score.totalTicks / original.score.ppq));
  for (const name of ["kick", "snare", "bass", "lead"]) {
    assert.deepEqual(instrumentDiff(original.byName.get(name), imported.byName.get(name), original.score.callRate), [], name);
  }
  // The drums keep their own wave tables (no plain pulse note) and the lead its delayed vibrato.
  assert.equal(imported.byName.get("kick").wave.steps.length, 6);
  assert.equal(imported.byName.get("lead").vibrato.delayCalls, 24);
  // What GoatTracker cannot hold is reported with a typed code.
  const codes = result.losses.filter((l) => typeof l === "object").map((l) => l.code);
  for (const code of ["timing.multispeed", "wavetable.approximated", "vibrato.approximated", "filter.dropped", "hard-restart.approximated", "volume.dropped"]) assert.ok(codes.includes(code), code);
});

test("the default import keeps 1 call per frame and GoatTracker's default hard-restart ADSR", () => {
  const result = exportGoatTracker(parseSidwave(VIDEO));
  const back = programs(importGoatTracker(result.bytes).yaml);
  assert.deepEqual(back.byName.get("kick").hardRestart, { calls: 4, adsr: [0, 15, 0, 0], test: true });
  assert.equal(GT_DEFAULT_HARD_RESTART_ADSR, 0x0f00);
  assert.throws(() => importGoatTracker(result.bytes, { speed: 5 }), RangeError);
  assert.throws(() => importGoatTracker(result.bytes, { hardRestartAdsr: 0x10000 }), RangeError);
});

const song16 = (tempo, extra = {}) => yaml.stringify({
  sidwave: 1.3, title: "T", tempo, ...extra,
  instruments: { lead: { waveform: "pulse", adsr: [0, 4, 8, 3] } },
  voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 0.25, bars: 1, groove: "C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4" } } }],
  timeline: [{ section: "one", bars: 4, layers: { v1: "a" } }],
});

test("row lengths follow the score's calls: one tempo command, funk tempo, or a command where the length changes", () => {
  const constant = exportGoatTracker(parseSidwave(song16(125.3112)));
  assert.deepEqual([constant.tempo.min, constant.tempo.max, constant.tempo.commands, constant.tempo.funk], [6, 6, 1, false]);
  let song = parseGoatTracker(constant.bytes);
  assert.deepEqual([...song.patterns[0].subarray(0, 4)].slice(2), [0x0f, 6]);
  const funk = exportGoatTracker(parseSidwave(song16(115.672)));
  assert.equal(funk.tempo.funk, true);
  song = parseGoatTracker(funk.bytes);
  assert.equal(song.patterns[0][2], 0x0e);
  assert.deepEqual([song.ltable[3][song.patterns[0][3] - 1], song.rtable[3][song.patterns[0][3] - 1]].sort(), [6, 7]);
  assert.ok(Math.abs(importedBpm(importGoatTracker(funk.bytes).yaml) - 115.672) < 0.01);
  for (const speed of [1, 2, 3]) {
    const result = exportGoatTracker(parseSidwave(song16(140, { speed })));
    assert.equal(result.multiplier, speed);
    assert.ok(result.tempo.commands > 1 && result.tempo.max - result.tempo.min === 1);
    assert.ok(Math.abs(result.tempo.bpm - 140) < 0.5, `speed ${speed}: ${result.tempo.bpm}`);
    const back = importGoatTracker(result.bytes, { speed });
    assert.ok(Math.abs(importedBpm(back.yaml) - 140) < 0.5);
    assert.equal(back.report.bars, 4);
  }
  // A grid that only fits 8 rows per beat, and onsets that fit no grid.
  const eighths = exportGoatTracker(parseSidwave(yaml.stringify({
    sidwave: 1.3, title: "T", tempo: 60,
    instruments: { lead: { waveform: "saw", adsr: [0, 4, 8, 3] } },
    voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 0.125, bars: 1, groove: "C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4" } } }],
    timeline: [{ section: "one", bars: 1, layers: { v1: "a" } }],
  })));
  assert.equal(eighths.tempo.rowsPerBeat, 8);
});

test("notes off the beat grid keep their calls: a beat grid within one call, else rows of a constant length", () => {
  const score = exportEvents(parseSidwave(song16(125.3112)));
  const grid = (source) => exportGoatTracker(parseSidwave(song16(125.3112)), { source });
  // Note ticks off the beat grid while their calls stay on the 6-call rows (as after the compiler's frame rounding).
  const shifted = structuredClone(score);
  for (const n of shifted.voices[0].notes) { n.on.tick += 7; n.off.tick += 7; }
  let result = grid(shifted);
  assert.deepEqual([result.tempo.min, result.tempo.max, result.tempo.rowsPerBeat, result.maxTimingErrorCalls], [6, 6, 4, 0]);
  assert.ok(result.losses.some((l) => l.code === "timing.row-grid" && /move by up to one call/.test(l.message)));
  // Every other note 2 calls late: only 8 rows per beat (3 calls) keeps every note within one call.
  const jitter = structuredClone(shifted);
  jitter.voices[0].notes.forEach((n, i) => { if (i % 2) { n.on.time += 2 / score.callRate; n.off.time += 2 / score.callRate; } });
  result = grid(jitter);
  assert.deepEqual([result.tempo.min, result.tempo.max, result.tempo.rowsPerBeat], [3, 3, 8]);
  // A tempo map whose beats need rows longer than 127 calls, without notes: rows of the longest constant length, 12 calls.
  const slow = structuredClone(score);
  slow.tempoMap = [{ tick: 0, time: 0, bpm: 0.5 }];
  slow.voices[0].notes = [];
  result = grid(slow);
  assert.deepEqual([result.tempo.min, result.tempo.max], [12, 12]);
  assert.ok(result.losses.some((l) => /rows of 12 calls/.test(l.message)));
});

test("pulse, filter and speed tables of the timbre fixture are GoatTracker tables, shared when equal", () => {
  const result = exportGoatTracker(parseSidwave(TIMBRE));
  const song = parseGoatTracker(result.bytes);
  const [lead, bass, pad] = [1, 2, 3].map((i) => song.instruments[i]);
  // set 0.25 (1024), +28 for 15 calls, -28 for 15 calls, loop to the second step.
  assert.deepEqual(tableRows(song, 1, lead.ptr[1]), [[0x84, 0x00], [15, 28], [15, 256 - 28], [0xff, lead.ptr[1] + 1]]);
  // The loop target (the second step) starts with its own parameter row, which takes no call of its own (measured with gt2reloc).
  // low-pass, resonance 10, routed to channel 2; cutoff 300 (rounded down to 296), ±60 per frame for 8 calls (±7.5 units of 8, rounded away from zero).
  assert.deepEqual(tableRows(song, 2, bass.ptr[2]), [[0x90, 0xa2], [0x00, 37], [0x90, 0xa2], [8, 8], [8, 256 - 8], [0xff, bass.ptr[2] + 2]]);
  assert.deepEqual([lead.vibdelay, song.ltable[3][lead.ptr[3] - 1] & 0x80], [8, 0x80]);
  assert.equal(pad.ptr[1], 0, "a triangle instrument has no pulse table");
  assert.equal(pad.ptr[0], 1 + tableRows(song, 0, 1).length + tableRows(song, 0, bass.ptr[0]).length, "each different wave table is stored once");
  const back = programs(importGoatTracker(result.bytes).yaml).byName;
  assert.deepEqual(back.get("sweep_lead").pulse.steps.map((s) => s.add ?? s.set), [1024, 28, -28]);
  assert.equal(back.get("filter_bass").filter.loop, 1);
});

test("gtVibrato picks the turn time and the semitone fraction closest to the vibrato", () => {
  assert.deepEqual(gtVibrato({ kind: "semitone", depth: 0.5, rateHz: 50.1245 / 16, delayCalls: 0 }, 50.1245).entry, [0x86, 3]);
  const reg = gtVibrato({ kind: "register", depth: 40, quarterCalls: 4, delayCalls: 2 }, 50);
  assert.deepEqual(reg.entry, [6, 10]);
  assert.equal(reg.depth, 40);
});

/** A score whose instrument programs are replaced, to reach the forms the 1.3 fixtures do not produce. */
function withPrograms(text, edit) {
  const score = structuredClone(exportEvents(parseSidwave(text)));
  edit(score);
  return exportGoatTracker(parseSidwave(text), { source: score });
}

test("program forms without a GoatTracker equivalent are approximated with typed losses", () => {
  const text = yaml.stringify({
    sidwave: 1.3, title: "Forms", tempo: 125,
    instruments: { a: { waveform: "pulse", adsr: [0, 4, 8, 3] }, b: { waveform: "saw", adsr: [0, 4, 8, 3] }, c: { waveform: "triangle", adsr: [0, 4, 8, 3] } },
    voices: [
      { id: 1, instrument: "a", patterns: { p: { length: 1, bars: 1, groove: "C4 E4 G4 C5" } } },
      { id: 2, instrument: "b", patterns: { p: { length: 1, bars: 1, groove: "C3 E3 G3 C3" } } },
      { id: 3, instrument: "c", patterns: { p: { length: 1, bars: 1, groove: "C5 E5 G5 C5" } } },
    ],
    timeline: [{ section: "one", bars: 2, layers: { v1: "p", v2: "p", v3: "p" } }],
  });
  const result = withPrograms(text, (score) => {
    const [a, b, c] = score.instruments.map((i) => i.program);
    a.wave = { steps: [{ waveform: "noise+saw+pulse", gate: true, pitch: { rel: 120 }, calls: 1 }, { gate: true, pitch: { abs: 3 }, calls: 1 }, { gate: true, pitch: { reg: 7382 }, calls: 1 },
      { waveform: "none", gate: true, test: true, pitch: "hold", calls: 20 }, { jump: 1 }], reset: false, start: 1 };
    a.slide = { kind: "semitone", semitones: 2, calls: 4 };
    a.pulse = { steps: [{ add: 300, cadence: 2, calls: 3 }, { set: 2048, calls: 200 }, { jump: 0 }], reset: false, wrap: true };
    a.filter = { steps: [{ cutoff: 512, resonance: 4, type: 0x40, voice3Off: true, calls: 2 }, { add: 12, route: 3, calls: 3 }, { jump: 0 }], reset: false };
    a.vibrato = { kind: "register", depth: 40, quarterCalls: 4, delayCalls: 300 };
    a.hardRestart = { calls: 9, adsr: [0, 0, 0, 1], test: false, wave: "none" };
    a.portamento = { kind: "calls", calls: 4 };
    b.wave = undefined; b.slide = { kind: "semitone", semitones: 3, calls: 5 }; b.legato = true;
    b.pwmSweep = { step: 40, min: 1000, max: 3000 }; b.waveform = "pulse"; b.pulseWidth = 2000;
    c.slide = { kind: "register", add: 30, wrap: false };
    c.arpeggio = { offsets: [0], callsPerStep: 1 };
    score.voices[2].notes[0].instrument = 99;
  });
  const codes = new Set(result.losses.filter((l) => typeof l === "object").map((l) => l.code));
  for (const code of ["wavetable.approximated", "slide.dropped", "slide.approximated", "pulse.approximated", "filter.approximated", "vibrato.approximated", "hard-restart.approximated", "glide.dropped", "instrument.simplified"]) assert.ok(codes.has(code), code);
  const song = parseGoatTracker(result.bytes);
  const a = song.instruments[1];
  const wave = tableRows(song, 0, 1);
  // noise+pulse ($C1), +95 clamped, C#0 clamped, reg 7382 is A4 ($80 + 57), TEST without waveform ($E9) holding pitch, delays, jump to step 1.
  assert.deepEqual(wave.slice(0, 5), [[0xc1, 95], [0x41, 0x81], [0x41, 0x80 + 57], [0xe9, 0x80], [15, 0x80]]);
  assert.equal(a.ptr[0], 2, "the table starts at step 1");
  assert.deepEqual(wave.at(-1), [0xff, 2]);
  // The table starts with the instrument pulse width; +300 every 2 calls is 150 per call, limited to 127.
  assert.deepEqual(tableRows(song, 1, a.ptr[1]).slice(0, 3), [[0x88, 0x00], [2, 127], [0x88, 0x00]]);
  // High-pass, resonance 4, channel 1; cutoff 512 for 2 calls; the routing change to channels 1 and 2 takes one call,
  // then +12 per call (1.5 units of 8, rounded to 2) for the other 2 calls; jump to the start.
  assert.deepEqual(tableRows(song, 2, a.ptr[2]), [[0xc0, 0x41], [0x00, 64], [1, 0], [0xc0, 0x43], [3, 2], [0xff, a.ptr[2]]]);
  assert.deepEqual([a.gatetimer, a.firstwave, a.vibdelay], [5, 0x01, 255]);
  const b = song.instruments[2];
  assert.deepEqual([b.gatetimer & 0x40, b.firstwave], [0x40, 0xff]);
  assert.deepEqual(tableRows(song, 1, b.ptr[1]).at(-1), [0xff, b.ptr[1] + 2]);
  assert.ok(result.losses.some((l) => typeof l === "object" && /another hard-restart ADSR/.test(l.message)));
  // A chord arpeggio of a compiled instrument is a looping wavetable of its offsets.
  const arp = parseGoatTracker(withPrograms(text, (score) => { score.instruments[2].program.arpeggio = { offsets: [0, 4, 7], callsPerStep: 2 }; }).bytes);
  assert.deepEqual(tableRows(arp, 0, arp.instruments[3].ptr[0]), [[0x11, 0], [0, 0x80], [0x11, 4], [0, 0x80], [0x11, 7], [0, 0x80], [0xff, arp.instruments[3].ptr[0]]]);
});

test("sidwave import reads --speed and --hard-restart-adsr for GoatTracker songs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-gtx-"));
  try {
    const run = async (...args) => {
      const out = [], err = [];
      const code = await runCli(args, { cwd: dir, out: (t) => out.push(t), err: (t) => err.push(t), outBytes: () => {} });
      return { code, out: out.join(""), err: err.join("") };
    };
    fs.writeFileSync(path.join(dir, "v.yaml"), VIDEO);
    const exported = await run("export", "v.yaml", "-o", "v.sng", "--json");
    assert.equal(exported.code, 0, exported.err);
    assert.equal(JSON.parse(exported.out).result.multiplier, 2);
    const imported = await run("import", "v.sng", "-o", "w.yaml", "--speed", "2", "--hard-restart-adsr", "0000", "--json");
    assert.equal(imported.code, 0, imported.err);
    const back = programs(fs.readFileSync(path.join(dir, "w.yaml"), "utf8"));
    assert.equal(back.score.callRate, programs(VIDEO).score.callRate);
    assert.deepEqual(back.byName.get("kick").hardRestart.adsr, [0, 0, 0, 0]);
    assert.equal((await run("import", "v.sng", "--hard-restart-adsr", "xyz")).code, 2);
    assert.equal((await run("import", "v.sng", "--speed", "9")).code, 2);
    assert.equal((await run("import", "v.sng", "--rows-per-beat", "99")).code, 2);
    const eighths = yaml.stringify({
      sidwave: 1.3, title: "T", tempo: 60, instruments: { lead: { waveform: "saw", adsr: [0, 4, 8, 3] } },
      voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 0.125, bars: 1, groove: "C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4" } } }],
      timeline: [{ section: "one", bars: 2, layers: { v1: "a" } }],
    });
    fs.writeFileSync(path.join(dir, "e.yaml"), eighths);
    assert.equal((await run("export", "e.yaml", "-o", "e.sng")).code, 0);
    const tempoOf = async (...extra) => { assert.equal((await run("import", "e.sng", "-o", "e2.yaml", ...extra)).code, 0); return importedBpm(fs.readFileSync(path.join(dir, "e2.yaml"), "utf8")); };
    assert.ok(Math.abs((await tempoOf("--rows-per-beat", "8")) - 60) < 0.5);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const reason = skipUnless("GT2RELOC", haveGt2reloc(), `gt2reloc not found at ${GT2RELOC}`) || skipUnless([], await haveEngine(), "libsidplayfp-wasm not available");

// GoatTracker writes the first-frame waveform with the gate on the row's first call and sets the pitch from the
// wavetable one call later; the gate is compared at the row start (6 x multiplier calls of the player's start row plus
// one) and the pitch one call later.
// The funk-tempo row of the first row and the one-call-later start of the first row are checked with a constant tempo, a
// funk tempo and a speed multiplier of 2; the filter cutoff of the timbre fixture checks the table timing (a parameter row
// takes no call of its own, and the filter table runs one call after the wavetable).
for (const [name, text] of [["video score", VIDEO], ["timbre fixture", TIMBRE], ["constant tempo", song16(125.3112)], ["funk tempo", song16(115.672)], ["speed 2", song16(140, { speed: 2 })]]) {
  test(`differential: gt2reloc of the exported ${name} against the compiled score`, { skip: reason }, async () => {
    const result = exportGoatTracker(parseSidwave(text));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-gtx-"));
    try {
      fs.writeFileSync(path.join(dir, "s.sng"), result.bytes);
      const cand = gt2reloc(path.join(dir, "s.sng"), path.join(dir, "c.sid"), [`-S${result.multiplier}`, `-A${result.hardRestartAdsr.toString(16).padStart(4, "0")}`]);
      const [ref, out] = [await irOf(compileScoreToSid(text), 8), await irOf(cand, 8)];
      const shift = 6 * result.multiplier + 1;
      const gate = agreement(ref, out, shift).gate, note = agreement(ref, out, shift + 1).pitch;
      const voices = exportEvents(parseSidwave(text)).voices.filter((v) => v.notes.length).length;
      for (let v = 0; v < voices; v++) {
        assert.ok(gate[v] >= 0.95, `${name} voice ${v + 1}: gate ${gate[v]}`);
        assert.ok(note[v] >= 0.9, `${name} voice ${v + 1}: note ${note[v]}`);
      }
      if (name === "timbre fixture") {
        let same = 0, total = 0;
        for (let i = 14; i < 230; i++) { total++; if (Math.abs(ref.calls[i].sids[0].regs[22] - out.calls[i + shift + 2].sids[0].regs[22]) <= 8) same++; }
        assert.ok(same / total >= 0.85, `cutoff agreement ${same / total}`);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}

test("import keeps 4 rows per beat when rows of 3 and 4 calls average to a tempo within range", () => {
  // 200 BPM at 4 rows per beat is 3.75 calls per row. A single 3-call row is 250 BPM, but the mean of its bar is 200 BPM.
  const exported = exportGoatTracker(parseSidwave(song16(200)));
  assert.deepEqual([exported.tempo.min, exported.tempo.max, exported.tempo.rowsPerBeat], [3, 4, 4]);
  const imported = importGoatTracker(exported.bytes);
  assert.equal(imported.report.rowsPerBeat, 4);
});

test("SIDWave 1.6 scores export with typed losses, and 255 instruments stop with the instrument limit", () => {
  const dir = path.join(here, "fixtures/sidwave-1.6");
  for (const name of ["filter_routing.yaml", "frame_grid.yaml", "shared_tables.yaml"]) {
    const result = exportGoatTracker(parseSidwave(fs.readFileSync(path.join(dir, name), "utf8")));
    assert.ok(result.bytes.length > 0, name);
    assert.ok(result.losses.every((l) => typeof l.code === "string"), name);
  }
  assert.throws(() => exportGoatTracker(parseSidwave(fs.readFileSync(path.join(dir, "many_instruments.yaml"), "utf8"))), (e) => e.name === "InterchangeLimitError" && /more than 63 instruments/.test(e.message));
});

test("convert --verify reads an export at 8 rows per beat back at its own tempo", async () => {
  const { convert } = await import("../src/interchange/convert.js");
  const text = yaml.stringify({
    sidwave: 1.3, title: "T", tempo: 60, instruments: { lead: { waveform: "saw", adsr: [0, 4, 8, 3] } },
    voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 0.125, bars: 1, groove: "C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4" } } }],
    timeline: [{ section: "one", bars: 2, layers: { v1: "a" } }],
  });
  const { getFormat } = await import("../src/interchange/registry.js");
  const format = getFormat("goattracker");
  const read = format.read;
  let context;
  format.read = (bytes, ctx) => { context = ctx; return read(bytes, ctx); };
  let result;
  try { result = await convert(new TextEncoder().encode(text), { to: "goattracker", verify: true }); } finally { format.read = read; }
  // The reader gets the rows per beat of the export, so the read-back score has the tempo of the source (60 BPM), not 120.
  assert.deepEqual([context.rowsPerBeat, context.speed], [8, 1]);
  assert.equal(result.metrics.noteF1, 1);
  assert.ok(Math.abs(result.metrics.durationSeconds.output - result.metrics.durationSeconds.reference) < 0.1, JSON.stringify(result.metrics.durationSeconds));
  assert.throws(() => importGoatTracker(exportGoatTracker(parseSidwave(text)).bytes, { rowsPerBeat: 0 }), /rowsPerBeat/);
});

test("wavetables that do not fit the 255 rows are simplified, longest first, with a typed loss", () => {
  const instruments = {};
  const names = "abcdefgh".split("");
  names.forEach((n, i) => { instruments[n] = { waveform: "pulse", adsr: [0, 4, 8, 3], wavetable: [{ note: "C4", slide_to: `C${5 + (i % 2)}`, frames: 40 + i }, { note: "C4" }] }; });
  const text = yaml.stringify({
    sidwave: 1.5, title: "T", tempo: 125.3112, instruments,
    voices: [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, bars: 1, groove: names.concat(names).map((n) => `C4@${n}`).join(" ") } } }],
    timeline: [{ section: "one", bars: 4, layers: { v1: "p" } }],
  });
  const result = exportGoatTracker(parseSidwave(text));
  assert.ok(result.losses.some((l) => l.code === "instrument.simplified" && /do not fit the 255 rows/.test(l.message)));
  const song = parseGoatTracker(result.bytes);
  assert.ok(song.ltable[0].some((v) => v !== 0));
});
