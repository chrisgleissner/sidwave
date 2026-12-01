import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { noteNameToMidi, parseSidwave } from "../src/sidwave.js";
import { arrangeSidwave, mantissaShift, sidwaveFrameRate } from "../src/sidwaveCompiler.js";
import { resolveCutoff } from "../src/sidwaveFilterModel.js";
import { createImportResolver } from "../src/sidwaveLibs.js";
import { songDoc } from "../src/sidwaveSongs.js";
import { exportEvents } from "../src/interchange/events.js";
import {
  canonicalWaveform, compileInstrument, isJump, programFromArrangement, programFromCompiled, programFromScore, programToScore, waveformBits,
} from "../src/interchange/program/index.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
  ? walk(path.join(dir, entry.name)) : entry.name.endsWith(".yaml") ? [path.join(dir, entry.name)] : []);
const CORPUS = [...walk(path.join(ROOT, "data/sound/examples")), ...walk(path.join(ROOT, "test/fixtures"))].sort();
const VERSIONS = ["1.2", "1.3", "1.4", "1.5"];

let corpus;
function readCorpus() {
  corpus ??= CORPUS.flatMap((file) => {
    const text = fs.readFileSync(file, "utf8");
    if (/^library:/m.test(text)) return []; // a library file is not a score
    return [{ file: path.relative(ROOT, file), doc: parseSidwave(text, { imports: createImportResolver({ file }) }) }];
  });
  return corpus;
}

const score = (obj) => parseSidwave(obj);

/** A minimal score that declares `def` as instrument `name`, at the version and speed the definition needs. */
function scoreWith(name, def, version, speed) {
  const v = speed > 4 && VERSIONS.indexOf(version) < 3 ? "1.5" : version;
  return score({
    sidwave: v, tempo: 120, speed, instruments: { [name]: def },
    voices: [{ id: 1, instrument: name, patterns: { a: { length: 1, groove: ["C4"] } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
}

/** Writes the program, parses the definition and compiles it again (programFromScore compiles a name). */
function roundTrip(program, speed, name = program.name ?? "x") {
  const out = programToScore(program, { speed });
  const doc = scoreWith(name, out.def, out.version, speed);
  return { ...out, doc, back: programFromScore(doc, name) };
}

/** The compiled instrument without the spelling of the source: note names as MIDI numbers, no copied `calls` or `hz` text. */
function normalised(inst) {
  const pitch = (text) => text === undefined ? undefined : /^[+-]/.test(text) ? Number(text) : noteNameToMidi(text);
  const restart = inst.restart ?? { frames: 2, ad: 0, sr: 0, test: false };
  return {
    ...inst, restart,
    sourceNote: pitch(inst.sourceNote),
    wavetable: inst.wavetable?.map(({ calls, note, slide_to, ...rest }) => ({ ...rest, note: pitch(note), slide_to: pitch(slide_to) })),
    pulsetable: inst.pulsetable && { ...inst.pulsetable, reset: inst.pulsetable.reset !== false, steps: inst.pulsetable.steps.map(({ calls, hz, ...rest }) => rest) },
    filtertable: inst.filtertable && { ...inst.filtertable, reset: inst.filtertable.reset !== false, steps: inst.filtertable.steps.map(({ calls, hz, ...rest }) => rest) },
  };
}

const BASE = { adsr: [0, 4, 8, 2], waveform: "pulse", pulseWidth: 2048, hardRestart: { calls: 2, adsr: [0, 0, 0, 0], test: false }, filterRoute: { filtered: false }, ring: false, sync: false };

test("sweep_bass from the specification yields its pulse and filter steps", () => {
  const doc = score({
    sidwave: 1.2, tempo: 120,
    instruments: { sweep_bass: { waveform: "pulse", pulsetable: { loop: 0, steps: [{ set: 0.35 }, { add: 23, frames: 8 }, { add: -23, frames: 8 }] },
      filtertable: [{ cutoff: 1300, resonance: 10, type: "lowpass" }, { add: -40, frames: 12 }] } },
    voices: [{ id: 1, instrument: "sweep_bass", patterns: { a: { length: 1, groove: ["C2"] } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
  const p = programFromScore(doc, "sweep_bass");
  assert.deepEqual(p.pulse, { steps: [{ set: 1433, calls: 1 }, { add: 23, calls: 8 }, { add: -23, calls: 8 }], loop: 0, reset: true });
  assert.deepEqual(p.filter, { steps: [{ cutoff: 1300, resonance: 10, type: 0x10, calls: 1 }, { add: -40, calls: 12 }], reset: true });
  assert.deepEqual({ ...p, pulse: undefined, filter: undefined }, { ...BASE, name: "sweep_bass", adsr: [2, 2, 10, 3], pulse: undefined, filter: undefined });
});

test("every instrument of every corpus score round-trips through the writer, the parser and the compiler", () => {
  let count = 0;
  let compiledCompared = 0;
  for (const { file, doc } of readCorpus()) {
    for (const name of Object.keys(doc.instruments)) {
      const program = programFromScore(doc, name);
      const { losses, back, def, doc: written } = roundTrip(program, doc.speed, name);
      if (doc.version === "1.6") {
        // programToScore writes 1.5: what only 1.6 can express is a typed version loss, and nothing else is lost.
        assert.ok(losses.every((loss) => loss.kind === "version" && loss.requires === "1.6"), `${file} ${name}: ${JSON.stringify(losses)}`);
        if (!losses.length) assert.deepEqual(back, program, `${file} ${name}: ${JSON.stringify(def)}`);
        count += 1;
        continue;
      }
      assert.deepEqual(losses, [], `${file} ${name}: ${JSON.stringify(losses)}`);
      assert.deepEqual(back, program, `${file} ${name}: ${JSON.stringify(def)}`);
      if (VERSIONS.includes(doc.version)) {
        // The written definition compiles to the same player instrument (1.0 and 1.1 tables are stored unscaled).
        assert.deepEqual(normalised(compileInstrument(written, name)), normalised(compileInstrument(doc, name)), `${file} ${name} compiled`);
        compiledCompared += 1;
      }
      count += 1;
    }
  }
  assert.ok(count >= 400, `only ${count} instruments`);
  assert.ok(compiledCompared >= 300, `only ${compiledCompared} compiled instruments compared`);
});

const programFromScoreOfModel = programFromScore;

test("SIDWave 1.6 tables, references, jumps, routes and voice3_off give the programs of the linearised instruments", () => {
  const read = (name) => parseSidwave(fs.readFileSync(path.join(ROOT, "test/fixtures/sidwave-1.6", name), "utf8"));
  // A program model that cannot read 1.6 tables throws; doesNotThrow reports that as a failed assertion.
  const programFromScore = (doc, name) => {
    let program;
    assert.doesNotThrow(() => { program = programFromScoreOfModel(doc, name); });
    return program;
  };
  const shared = read("shared_tables.yaml");
  const kick = programFromScore(shared, "kick");
  assert.deepEqual(kick.wave.steps.map((s) => s.pitch), [{ abs: 84 }, { abs: 48 }, { rel: 0 }, { rel: 12 }]);
  assert.equal(kick.wave.loop, 2);
  const snare = programFromScore(shared, "snare");
  assert.deepEqual(snare.wave.steps.map((s) => s.pitch), [{ abs: 48 }, { rel: 0 }, { rel: 12 }]);
  assert.equal(snare.wave.loop, 1);
  const lead = programFromScore(shared, "lead");
  assert.deepEqual(lead.pulse, { steps: [{ add: 20, calls: 8 }, { add: -20, calls: 8 }], loop: 0, reset: true });
  const pad = programFromScore(read("filter_routing.yaml"), "pad");
  assert.deepEqual(pad.filter.steps, [
    { cutoff: 300, resonance: 10, type: 0x30, route: 5, voice3Off: true, calls: 1 },
    { add: 12, calls: 4 },
    { add: -12, route: 1, voice3Off: false, calls: 4 },
  ]);
  // Written as 1.5, the routing, voice3_off and lowpass+bandpass become typed version losses.
  const { losses } = programToScore(pad);
  assert.deepEqual(losses.map((loss) => [loss.kind, loss.field]).sort(), [
    ["version", "filter.steps[0].route"], ["version", "filter.steps[0].type"], ["version", "filter.steps[0].voice3Off"],
    ["version", "filter.steps[2].route"], ["version", "filter.steps[2].voice3Off"],
  ]);
});

test("every exported instrument carries the program of the compiled variant it describes", () => {
  for (const { file, doc } of readCorpus()) {
    const exported = exportEvents(doc);
    const arrangement = arrangeSidwave(doc.songs ? songDoc(doc, 0) : doc);
    for (const inst of exported.instruments) {
      assert.ok(inst.program, `${file} instrument ${inst.index}`);
      assert.deepEqual(inst.program, programFromScore(doc, inst.index, { arrangement }), `${file} instrument ${inst.index}`);
      assert.ok(!exported.losses.some((loss) => /could not be read/.test(loss)), file);
    }
  }
});

test("export programs describe what plays: per-note vibrato, chord wavetables, centred voices and the filter owner", () => {
  const doc = score({
    sidwave: 1.3, tempo: 100,
    sids: [{ id: "a", address: "$D400", model: "8580", filter: { owner: "v1", route: [1] } }],
    instruments: {
      lead: { waveform: "saw", vibrato: { depth: 0.2, rate: 5 }, wavetable: [{ note: "+12", frames: 2 }, { note: "+0" }], filtertable: [{ cutoff: 800 }] },
      bass: { waveform: "pulse", hard_restart: { frames: 2 }, filtertable: [{ cutoff: 300 }] },
    },
    voices: [
      { id: 1, instrument: "lead", patterns: { a: { length: 1, groove: ["C4", { note: "D4", vibrato: { depth: 1, rate: 7 } }, { chord: "Cm", speed: 2 }, "E4"] } } },
      { id: 2, instrument: "bass", patterns: { b: { length: 2, groove: ["C2", "G2"] } } },
    ],
    timeline: [{ bars: 1, layers: { v1: "a", v2: "b" } }],
  });
  const arr = arrangeSidwave(doc);
  const exported = exportEvents(doc);
  const byIndex = new Map(exported.instruments.map((inst) => [inst.index, inst.program]));
  const notes = arr.voices[0].notes;
  const plain = byIndex.get(notes[0].inst);
  const vibrato = byIndex.get(notes[1].inst);
  const chord = byIndex.get(notes[2].inst);
  // The written instrument.
  assert.deepEqual(plain.vibrato, { kind: "semitone", depth: 0.2, rateHz: 5, delayCalls: 0, exact: {
    up: arr.instruments[notes[0].inst].vibUp, down: arr.instruments[notes[0].inst].vibDown, rate: arr.instruments[notes[0].inst].vibRate } });
  assert.deepEqual(plain.wave.steps.map((s) => s.pitch), [{ rel: 12 }, { rel: 0 }]);
  assert.deepEqual(plain.filter.steps, [{ cutoff: 800, calls: 1 }]);
  assert.deepEqual(plain.filterRoute, { filtered: true, mask: 1 });
  // The per-note vibrato replaces the depth and rate; the player values are kept.
  const compiledVibrato = arr.instruments[notes[1].inst];
  assert.ok(Math.abs(vibrato.vibrato.depth - 1) < 0.02, String(vibrato.vibrato.depth));
  assert.ok(Math.abs(vibrato.vibrato.rateHz - 7) < 0.2, String(vibrato.vibrato.rateHz));
  assert.deepEqual(vibrato.vibrato.exact, { up: compiledVibrato.vibUp, down: compiledVibrato.vibDown, rate: compiledVibrato.vibRate });
  // The chord replaces the instrument's wavetable with a looping one.
  assert.deepEqual(chord.wave, { steps: [0, 3, 7].map((rel) => ({ gate: true, pitch: { rel }, calls: 2 })), loop: 0, reset: true });
  // The voice that does not own the filter loses its filter table.
  const bass = byIndex.get(arr.voices[1].notes[0].inst);
  assert.equal(bass.filter, undefined);
  assert.deepEqual(bass.filterRoute, { filtered: false, mask: 1 });
  // The program by name describes the written instrument on a voice of its own.
  assert.deepEqual(programFromScore(doc, "bass").filter.steps, [{ cutoff: 300, calls: 1 }]);

  // A centred voice forces a TEST hard restart.
  const centred = score({
    sidwave: 1.2, tempo: 120, sids: { layout: "ultisid8" },
    instruments: { b: { waveform: "sawtooth", adsr: [0, 4, 12, 3], hard_restart: { frames: 3 } } },
    voices: [{ id: 1, instrument: "b", center: true, patterns: { a: { length: 1, groove: "C2 D2 E2 F2" } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
  const program = exportEvents(centred).instruments[0].program;
  assert.deepEqual(program.hardRestart, { calls: 3, adsr: [0, 0, 0, 0], test: true });
  assert.deepEqual(programFromScore(centred, "b").hardRestart, { calls: 3, adsr: [0, 0, 0, 0], test: false });
});

test("cutoffs in Hz follow the model of the voice's SID, and a failing program becomes a loss", () => {
  const doc = score({
    sidwave: 1.3, tempo: 100,
    sids: [{ id: "a", address: "$D400", model: "6581" }, { id: "b", address: "$D420", model: "8580" }],
    instruments: { f: { waveform: "saw", filtertable: [{ cutoff: "1kHz", resonance: 6 }, { add: 4, frames: 3 }] } },
    voices: [
      { id: 1, instrument: "f", patterns: { a: { length: 1, groove: ["C4"] } } },
      { sid: "b", channel: 1, instrument: "f", patterns: { a: { length: 1, groove: ["C3"] } } },
    ],
    timeline: [{ bars: 1, layers: { v1: "a", v4: "a" } }],
  });
  const exported = exportEvents(doc);
  const cutoffs = exported.instruments.map((inst) => inst.program.filter.steps[0].cutoff).sort((a, b) => a - b);
  assert.deepEqual(cutoffs, [resolveCutoff("1kHz", "6581", "x"), resolveCutoff("1kHz", "8580", "x")].sort((a, b) => a - b));
  assert.notEqual(cutoffs[0], cutoffs[1]);
  assert.equal(programFromScore(doc, "f", { sid: 1 }).filter.steps[0].cutoff, resolveCutoff("1kHz", "8580", "x"));
  // A failure while reading a program is reported, and the rest of the export is unchanged.
  const def = doc.instruments.f;
  Object.defineProperty(def, "legato", { get() { if (/programFromCompiled/.test(new Error().stack ?? "")) throw new Error("boom"); return undefined; }, configurable: true });
  const failed = exportEvents(doc);
  delete def.legato;
  assert.ok(failed.instruments.every((inst) => inst.program === undefined));
  assert.ok(failed.losses.some((loss) => /instrument program of instrument \d+ could not be read: boom/.test(loss)), failed.losses.join("\n"));
  assert.deepEqual(failed.voices, exported.voices);
});

test("the hard restart is always explicit and matches the compiled restart at speed 1, 2 and 4", () => {
  for (const speed of [1, 2, 4]) {
    const doc = score({
      sidwave: 1.3, tempo: 60, speed,
      instruments: { plain: { waveform: "saw" }, long: { waveform: "saw", hard_restart: { frames: 3, adsr: [0, 1, 0, 0], test: true } },
        off: { waveform: "saw", hard_restart: { frames: 0 }, legato: true }, glide: { waveform: "saw", legato: true } },
      voices: [{ id: 1, instrument: "plain", patterns: { a: { length: 1, groove: ["C4"] } } }],
      timeline: [{ bars: 1, layers: { v1: "a" } }],
    });
    assert.deepEqual(programFromScore(doc, "plain").hardRestart, { calls: 2 * speed, adsr: [0, 0, 0, 0], test: false }, `speed ${speed}`);
    assert.deepEqual(programFromScore(doc, "long").hardRestart, { calls: 3 * speed, adsr: [0, 1, 0, 0], test: true });
    assert.equal(programFromScore(doc, "off").hardRestart, "none");
    // A legato instrument keeps its restart: the player skips it only between notes that continue legato.
    assert.deepEqual(programFromScore(doc, "glide").hardRestart, { calls: 2 * speed, adsr: [0, 0, 0, 0], test: false });
    assert.equal(programFromScore(doc, "glide").legato, true);
    for (const name of ["plain", "long"]) {
      const compiled = compileInstrument(doc, name);
      const fromCompiled = programFromCompiled(compiled, { callRate: 50, speed, modern: true });
      assert.deepEqual(fromCompiled.hardRestart, programFromScore(doc, name).hardRestart);
      assert.equal(fromCompiled.hardRestart.calls, compiled.restart?.frames ?? 2);
    }
  }
  const legacy = score({ sidwave: 1.1, tempo: 60, speed: 2, instruments: { p: { waveform: "saw" } },
    voices: [{ id: 1, instrument: "p", patterns: { a: { length: 1, groove: ["C4"] } } }], timeline: [{ bars: 1, layers: { v1: "a" } }] });
  assert.deepEqual(programFromScore(legacy, "p").hardRestart, { calls: 2, adsr: [0, 0, 0, 0], test: false });
});

test("vibrato delay and fade, slide speed and portamento agree with the compiled player state at speed 1, 2 and 4", () => {
  for (const speed of [1, 2, 4]) {
    const doc = score({
      sidwave: 1.3, tempo: 60, speed,
      instruments: { v: { waveform: "saw", vibrato: { depth: 0.5, rate: 6, delay: 3, fade: 5 }, slide: { depth: -3, speed: 7 }, portamento: 9 } },
      voices: [
        { id: 1, instrument: "v", patterns: { a: { length: 1, groove: ["C4", { note: "E4", glide: true }] } } },
        { id: 2, waveform: "tri", patterns: { b: { length: 1, groove: ["C4"], fx: { vibrato: { depth: 0.3, rate: 4, delay: 2, fade: 9 } } } } },
      ],
      timeline: [{ bars: 1, layers: { v1: "a", v2: "b" } }],
    });
    const arr = arrangeSidwave(doc);
    const [first, second] = arr.voices[0].notes;
    const compiled = arr.instruments[first.inst];
    const p = programFromScore(doc, first.inst, { arrangement: arr });
    assert.equal(p.vibrato.delayCalls, compiled.vibDelay);
    assert.equal(p.vibrato.delayCalls, 3 * speed);
    assert.equal(Math.ceil(65536 / p.vibrato.fadeCalls), compiled.vibFade);
    assert.equal(p.vibrato.fadeCalls, 5 * speed);
    assert.equal(p.vibrato.depth, 0.5);
    assert.equal(p.vibrato.rateHz, 6);
    assert.deepEqual(p.slide, { kind: "semitone", semitones: -3, calls: compiled.slideSpeed });
    assert.equal(p.slide.calls, 7 * speed);
    assert.equal(p.portamento.calls, second.portamento);
    assert.equal(p.portamento.calls, 9 * speed);
    // A pattern vibrato is read back from the player values.
    const fx = arr.instruments[arr.voices[1].notes[0].inst];
    const q = programFromScore(doc, arr.voices[1].notes[0].inst, { arrangement: arr });
    assert.equal(q.vibrato.delayCalls, fx.vibDelay);
    assert.equal(Math.ceil(65536 / q.vibrato.fadeCalls), fx.vibFade);
    assert.equal(q.vibrato.fadeCalls, 9 * speed);
    assert.ok(Math.abs(q.vibrato.depth - 0.3) < 0.02);
    assert.equal(q.portamento, undefined);
  }
});

test("authored step boundaries are kept: equal glides and equal one-call steps are not joined", () => {
  for (const speed of [1, 2]) {
    const doc = score({
      sidwave: 1.3, tempo: 60, speed,
      instruments: {
        k: { waveform: "tri", wavetable: [{ note: "E3", slide_to: "G#1", frames: 3 }, { note: "E3", slide_to: "G#1", frames: 3 },
          { note: "+0", calls: 1 }, { note: "+0", calls: 1 }, { note: "+5", frames: 200 }], loop: 3 },
        p: { waveform: "pulse", pulsetable: { steps: [{ set: 100, calls: 1 }, { set: 100, calls: 1 }, { add: 3, frames: 200 }, { add: 3, frames: 1 }], loop: 1 } },
      },
      voices: [{ id: 1, instrument: "k", patterns: { a: { length: 4, groove: ["C4"] } } }],
      timeline: [{ bars: 1, layers: { v1: "a" } }],
    });
    const k = programFromScore(doc, "k");
    assert.deepEqual(k.wave.steps.map((s) => s.calls), [3 * speed, 3 * speed, 1, 1, 200 * speed]);
    assert.equal(k.wave.loop, 3);
    const p = programFromScore(doc, "p");
    assert.deepEqual(p.pulse.steps.map((s) => s.calls), [1, 1, 200 * speed, speed]);
    assert.equal(p.pulse.loop, 1);
    // Without the definition the boundaries are recovered from the compiled steps: the glides by their frequency
    // progression, the one-call steps because neither is a full 255-call chunk; only the compiler's split is joined.
    const compiled = compileInstrument(doc, "k");
    const recovered = programFromCompiled(compiled, { callRate: 50 * speed, speed, modern: true });
    assert.deepEqual(recovered.wave, k.wave);
    const pulse = programFromCompiled(compileInstrument(doc, "p"), { callRate: 50 * speed, speed, modern: true });
    assert.deepEqual(pulse.pulse, p.pulse);
  }
});

test("a library instrument and a 1.0 library recipe are read from the compiled instrument", () => {
  const modern = score({ sidwave: 1.3, tempo: 90, voices: [{ id: 1, instrument: "lib:kick", patterns: { a: { length: 1, groove: ["C2"] } } }], timeline: [{ bars: 1, layers: { v1: "a" } }], instruments: {} });
  const kick = programFromScore(modern, "lib:kick");
  assert.equal(kick.name, "lib:kick");
  assert.deepEqual(kick.wave.steps, [{ gate: true, pitch: { abs: noteNameToMidi("E3") }, slideTo: { abs: noteNameToMidi("G#1") }, calls: 5 }, { gate: false, pitch: { abs: noteNameToMidi("G#1") }, calls: 1 }]);
  const pad = programFromScore(modern, "lib:wide_pwm_pad");
  assert.deepEqual(pad.pulse.steps.map((s) => s.calls), [1, 100, 100]);
  const legacy = score({ sidwave: 1.0, tempo: 90, voices: [{ id: 1, instrument: "lib:lead_pwm", patterns: { a: { length: 1, groove: ["C4"] } } }], timeline: [{ bars: 1, layers: { v1: "a" } }] });
  assert.deepEqual(programFromScore(legacy, "lib:lead_pwm").pulse, { steps: [{ set: 819, calls: 1 }, { add: 38, calls: 16 }, { add: -38, calls: 16 }], loop: 1, reset: true });
  assert.throws(() => programFromScore(modern, "missing"), /not defined/);
  assert.throws(() => programFromScore(modern, 99), RangeError);
  assert.throws(() => programFromScore(modern, 0), RangeError);
});

test("an instrument index refers to the arrangement of the selected song", () => {
  const doc = score({
    sidwave: 1.4, tempo: 120,
    instruments: { a: { waveform: "saw" }, b: { waveform: "noise" } },
    voices: [{ id: 1, patterns: { x: { length: 1, groove: ["C4@a"] }, y: { length: 1, groove: ["C4@b"] } } }],
    sections: { one: { bars: 1, layers: { v1: "x" } }, two: { bars: 1, layers: { v1: "y" } } },
    songs: [{ name: "first", timeline: ["one"] }, { name: "second", timeline: ["two"] }],
  });
  assert.equal(programFromScore(doc, 1).name, "a");
  assert.equal(programFromScore(doc, 1, { song: 1 }).name, "b");
  const arr = arrangeSidwave(doc);
  assert.equal(programFromArrangement(doc, arr, 1).name, undefined);
});

// Deterministic generator of programs that SIDWave 1.2-1.5 writes exactly.
function rng(seed) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
}

function randomProgram(rand, speed, hits) {
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const maybe = (p = 0.5) => rand() < p;
  const duration = () => maybe() ? int(1, 255) : int(1, 255) * speed;
  const capped = (min) => Math.min(255, int(min, 255) * speed);
  const callRate = sidwaveFrameRate("PAL") * speed;
  const waves = ["triangle", "saw", "pulse", "noise", "triangle+saw", "triangle+pulse", "saw+pulse", "triangle+saw+pulse"];
  // Every pitch stays inside the PAL frequency range on the probe note C4.
  const pitch = () => pick([{ rel: int(-24, 24) }, { abs: int(12, 95) }]);
  const pulseValue = () => {
    const value = pick([0, 1, int(2, 4094), int(2, 4094)]);
    if (value <= 1) hits[`set${value}`] += 1;
    return value;
  };
  const addStep = (extra) => {
    if (maybe()) return { add: int(-2048, 2047), ...extra, calls: int(1, 255) };
    const frames = int(1, 255);
    const value = int(-2048, 2047);
    return value % speed === 0 ? { add: value / speed, ...extra, calls: frames * speed } : { add: value, cadence: speed, ...extra, calls: frames * speed };
  };
  const table = (step) => {
    const steps = Array.from({ length: int(1, 6) }, step);
    return { steps, ...(maybe() ? { loop: int(0, steps.length - 1) } : {}), reset: maybe(0.7) };
  };
  const nibbles = () => [int(0, 15), int(0, 15), int(0, 15), int(0, 15)];
  const p = {
    name: "x", adsr: nibbles(), waveform: pick(waves), pulseWidth: maybe(0.2) ? 1 : int(1, 4094),
    hardRestart: maybe(0.2) ? "none" : maybe(0.4) ? { calls: 2 * speed, adsr: [0, 0, 0, 0], test: false }
      : { calls: int(1, 255) * speed, adsr: nibbles(), test: maybe(), ...(maybe(0.3) ? { wave: "none" } : {}) },
    filterRoute: { filtered: false }, ring: maybe(0.2), sync: maybe(0.2),
  };
  if (p.pulseWidth === 1) hits.width1 += 1;
  if (maybe(0.6)) {
    p.wave = table(() => {
      const step = { gate: maybe(0.8), calls: duration() };
      if (maybe(0.7)) step.waveform = pick([...waves, "none"]);
      for (const flag of ["ring", "sync", "test"]) if (maybe(0.15)) step[flag] = maybe();
      const r = rand();
      if (r < 0.15) step.pitch = { reg: int(0, 0xffff) };
      else if (r < 0.7) step.pitch = pitch();
      if (!step.pitch?.reg && step.calls <= 255 && maybe(0.15)) step.slideTo = pitch();
      return step;
    });
    p.wave.reset = true;
  }
  if (maybe(0.5)) {
    p.pulse = table(() => maybe() ? { set: pulseValue(), calls: duration() } : addStep({}));
    if (maybe(0.2)) p.pulse.wrap = true;
  }
  if (maybe(0.4)) {
    p.filter = table(() => {
      const extra = {};
      if (maybe(0.4)) extra.resonance = int(0, 15);
      if (maybe(0.4)) extra.type = pick([0x10, 0x20, 0x40, 0x50, 0x60, 0x70]);
      return maybe() ? { cutoff: int(0, 2047), ...extra, calls: duration() } : addStep(extra);
    });
  }
  if (maybe(0.4)) {
    const depth = int(3, 300) / 100;
    const rate = int(20, 1200) / 100;
    const fade = maybe(0.3) ? int(1, 255) * speed : undefined;
    p.vibrato = {
      kind: "semitone", depth, rateHz: rate, delayCalls: maybe() ? 0 : capped(1), ...(fade ? { fadeCalls: fade } : {}),
      exact: {
        up: mantissaShift((128 / 126) * (Math.pow(2, depth / 12) - 1)), down: mantissaShift((128 / 126) * (1 - Math.pow(2, -depth / 12))),
        rate: Math.max(1, Math.min(255, Math.round((256 * rate) / callRate))), ...(fade ? { fade: Math.ceil(65536 / fade) } : {}),
      },
    };
  }
  if (maybe(0.3)) p.slide = { kind: "semitone", semitones: pick([-24, -12, -5, -1, 1, 3, 7, 24]), calls: capped(1) };
  if (maybe(0.3)) p.portamento = { kind: "calls", calls: capped(1) };
  if (maybe(0.2)) p.legato = true;
  if (maybe(0.2)) p.sourceNote = pitch();
  return p;
}

test("property: 500 random representable programs round-trip through the writer, the parser and the compiler", () => {
  const rand = rng(0x51d);
  const hits = { set0: 0, set1: 0, width1: 0 };
  for (let i = 0; i < 500; i++) {
    const speed = [1, 1, 2, 3, 4][i % 5];
    const program = randomProgram(rand, speed, hits);
    const { losses, back, def, version } = roundTrip(program, speed);
    assert.deepEqual(losses, [], `#${i}: ${JSON.stringify(losses)}`);
    assert.deepEqual(back, program, `#${i} at speed ${speed} (${version}): ${JSON.stringify(def)}`);
  }
  assert.ok(hits.set0 > 10 && hits.set1 > 10 && hits.width1 > 10, JSON.stringify(hits));
});

test("programToScore reports the lowest version that parses the definition", () => {
  assert.equal(programToScore(BASE).version, "1.2");
  assert.equal(programToScore({ ...BASE, vibrato: { kind: "semitone", depth: 0.5, rateHz: 5, delayCalls: 0, fadeCalls: 10 } }).version, "1.3");
  assert.equal(programToScore({ ...BASE, wave: { steps: [{ waveform: "none", gate: true, calls: 1 }], reset: true } }).version, "1.5");
  assert.equal(programToScore({ ...BASE, wave: { steps: [{ gate: true, pitch: { reg: 0x1cd6 }, calls: 1 }], reset: true } }).version, "1.5");
  assert.equal(programToScore({ ...BASE, pulse: { steps: [{ set: 0, calls: 1 }], reset: true } }).version, "1.5");
  assert.equal(programToScore({ ...BASE, pulse: { steps: [{ set: 100, calls: 1 }], reset: true, wrap: true } }).version, "1.5");
  assert.equal(programToScore({ ...BASE, hardRestart: { calls: 2, adsr: [0, 0, 0, 0], test: false, wave: "none" } }).version, "1.5");
});

test("maxVersion forces older forms and reports typed version losses", () => {
  const program = {
    ...BASE,
    hardRestart: { calls: 2, adsr: [0, 0, 0, 0], test: true, wave: "none" },
    vibrato: { kind: "semitone", depth: 0.5, rateHz: 5, delayCalls: 0, fadeCalls: 10 },
    wave: { steps: [{ waveform: "none", gate: true, calls: 1 }, { gate: true, pitch: { reg: 0x1000 }, slideTo: { rel: 2 }, calls: 1 }], reset: true },
    pulse: { steps: [{ set: 0, calls: 1 }], reset: true, wrap: true },
  };
  const out = programToScore(program, { maxVersion: "1.2" });
  assert.equal(out.version, "1.2");
  assert.deepEqual(out.losses.map((l) => [l.kind, l.field, l.requires]), [
    ["version", "hardRestart.wave", "1.5"],
    ["version", "vibrato.fadeCalls", "1.3"],
    ["version", "wave.steps[0].waveform", "1.5"],
    ["version", "wave.steps[1].pitch", "1.5"],
    ["version", "pulse.steps[0].set", "1.5"],
    ["version", "pulse.wrap", "1.5"],
  ]);
  assert.deepEqual(out.def.hard_restart, { frames: 2, test: true });
  assert.deepEqual(out.def.vibrato, { depth: 0.5, rate: 5 });
  assert.deepEqual(out.def.wavetable, [{ frames: 1 }, { slide_to: "+2", frames: 1 }]);
  assert.deepEqual(out.def.pulsetable, { steps: [{ set: 0.0002, frames: 1 }] });
  scoreWith("x", out.def, out.version, 1); // the fallback parses as 1.2
});

const V16_PROGRAM = {
  ...BASE, waveform: "saw",
  vibrato: { kind: "register", depth: 40, quarterCalls: 3, delayCalls: 4 },
  slide: { kind: "register", add: -24, wrap: false },
  portamento: { kind: "register", add: 30 },
  wave: { steps: [{ gate: true, pitch: "hold", calls: 1 }, { gate: true, pitch: { rel: 12 }, calls: 2 }, { jump: 1 }], reset: true, sharedName: "body" },
  filter: { steps: [{ cutoff: 900, type: 0x30, route: 3, voice3Off: true, calls: 1 }], reset: true },
};

test("SIDWave 1.6 forms fall back to 1.5 with typed version losses", () => {
  const out = programToScore(V16_PROGRAM, { maxVersion: "1.5" });
  assert.equal(out.version, "1.2");
  assert.equal(out.tables, undefined);
  assert.ok(out.losses.every((l) => l.kind === "version" && l.requires === "1.6"), JSON.stringify(out.losses));
  // The jump of the copied table is linearised, which plays the same; it is no loss.
  assert.deepEqual(out.losses.map((l) => l.field), [
    "vibrato", "slide", "portamento", "wave.sharedName", "wave.steps[0].pitch",
    "filter.steps[0].type", "filter.steps[0].route", "filter.steps[0].voice3Off",
  ]);
  assert.equal(out.def.vibrato, undefined);
  assert.equal(out.def.slide, undefined);
  assert.equal(out.def.portamento, undefined);
  // The jump back to step 1 becomes the loop.
  assert.deepEqual(out.def.wavetable, [{ frames: 1 }, { note: "+12", frames: 2 }]);
  assert.equal(out.def.loop, 1);
  assert.deepEqual(out.def.filtertable, { steps: [{ cutoff: 900, type: "lowpass", frames: 1 }] });
});

test("with maxVersion 1.6 the 1.6 forms are written without losses and compile to the same program", () => {
  const out = programToScore(V16_PROGRAM, { maxVersion: "1.6" });
  assert.equal(out.version, "1.6");
  assert.deepEqual(out.losses, []);
  // 50 calls per second / (4 x 3 calls) = 4.166667 Hz, which the compiler rounds back to a quarter of 3 calls.
  assert.deepEqual(out.def.vibrato, { depth_reg: 40, rate: 4.166667, delay: 4 });
  assert.deepEqual(out.def.slide, { add: -24 });
  assert.deepEqual(out.def.portamento, { add: 30 });
  assert.deepEqual(out.def.wavetable, { use: "body" });
  assert.deepEqual(out.tables, { wavetable: { body: { steps: [{ note: "hold", frames: 1 }, { note: "+12", frames: 2 }, { jump: 1 }] } } });
  assert.deepEqual(out.def.filtertable, { steps: [{ cutoff: 900, type: "lowpass+bandpass", route: [1, 2], voice3_off: true, frames: 1 }] });
  const doc = score({
    sidwave: "1.6", tempo: 120, tables: out.tables, instruments: { x: out.def },
    voices: [{ id: 1, instrument: "x", patterns: { a: { length: 1, groove: ["C4"] } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
  // The compiled instrument has the register-unit vibrato and slide of the program, and the linearised named table:
  // the jump back to step 1 becomes the loop.
  const inst = compileInstrument(doc, "x");
  assert.deepEqual([inst.vibRegDepth, inst.vibRegQuarter, inst.vibDelay, inst.slideAdd, inst.waveloop], [40, 3, 4, -24, 1]);
  assert.deepEqual(inst.wavetable.map((step) => step.note), ["hold", "+12"]);
  assert.equal(programFromScore(doc, "x").filter.steps[0].type, 0x30);
});

test("a shared table with a start step, a long step and a jump maps the jump and the start to the written steps", () => {
  const program = {
    ...BASE,
    pulse: { steps: [{ set: 100, calls: 600 }, { add: 5, calls: 4 }, { jump: 1 }, { jump: 9 }], reset: true, sharedName: "pw", start: 1, wrap: true },
  };
  const out = programToScore(program, { maxVersion: "1.6" });
  // The 600-call step is written as three steps, so step 1 is written step 3.
  assert.deepEqual(out.def.pulsetable, { use: "pw", step: 3 });
  assert.deepEqual(out.tables.pulsetable.pw, {
    steps: [{ set: 100, frames: 255 }, { set: 100, frames: 255 }, { set: 100, frames: 90 }, { add: 5, frames: 4 }, { jump: 3 }], wrap: true,
  });
  assert.deepEqual(out.losses.map((l) => [l.kind, l.field]), [["value", "pulse.steps[3]"]]);
});

test("a jump past the last step of a shared table is left out and moves no later step index", () => {
  const out = programToScore({
    ...BASE, pulse: { steps: [{ set: 100, calls: 1 }, { jump: 99 }, { add: 5, calls: 2 }, { jump: 2 }], reset: true, sharedName: "pw", start: 2 },
  }, { maxVersion: "1.6" });
  assert.deepEqual(out.tables.pulsetable.pw.steps, [{ set: 100, frames: 1 }, { add: 5, frames: 2 }, { jump: 1 }]);
  assert.deepEqual(out.def.pulsetable, { use: "pw", step: 1 });
  assert.deepEqual(out.stepIndex.shared.pulsetable.pw, [0, 1, 1, 2]);
  // An own table records where each source step is written; a step that playback never reaches has no index.
  const own = programToScore({ ...BASE, pulse: { steps: [{ set: 100, calls: 600 }, { jump: 3 }, { set: 7, calls: 1 }, { add: 5, calls: 2 }], reset: true } });
  assert.deepEqual(own.stepIndex.own.pulsetable, [0, undefined, undefined, 3]);
});

test("register-unit modulation outside the SIDWave ranges is clamped with value and timing losses", () => {
  const out = programToScore({
    ...BASE,
    vibrato: { kind: "register", depth: 5000, quarterCalls: 200, delayCalls: 0 },
    slide: { kind: "register", add: 0.2, wrap: true },
    portamento: { kind: "register", add: 70000 },
    filter: { steps: [{ cutoff: 10, route: 0x0c, calls: 1 }], reset: true },
  }, { maxVersion: "1.6", fps: 60 });
  assert.deepEqual(out.def.vibrato, { depth_reg: 4095, rate: 0.2 });
  assert.equal(out.def.slide, undefined);
  assert.deepEqual(out.def.portamento, { add: 65535 });
  assert.deepEqual(out.def.filtertable.steps[0].route, [3]);
  assert.deepEqual(out.losses.map((l) => [l.kind, l.field]), [
    ["value", "vibrato.depth"], ["timing", "vibrato.quarterCalls"], ["value", "slide.add"], ["value", "portamento.add"], ["value", "filter.steps[0].route"],
  ]);
  assert.deepEqual(programToScore({ ...BASE, slide: { kind: "register", add: 7, wrap: true } }, { maxVersion: "1.6" }).def.slide, { add: 7, wrap: true });
});

test("jump steps and a start step play the same after linearisation, and the result round-trips", () => {
  const pulse = {
    steps: [{ set: 100, calls: 1 }, { jump: 3 }, { set: 999, calls: 1 }, { add: 5, calls: 4 }, { add: -5, calls: 4 }],
    loop: 3, reset: true,
  };
  const out = programToScore({ ...BASE, name: "x", pulse });
  assert.deepEqual(out.def.pulsetable, { steps: [{ set: 100, frames: 1 }, { add: 5, frames: 4 }, { add: -5, frames: 4 }], loop: 1 });
  const linear = { steps: [{ set: 100, calls: 1 }, { add: 5, calls: 4 }, { add: -5, calls: 4 }], loop: 1, reset: true };
  assert.deepEqual(roundTrip({ ...BASE, name: "x", pulse }, 1).back.pulse, linear);
  const wave = { steps: [{ gate: true, pitch: { rel: 0 }, calls: 1 }, { gate: true, pitch: { rel: 7 }, calls: 2 }, { gate: false, calls: 3 }], reset: true, start: 1 };
  const started = roundTrip({ ...BASE, name: "x", wave }, 1);
  assert.deepEqual(started.losses, []);
  assert.deepEqual(started.back.wave, { steps: wave.steps.slice(1), reset: true });
  // A jump past the end and a cycle without a timed step end the table.
  const broken = programToScore({ ...BASE, pulse: { steps: [{ set: 100, calls: 1 }, { jump: 9 }], reset: true } });
  assert.deepEqual(broken.def.pulsetable, { steps: [{ set: 100, frames: 1 }] });
  assert.ok(broken.losses.some((l) => l.kind === "value" && /past the last step/.test(l.message)));
  const cycle = programToScore({ ...BASE, pulse: { steps: [{ set: 100, calls: 1 }, { jump: 2 }, { jump: 1 }], reset: true } });
  assert.ok(cycle.losses.some((l) => /no timed step/.test(l.message)));
  assert.equal(isJump({ jump: 0 }), true);
  assert.equal(isJump({ set: 1, calls: 1 }), false);
});

test("values without a SIDWave form are clamped or left out with value and timing losses", () => {
  const base = BASE;
  const kinds = (program, options) => programToScore(program, options).losses.map((l) => `${l.kind}:${l.field}`);
  assert.deepEqual(kinds({ ...base, adsr: [16, 0, 0, -1] }), ["value:adsr[0]", "value:adsr[3]"]);
  assert.deepEqual(kinds({ ...base, waveform: "saw+noise" }), ["value:waveform"]);
  assert.equal(programToScore({ ...base, waveform: "saw+noise" }).def.waveform, "saw");
  assert.equal(programToScore({ ...base, waveform: "bogus" }).def.waveform, "pulse");
  assert.deepEqual(kinds({ ...base, pulseWidth: 0 }), ["value:pulseWidth"]);
  assert.deepEqual(kinds({ ...base, pulseWidth: 4095 }), ["value:pulseWidth"]);
  assert.deepEqual(kinds({ ...base, pulseWidth: 100.5 }), ["value:pulseWidth"]);
  assert.equal(programToScore({ ...base, pulseWidth: 1 }).def.pulse_width, 0.0002);
  assert.deepEqual(kinds({ ...base, pwmSweep: { step: 3, min: 100, max: 3000 } }), ["value:pwmSweep"]);
  assert.deepEqual(kinds({ ...base, filterRoute: { filtered: true } }), ["value:filterRoute"]);
  assert.deepEqual(kinds({ ...base, filterRoute: { filtered: false, mask: 3 } }), ["value:filterRoute"]);
  assert.deepEqual(kinds({ ...base, sourceNote: { abs: 5 } }), ["value:sourceNote"]);
  assert.equal(programToScore({ ...base, sourceNote: { rel: -7 } }).def.source_note, "-7");
  assert.deepEqual(kinds({ ...base, hardRestart: { calls: 3, adsr: [0, 0, 0, 0], test: false } }, { speed: 2 }), ["timing:hardRestart.calls"]);
  assert.deepEqual(programToScore({ ...base, hardRestart: "none" }).def.hard_restart, { frames: 0 });
  assert.equal(programToScore(base).def.hard_restart, undefined);
  assert.deepEqual(programToScore(base, { speed: 2 }).def.hard_restart, { frames: 1 });
  assert.deepEqual(kinds({ ...base, vibrato: { kind: "semitone", depth: 9, rateHz: 20, delayCalls: 3, fadeCalls: 3 } }, { speed: 2 }),
    ["value:vibrato.depth", "value:vibrato.rateHz", "timing:vibrato.delayCalls", "timing:vibrato.fadeCalls"]);
  assert.deepEqual(kinds({ ...base, slide: { kind: "semitone", semitones: 0.4, calls: 4 } }), ["value:slide.semitones"]);
  assert.deepEqual(kinds({ ...base, slide: { kind: "semitone", semitones: 30, calls: 4 } }), ["value:slide.semitones"]);
  assert.deepEqual(programToScore({ ...base, portamento: { kind: "calls", calls: 0 } }).def.portamento, undefined);
  assert.deepEqual(kinds({ ...base, portamento: { kind: "calls", calls: 3 } }, { speed: 2 }), ["timing:portamento.calls"]);
  // Wavetables.
  const wave = (steps, extra = {}) => ({ ...base, wave: { steps, reset: true, ...extra } });
  assert.deepEqual(kinds(wave([{ gate: true, calls: 1 }], { reset: false })), ["value:wave.reset"]);
  assert.deepEqual(kinds(wave([{ waveform: "saw+noise", gate: true, calls: 1 }])), ["value:wave.steps[0].waveform"]);
  assert.deepEqual(kinds(wave([{ waveform: "noise+x", gate: true, calls: 1 }])), ["value:wave.steps[0].waveform"]);
  assert.deepEqual(kinds(wave([{ gate: true, pitch: { reg: 70000 }, slideTo: { rel: 1 }, calls: 1 }])), ["value:wave.steps[0].pitch", "value:wave.steps[0].slideTo"]);
  assert.deepEqual(kinds(wave([{ gate: true, pitch: { abs: 60 }, slideTo: { abs: 72 }, calls: 600 }])), ["timing:wave.steps[0].calls"]);
  assert.deepEqual(programToScore(wave([{ gate: true, calls: 600 }])).def.wavetable, [{ frames: 255 }, { frames: 255 }, { frames: 90 }]);
  assert.deepEqual(programToScore(wave([{ gate: true, calls: 601 }]), { speed: 2 }).def.wavetable, [{ calls: 255 }, { calls: 255 }, { calls: 91 }]);
  assert.deepEqual(kinds(wave(Array.from({ length: 256 }, () => ({ gate: true, calls: 1 })))), ["value:wave.steps"]);
  // Arpeggio: a looping wavetable, or left out next to a wavetable.
  const arp = { offsets: [0, 4, 7], callsPerStep: 2 };
  const arpOut = programToScore({ ...base, arpeggio: arp });
  assert.deepEqual(arpOut.def.wavetable, [{ note: "+0", frames: 2 }, { note: "+4", frames: 2 }, { note: "+7", frames: 2 }]);
  assert.equal(arpOut.def.loop, 0);
  assert.deepEqual(kinds({ ...base, arpeggio: arp, wave: { steps: [{ gate: true, calls: 1 }], reset: true } }), ["value:arpeggio"]);
  // Register tables.
  const pulse = (steps, extra = {}) => ({ ...base, pulse: { steps, reset: true, ...extra } });
  assert.deepEqual(kinds(pulse([{ set: 5000, calls: 1 }])), ["value:pulse.steps[0].set"]);
  assert.deepEqual(kinds(pulse([{ add: 3, cadence: 3, calls: 6 }]), { speed: 2 }), ["timing:pulse.steps[0].add"]);
  assert.deepEqual(kinds(pulse([{ add: 4000, calls: 2 }])), ["value:pulse.steps[0].add"]);
  assert.deepEqual(programToScore(pulse([{ add: 1500, calls: 6 }]), { speed: 2 }).def.pulsetable, { steps: [{ add: 1500, calls: 6 }] });
  assert.deepEqual(programToScore(pulse([{ add: 2, calls: 600 }])).def.pulsetable, { steps: [{ add: 2, frames: 255 }, { add: 2, frames: 255 }, { add: 2, frames: 90 }] });
  assert.deepEqual(programToScore(pulse([{ add: 3, cadence: 2, calls: 1200 }]), { speed: 2 }).def.pulsetable, { steps: [{ add: 3, frames: 255 }, { add: 3, frames: 255 }, { add: 3, frames: 90 }] });
  assert.deepEqual(programToScore(pulse([{ add: 1500, calls: 600 }]), { speed: 2 }).def.pulsetable, { steps: [{ add: 1500, calls: 255 }, { add: 1500, calls: 255 }, { add: 1500, calls: 90 }] });
  assert.deepEqual(programToScore(pulse([{ add: 2.5, calls: 600 }])).def.pulsetable.steps[0], { add: 3, frames: 255 });
  assert.deepEqual(programToScore(pulse([{ set: 7, calls: 600 }]), { speed: 2 }).def.pulsetable.steps, [{ set: 7, frames: 255 }, { set: 7, frames: 45 }]);
  const filter = (steps, extra = {}) => ({ ...base, filter: { steps, reset: true, ...extra } });
  assert.deepEqual(kinds(filter([{ cutoff: 3000, type: 0x01, resonance: 20, calls: 1 }])), ["value:filter.steps[0].resonance", "value:filter.steps[0].type", "value:filter.steps[0].cutoff"]);
  assert.deepEqual(kinds(filter([{ cutoff: 30, calls: 1 }], { wrap: true })), ["value:filter.wrap"]);
  assert.throws(() => programToScore(base, { speed: 9 }), /speed/);
});

test("programFromScore reads 1.0 instruments without speed scaling", () => {
  const legacy = score({
    sidwave: 1.1, tempo: 120, speed: 2,
    instruments: {
      lead: { waveform: "pulse", pulse_width: 0.5, pulsetable: [{ set: 0.25 }, { add: 3, frames: 4 }], vibrato: { depth: 0.2, rate: 5, delay: 3 }, portamento: 3, hard_restart: { frames: 3 } },
      buzz: { waveform: "Sawtooth", pulse_width: 0.5 },
    },
    voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 1, groove: ["C4"] } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
  const lead = programFromScore(legacy, "lead");
  assert.equal(lead.pulseWidth, 2048);
  assert.deepEqual(lead.pulse.steps, [{ set: 1024, calls: 1 }, { add: 3, calls: 4 }]);
  assert.equal(lead.vibrato.delayCalls, 3);
  assert.equal(lead.vibrato.depth, 0.2);
  assert.deepEqual(lead.portamento, { kind: "calls", calls: 3 });
  assert.deepEqual(lead.hardRestart, { calls: 2, adsr: [0, 0, 0, 0], test: false }); // hard_restart is ignored before 1.2
  const buzz = programFromScore(legacy, "buzz");
  assert.equal(buzz.waveform, "saw");
  assert.equal(buzz.pulseWidth, 0); // a 1.0 fraction without a pulse table reaches the player as register 0
});

test("programFromCompiled reads the pulse sweep, arpeggio, source note and routing of a compiled instrument", () => {
  const doc = score({
    sidwave: 1.3, tempo: 120, global_fx: { filter_env: { cutoff_base: 600, voices: [1] } },
    instruments: { s: { waveform: "saw", sync: true, source_note: "+12" } },
    voices: [{ id: 1, waveform: "pulse", patterns: { a: { length: 1, groove: ["C4"], fx: { pwm_sweep: { depth: 600, speed: 2 } } },
      r: { type: "arpeggio", notes: ["C4", "E4", "G4"], frame_rate: 2, length: 1 } } },
    { id: 2, instrument: "s", patterns: { b: { length: 1, groove: ["C4"] } } }],
    // The source channel of a source_note instrument (voice 1) must be silent while it sounds.
    timeline: [{ bars: 1, layers: { v1: "a" } }, { bars: 1, layers: { v1: "r" } }, { bars: 1, layers: { v2: "b" } }],
  });
  const arr = arrangeSidwave(doc);
  const sweep = arr.instruments[arr.voices[0].notes[0].inst];
  const p = programFromScore(doc, arr.voices[0].notes[0].inst, { arrangement: arr });
  assert.deepEqual(p.pwmSweep, { step: sweep.pwStep, min: sweep.pwMin, max: sweep.pwMax });
  assert.ok(p.pwmSweep.step > 0);
  assert.deepEqual(p.filterRoute, { filtered: true });
  const arpNote = arr.voices[0].notes.find((note) => arr.instruments[note.inst].arp.length);
  assert.deepEqual(programFromScore(doc, arpNote.inst, { arrangement: arr }).arpeggio, { offsets: [0, 4, 7], callsPerStep: 2 });
  const s = programFromScore(doc, arr.voices[1].notes[0].inst, { arrangement: arr });
  assert.equal(s.sync, true);
  assert.deepEqual(s.sourceNote, { rel: 12 });
  assert.deepEqual(programFromCompiled({ ...sweep, sourceNote: "C5", restart: { frames: 4, ad: 0, sr: 0, test: false, silent: true } }, { callRate: 50, speed: 1, modern: true }).hardRestart,
    { calls: 4, adsr: [0, 0, 0, 0], test: false, wave: "none" });
});

test("waveform names are canonical", () => {
  assert.equal(waveformBits("Tri+Sawtooth"), 0x30);
  assert.equal(waveformBits("none"), 0);
  assert.equal(waveformBits("square"), undefined);
  assert.equal(canonicalWaveform(0xf0), "triangle+saw+pulse+noise");
  assert.equal(canonicalWaveform(0), "none");
});
