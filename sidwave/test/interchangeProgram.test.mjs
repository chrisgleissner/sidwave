import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSidwave } from "../src/sidwave.js";
import { arrangeSidwave } from "../src/sidwaveCompiler.js";
import { createImportResolver } from "../src/sidwaveLibs.js";
import { exportEvents } from "../src/interchange/events.js";
import {
  canonicalWaveform, isJump, programFromCompiled, programFromScore, programToScore, waveformBits,
} from "../src/interchange/program/index.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
  ? walk(path.join(dir, entry.name)) : entry.name.endsWith(".yaml") ? [path.join(dir, entry.name)] : []);
const CORPUS = [...walk(path.join(ROOT, "data/sound/examples")), ...walk(path.join(ROOT, "test/fixtures"))].sort();
const VERSIONS = ["1.2", "1.3", "1.4", "1.5"];

function readCorpus() {
  const out = [];
  for (const file of CORPUS) {
    const text = fs.readFileSync(file, "utf8");
    if (/^library:/m.test(text)) continue; // a library file is not a score
    out.push({ file: path.relative(ROOT, file), doc: parseSidwave(text, { imports: createImportResolver({ file }) }) });
  }
  return out;
}

/** A minimal score that declares `def` as instrument `name`, at the version and speed the definition needs. */
function scoreWith(name, def, version, speed) {
  const v = speed > 4 && VERSIONS.indexOf(version) < 3 ? "1.5" : version;
  return parseSidwave({
    sidwave: v, tempo: 120, speed, instruments: { [name]: def },
    voices: [{ id: 1, instrument: name, patterns: { a: { length: 1, groove: ["C4"] } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
}

/** The table with equal neighbouring steps joined (not across the loop step). */
function joined(table) {
  const steps = [];
  let loop;
  let last;
  table.steps.forEach((step, i) => {
    const { calls, ...rest } = step;
    const key = JSON.stringify(rest);
    if (i === table.loop) loop = steps.length;
    if (key === last && i !== table.loop) steps[steps.length - 1] = { ...steps[steps.length - 1], calls: steps[steps.length - 1].calls + calls };
    else steps.push({ ...step });
    last = key;
  });
  const { loop: _loop, ...rest } = table;
  return { ...rest, steps, ...(loop !== undefined ? { loop } : {}) };
}

function roundTrip(program, speed, name = program.name ?? "x") {
  const out = programToScore(program, { speed });
  return { ...out, back: programFromScore(scoreWith(name, out.def, out.version, speed), name) };
}

test("sweep_bass from the specification yields its pulse and filter steps", () => {
  const doc = parseSidwave({
    sidwave: 1.2, tempo: 120,
    instruments: { sweep_bass: { waveform: "pulse", pulsetable: { loop: 0, steps: [{ set: 0.35 }, { add: 23, frames: 8 }, { add: -23, frames: 8 }] },
      filtertable: [{ cutoff: 1300, resonance: 10, type: "lowpass" }, { add: -40, frames: 12 }] } },
    voices: [{ id: 1, instrument: "sweep_bass", patterns: { a: { length: 1, groove: ["C2"] } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
  const p = programFromScore(doc, "sweep_bass");
  assert.deepEqual(p.pulse, { steps: [{ set: 1433, calls: 1 }, { add: 23, calls: 8 }, { add: -23, calls: 8 }], loop: 0, reset: true });
  assert.deepEqual(p.filter, { steps: [{ cutoff: 1300, resonance: 10, type: 0x10, calls: 1 }, { add: -40, calls: 12 }], reset: true });
  assert.equal(p.waveform, "pulse");
  assert.deepEqual(p.adsr, [2, 2, 10, 3]);
});

test("every instrument of every corpus score round-trips through programToScore without losses", () => {
  let count = 0;
  for (const { file, doc } of readCorpus()) {
    for (const name of Object.keys(doc.instruments)) {
      const program = programFromScore(doc, name);
      const { losses, back, def } = roundTrip(program, doc.speed, name);
      assert.deepEqual(losses, [], `${file} ${name}: ${JSON.stringify(losses)}`);
      assert.deepEqual(back, program, `${file} ${name}: ${JSON.stringify(def)}`);
      count += 1;
    }
  }
  assert.ok(count >= 400, `only ${count} instruments`);
});

test("the definition-based program has the compiled timing: tables match the compiler's calls", () => {
  let compared = 0;
  for (const { file, doc } of readCorpus()) {
    const views = doc.songs ? [] : [doc];
    for (const view of views) {
      const arr = arrangeSidwave(view);
      const seen = new Set();
      arr.voices.forEach((voice, slot) => voice.notes.forEach((note) => {
        // A centred voice forces a TEST hard restart on its notes; that is the voice's setting, not the instrument's.
        const centred = view.voices.some((v) => v.center && view.voiceSlots.get(v.id) === slot);
        const name = note.instrumentName;
        if (!name || name.startsWith("lib:") || seen.has(note.inst) || !doc.instruments[name]) return;
        seen.add(note.inst);
        const def = doc.instruments[name];
        const compiled = arr.instruments[note.inst];
        const fromDef = programFromScore(doc, name);
        const fromCompiled = programFromCompiled(compiled, arr.fps, name);
        // programFromCompiled joins equal neighbouring steps, which the definition may also write as separate steps.
        if (def.pulsetable && compiled.pulsetable) assert.deepEqual(fromCompiled.pulse, joined(fromDef.pulse), `${file} ${name} pulse`);
        if (def.filtertable && compiled.filtertable) assert.deepEqual(fromCompiled.filter, joined(fromDef.filter), `${file} ${name} filter`);
        if (def.wavetable && !note.chord) assert.deepEqual(fromCompiled.wave, joined(fromDef.wave), `${file} ${name} wave`);
        if (def.hard_restart && compiled.restart && !centred) assert.deepEqual(fromCompiled.hardRestart, fromDef.hardRestart, `${file} ${name} restart`);
        compared += 1;
      }));
    }
  }
  assert.ok(compared >= 100, `only ${compared} instruments compared`);
});

// Deterministic generator of programs that SIDWave 1.2-1.5 can write exactly.
function rng(seed) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
}

function randomProgram(rand, speed) {
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const maybe = (p = 0.5) => rand() < p;
  const duration = () => maybe() ? int(1, 255) : int(1, 255) * speed;
  const capped = (min) => Math.min(255, int(min, 255) * speed);
  const waves = ["triangle", "saw", "pulse", "noise", "triangle+saw", "triangle+pulse", "saw+pulse", "triangle+saw+pulse"];
  const pitch = () => pick([{ rel: int(-24, 24) }, { abs: int(12, 107) }]);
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
  const p = { name: "x", adsr: [int(0, 15), int(0, 15), int(0, 15), int(0, 15)], waveform: pick(waves), ring: maybe(0.2), sync: maybe(0.2) };
  if (maybe()) p.pulseWidth = int(1, 4094);
  if (maybe(0.4)) p.hardRestart = maybe(0.2) ? "none" : { calls: int(1, 255) * speed, adsr: [int(0, 15), int(0, 15), int(0, 15), int(0, 15)], test: maybe(), ...(maybe(0.3) ? { wave: "none" } : {}) };
  if (maybe(0.6)) {
    p.wave = table(() => {
      const step = { gate: maybe(0.8), calls: duration() };
      if (maybe(0.7)) step.waveform = pick([...waves, "none"]);
      for (const flag of ["ring", "sync", "test"]) if (maybe(0.15)) step[flag] = maybe();
      const r = rand();
      if (r < 0.15) step.pitch = { reg: int(0, 0xffff) };
      else if (r < 0.7) step.pitch = pitch();
      if (!step.pitch?.reg && maybe(0.15)) step.slideTo = pitch();
      return step;
    });
    p.wave.reset = true;
  }
  if (maybe(0.5)) {
    p.pulse = table(() => maybe() ? { set: int(0, 4094), calls: duration() } : addStep({}));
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
    p.vibrato = { kind: "semitone", depth: int(3, 600) / 100, rateHz: int(20, 1200) / 100, delayCalls: maybe() ? 0 : capped(1) };
    if (maybe(0.3)) p.vibrato.fadeCalls = int(1, 255) * speed;
  }
  if (maybe(0.3)) p.slide = { kind: "semitone", semitones: pick([-24, -12, -5, -1, 1, 3, 7, 24]), calls: capped(1) };
  if (maybe(0.3)) p.portamento = { kind: "calls", calls: capped(1) };
  if (maybe(0.2)) p.legato = true;
  if (maybe(0.2)) p.sourceNote = pitch();
  return p;
}

test("property: 500 random representable programs round-trip", () => {
  const rand = rng(0x51d);
  for (let i = 0; i < 500; i++) {
    const speed = [1, 1, 2, 3, 4][i % 5];
    const program = randomProgram(rand, speed);
    const { losses, back, def, version } = roundTrip(program, speed);
    assert.deepEqual(losses, [], `#${i}: ${JSON.stringify(losses)}`);
    assert.deepEqual(back, program, `#${i} at speed ${speed} (${version}): ${JSON.stringify(def)}`);
  }
});

test("programToScore reports the lowest version that parses the definition", () => {
  const base = { adsr: [0, 4, 8, 2], waveform: "pulse", ring: false, sync: false };
  assert.equal(programToScore(base).version, "1.2");
  assert.equal(programToScore({ ...base, vibrato: { kind: "semitone", depth: 0.5, rateHz: 5, delayCalls: 0, fadeCalls: 10 } }).version, "1.3");
  assert.equal(programToScore({ ...base, wave: { steps: [{ waveform: "none", gate: true, calls: 1 }], reset: true } }).version, "1.5");
  assert.equal(programToScore({ ...base, wave: { steps: [{ gate: true, pitch: { reg: 0x1cd6 }, calls: 1 }], reset: true } }).version, "1.5");
  assert.equal(programToScore({ ...base, pulse: { steps: [{ set: 0, calls: 1 }], reset: true } }).version, "1.5");
  assert.equal(programToScore({ ...base, pulse: { steps: [{ set: 100, calls: 1 }], reset: true, wrap: true } }).version, "1.5");
  assert.equal(programToScore({ ...base, hardRestart: { calls: 2, adsr: [0, 0, 0, 0], test: false, wave: "none" } }).version, "1.5");
});

test("maxVersion forces older forms and reports typed version losses", () => {
  const base = { adsr: [0, 4, 8, 2], waveform: "pulse", ring: false, sync: false };
  const program = {
    ...base,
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

test("SIDWave 1.6 forms fall back to 1.5 with typed losses (hooks for WP13)", () => {
  const base = { adsr: [0, 4, 8, 2], waveform: "saw", ring: false, sync: false };
  const program = {
    ...base,
    vibrato: { kind: "register", depth: 40, quarterCalls: 3, delayCalls: 0 },
    slide: { kind: "register", add: -24, wrap: false },
    portamento: { kind: "register", add: 30 },
    wave: { steps: [{ gate: true, pitch: "hold", calls: 1 }, { gate: true, pitch: { rel: 12 }, calls: 2 }, { jump: 1 }], reset: true, sharedName: "body" },
    filter: { steps: [{ cutoff: 900, type: 0x30, route: 3, voice3Off: true, calls: 1 }], reset: true },
  };
  for (const maxVersion of ["1.5", "1.6"]) {
    const out = programToScore(program, { maxVersion });
    assert.equal(out.version, "1.2");
    assert.ok(out.losses.every((l) => l.kind === "version" && l.requires === "1.6"), JSON.stringify(out.losses));
    assert.deepEqual(out.losses.map((l) => l.field), [
      "vibrato", "slide", "portamento", "wave.sharedName", "wave.steps", "wave.steps[0].pitch",
      "filter.steps[0].type", "filter.steps[0].route", "filter.steps[0].voice3Off",
    ]);
    assert.equal(out.def.vibrato, undefined);
    assert.equal(out.def.slide, undefined);
    assert.equal(out.def.portamento, undefined);
    // The jump back to step 1 becomes the loop.
    assert.deepEqual(out.def.wavetable, [{ frames: 1 }, { note: "+12", frames: 2 }]);
    assert.equal(out.def.loop, 1);
    assert.deepEqual(out.def.filtertable, { steps: [{ cutoff: 900, type: "lowpass", frames: 1 }] });
  }
});

test("jump steps and a start step are linearised in playing order", () => {
  const base = { adsr: [0, 4, 8, 2], waveform: "pulse", ring: false, sync: false };
  const pulse = {
    steps: [{ set: 100, calls: 1 }, { jump: 3 }, { set: 999, calls: 1 }, { add: 5, calls: 4 }, { add: -5, calls: 4 }],
    loop: 3, reset: true, start: 0,
  };
  const out = programToScore({ ...base, pulse });
  assert.deepEqual(out.def.pulsetable, { steps: [{ set: 100, frames: 1 }, { add: 5, frames: 4 }, { add: -5, frames: 4 }], loop: 1 });
  // A start offset without jumps.
  const started = programToScore({ ...base, pulse: { steps: [{ set: 100, calls: 1 }, { set: 200, calls: 2 }], reset: true, start: 1 } });
  assert.deepEqual(started.def.pulsetable, { steps: [{ set: 200, frames: 2 }] });
  assert.deepEqual(started.losses, []);
  // A jump past the end and a cycle without a timed step end the table.
  const broken = programToScore({ ...base, pulse: { steps: [{ set: 100, calls: 1 }, { jump: 9 }], reset: true } });
  assert.deepEqual(broken.def.pulsetable, { steps: [{ set: 100, frames: 1 }] });
  assert.ok(broken.losses.some((l) => l.kind === "value" && /past the last step/.test(l.message)));
  const cycle = programToScore({ ...base, pulse: { steps: [{ set: 100, calls: 1 }, { jump: 2 }, { jump: 1 }], reset: true } });
  assert.ok(cycle.losses.some((l) => /no timed step/.test(l.message)));
  assert.equal(isJump({ jump: 0 }), true);
  assert.equal(isJump({ set: 1, calls: 1 }), false);
});

test("values without a SIDWave form are clamped or left out with value and timing losses", () => {
  const base = { adsr: [0, 4, 8, 2], waveform: "pulse", ring: false, sync: false };
  const kinds = (program, options) => programToScore(program, options).losses.map((l) => `${l.kind}:${l.field}`);
  assert.deepEqual(kinds({ ...base, adsr: [16, 0, 0, -1] }), ["value:adsr[0]", "value:adsr[3]"]);
  assert.deepEqual(kinds({ ...base, waveform: "saw+noise" }), ["value:waveform"]);
  assert.equal(programToScore({ ...base, waveform: "saw+noise" }).def.waveform, "saw");
  assert.equal(programToScore({ ...base, waveform: "bogus" }).def.waveform, "pulse");
  assert.deepEqual(kinds({ ...base, pulseWidth: 0 }), ["value:pulseWidth"]);
  assert.deepEqual(kinds({ ...base, pulseWidth: 4095 }), ["value:pulseWidth"]);
  assert.deepEqual(kinds({ ...base, pulseWidth: 100.5 }), ["value:pulseWidth"]);
  assert.equal(programToScore({ ...base, pulseWidth: 1 }).def.pulse_width, 0.0002);
  assert.deepEqual(kinds({ ...base, sourceNote: { abs: 5 } }), ["value:sourceNote"]);
  assert.equal(programToScore({ ...base, sourceNote: { rel: -7 } }).def.source_note, "-7");
  assert.deepEqual(kinds({ ...base, hardRestart: { calls: 3, adsr: [0, 0, 0, 0], test: false } }, { speed: 2 }), ["timing:hardRestart.calls"]);
  assert.deepEqual(programToScore({ ...base, hardRestart: "none" }).def.hard_restart, { frames: 0 });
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

test("programFromScore reads 1.0 instruments without speed scaling and resolves cutoffs in Hz", () => {
  const legacy = parseSidwave({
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
  assert.deepEqual(lead.portamento, { kind: "calls", calls: 3 });
  assert.equal(lead.hardRestart, undefined); // ignored before 1.2
  const buzz = programFromScore(legacy, "buzz");
  assert.equal(buzz.waveform, "saw");
  assert.equal(buzz.pulseWidth, 0); // a 1.0 fraction without a pulse table reaches the player as register 0
  const modern = parseSidwave({
    sidwave: 1.3, tempo: 120, speed: 2, sids: [{ id: 1, address: "$D400", model: "6581" }],
    instruments: {
      f: { waveform: "saw", filtertable: { steps: [{ cutoff: "900Hz", resonance: 4 }, { add: 3, frames: 2, type: "bandpass" }], reset: false },
        hard_restart: { frames: 0 }, source_note: "C5", legato: true, slide: { depth: 3, speed: 200 }, ring: true },
    },
    voices: [{ id: 1, instrument: "f", patterns: { a: { length: 1, groove: ["C4"] } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
  const f = programFromScore(modern, "f");
  assert.ok(f.filter.steps[0].cutoff > 0 && Number.isInteger(f.filter.steps[0].cutoff));
  assert.deepEqual(f.filter.steps[1], { add: 3, cadence: 2, type: 0x20, calls: 4 });
  assert.equal(f.filter.reset, false);
  assert.equal(f.hardRestart, "none");
  assert.deepEqual(f.sourceNote, { abs: 72 });
  assert.deepEqual(f.slide, { kind: "semitone", semitones: 3, calls: 255 });
  assert.equal(f.legato, true);
  assert.equal(f.ring, true);
  assert.throws(() => programFromScore(modern, "missing"), /not defined/);
});

test("programFromScore takes what the definition leaves out from the compiled instrument", () => {
  const doc = parseSidwave({
    sidwave: 1.3, tempo: 120,
    instruments: { bare: { wavetable: [{ note: "+12" }, { note: "+0" }] } },
    voices: [{ id: 1, waveform: "saw", adsr: [1, 2, 3, 4], pulse_width: 1000, instrument: "bare",
      patterns: { a: { length: 1, groove: ["C4"], fx: { vibrato: { depth: 0.5, rate: 6, delay: 2, fade: 4 }, slide: { depth: 2, speed: 3 } } },
        r: { type: "arpeggio", notes: ["C4", "E4", "G4"], frame_rate: 2, length: 1 } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
  const arr = arrangeSidwave(doc);
  const note = arr.voices[0].notes[0];
  const compiled = arr.instruments[note.inst];
  const p = programFromScore(doc, "bare", { compiled });
  assert.equal(p.waveform, "saw");
  assert.deepEqual(p.adsr, [1, 2, 3, 4]);
  assert.equal(p.pulseWidth, 1000);
  assert.equal(p.vibrato.kind, "semitone");
  assert.ok(Math.abs(p.vibrato.depth - 0.5) < 0.02 && Math.abs(p.vibrato.rateHz - 6) < 0.2);
  assert.equal(p.vibrato.delayCalls, 2);
  assert.equal(p.vibrato.fadeCalls, 4);
  assert.deepEqual(p.slide, { kind: "semitone", semitones: 2, calls: 3 });
  // An instrument the score does not define is read from the compiled instrument.
  const lib = programFromScore(doc, "lib:kick", { compiled: { ...compiled, arp: [0, 4, 7], arpSpeed: 2 } });
  assert.equal(lib.name, "lib:kick");
  assert.deepEqual(lib.arpeggio, { offsets: [0, 4, 7], callsPerStep: 2 });
});

test("programFromCompiled joins the steps the compiler split and expanded", () => {
  const doc = parseSidwave({
    sidwave: 1.3, tempo: 60, speed: 2,
    instruments: {
      k: { waveform: "tri", adsr: [0, 9, 0, 0], hard_restart: { frames: 2, adsr: [0, 0, 1, 1], test: true },
        wavetable: [{ note: "E3", slide_to: "G#1", frames: 5 }, { gate: false, note: "G#1", frames: 200 }], loop: 1,
        pulsetable: { steps: [{ set: 300 }, { add: 3, frames: 200 }], loop: 1 },
        filtertable: [{ cutoff: 500, resonance: 3, type: "highpass", frames: 200 }, { add: -2, frames: 3 }] },
    },
    voices: [{ id: 1, instrument: "k", patterns: { a: { length: 4, groove: ["C4"] } } }],
    timeline: [{ bars: 1, layers: { v1: "a" } }],
  });
  const arr = arrangeSidwave(doc);
  const compiled = arr.instruments[arr.voices[0].notes[0].inst];
  assert.ok(compiled.wavetable.length > 3, "the compiler expands the glide and splits the long step");
  const p = programFromCompiled(compiled, arr.fps);
  const fromDef = programFromScore(doc, "k");
  assert.deepEqual(p.wave, fromDef.wave);
  assert.deepEqual(p.pulse, fromDef.pulse);
  assert.deepEqual(p.filter, fromDef.filter);
  assert.deepEqual(p.hardRestart, fromDef.hardRestart);
  assert.equal(p.name, undefined);
  assert.deepEqual(p.adsr, [0, 9, 0, 0]);
  const silent = programFromCompiled({ ...compiled, restart: { frames: 0, ad: 0, sr: 0, test: false }, wavetable: undefined, pulsetable: undefined, filtertable: undefined, sourceNote: "+12" }, arr.fps, "s");
  assert.equal(silent.hardRestart, "none");
  assert.deepEqual(silent.sourceNote, { rel: 12 });
  const quiet = programFromCompiled({ ...compiled, restart: { frames: 4, ad: 0, sr: 0, test: false, silent: true } }, arr.fps);
  assert.equal(quiet.hardRestart.wave, "none");
});

test("waveform names are canonical", () => {
  assert.equal(waveformBits("Tri+Sawtooth"), 0x30);
  assert.equal(waveformBits("none"), 0);
  assert.equal(waveformBits("square"), undefined);
  assert.equal(canonicalWaveform(0xf0), "triangle+saw+pulse+noise");
  assert.equal(canonicalWaveform(0), "none");
});

test("every exported instrument carries its program; named ones match programFromScore", () => {
  for (const { file, doc } of readCorpus()) {
    const exported = exportEvents(doc);
    for (const inst of exported.instruments) {
      assert.ok(inst.program, `${file} instrument ${inst.index}`);
      assert.deepEqual(inst.program.adsr.length, 4);
      if (inst.name && doc.instruments[inst.name]?.wavetable) assert.deepEqual(inst.program.wave, programFromScore(doc, inst.name).wave, `${file} ${inst.name}`);
    }
  }
});
