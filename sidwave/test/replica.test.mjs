// `sidwave replica` and `sidwave reconstruct --audible`: how close a score comes to a tune. The tunes are compiled from
// scores written for this test, and each change of a score has one known effect.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { modelOfScore } from "../src/analyze/music.js";
import { buildIr } from "../src/reconstruct/ir.js";
import { recoverScore } from "../src/reconstruct/recover.js";
import { irOfTrace, reconstructSid } from "../src/reconstruct/reconstruct.js";
import { guessingProbability } from "../src/replica/abx.js";
import { findStart, judgeReplica } from "../src/replica/replica.js";
import { compareTimelines } from "../src/replica/differences.js";
import { buildTimeline } from "../src/replica/timeline.js";
import { loudness, perceivedDifference } from "../src/replica/hearing.js";
import { compareFlutter } from "../src/replica/flutter.js";
import { fasterVoice, stepsOf } from "../src/replica/changes.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCli } from "../src/cli.js";
import vm from "node:vm";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const base = () => ({
  sidwave: "1.8", title: "Test", tempo: 125, sids: [{ id: "sid1", address: "$D400", model: "8580" }],
  player: { soft_start: false },
  instruments: {
    lead: { waveform: "pulse", pulse_width: 0.5, adsr: [0, 6, 10, 4], pulsetable: { steps: [{ set: 1500, frames: 1 }, { add: 24, frames: 40 }], loop: 1 } },
    bass: { waveform: "saw", adsr: [0, 8, 6, 3], filtertable: { steps: [{ cutoff: 900, resonance: 4, type: "lowpass", frames: 1 }, { add: 0, frames: 200 }] } },
    kick: { waveform: "tri", adsr: [0, 5, 0, 0], wavetable: [{ wave: "noise", note: "C6", frames: 1 }, { wave: "tri", note: "C4", frames: 2 }, { wave: "tri", note: "C3", frames: 4 }] },
  },
  voices: [
    { id: 1, instrument: "lead", patterns: { a: { length: 0.5, groove: "C4 E4 G4 C5 B4 G4 E4 D4" } } },
    { id: 2, instrument: "bass", patterns: { a: { length: 0.5, groove: "C2 - C3 - G2 - C2 C2" } } },
    { id: 3, instrument: "kick", patterns: { a: { length: 1, groove: "C3 C3 C3 C3" } } },
  ],
  timeline: [{ section: "Main", bars: 2, layers: { v1: "a", v2: "a", v3: "a" } }],
});
const input = (score) => {
  const doc = parseSidwave(typeof score === "string" ? score : YAML.stringify(score));
  return { bytes: new Uint8Array(compileSidwaveBytes(doc, { format: "sid", loop: true }).bytes), model: modelOfScore(doc) };
};
const judge = async (change, options = {}) => {
  const other = base();
  change(other);
  const engine = sharedEngine();
  return (await judgeReplica(input(base()), input(other), { seconds: 3, engine, audioEngine: engine, registersOnly: true, ...options })).report;
};

test("a score is identical to itself and scores 100", async () => {
  const report = await judge(() => {});
  assert.equal(report.verdict, "identical");
  assert.equal(report.score, 100);
  assert.deepEqual(report.groups, []);
});

const CHANGES = [
  ["a wrong note", "wrong_note", 1, (s) => { s.voices[0].patterns.a.groove = "C4 E4 A4 C5 B4 G4 E4 D4"; }],
  ["a missing note", "missing_note", 1, (s) => { s.voices[0].patterns.a.groove = "C4 E4 - C5 B4 G4 E4 D4"; }],
  ["an extra note", "extra_note", 2, (s) => { s.voices[1].patterns.a.groove = "C2 - C3 G2 G2 - C2 C2"; }],
  ["another waveform", "waveform", 2, (s) => { s.instruments.bass.waveform = "tri"; }],
  ["another pulse width", "pulse_width", 1, (s) => { s.instruments.lead.pulsetable.steps[0].set = 300; }],
  ["another envelope", "level", 2, (s) => { s.instruments.bass.adsr = [0, 8, 1, 3]; }],
  ["another cutoff", "cutoff", undefined, (s) => { s.instruments.bass.filtertable.steps[0].cutoff = 300; }],
];
for (const [name, expected, voice, change] of CHANGES) {
  test(`${name} is audible and classified as ${expected}`, async () => {
    const report = await judge(change);
    assert.equal(report.verdict, "audible");
    assert.ok(report.score < 100);
    // A note that is filtered also changes when the filter is on, so its class need not be the first one.
    assert.ok(report.groups.slice(0, 3).some((g) => g.class === expected && g.voice === voice), JSON.stringify(report.groups.map((g) => [g.class, g.voice])));
  });
}

test("a difference below the hearing thresholds is not audible, but not identical", async () => {
  const report = await judge((s) => { s.instruments.bass.filtertable.steps[0].cutoff = 902; });
  assert.equal(report.verdict, "transparent");
  assert.equal(report.score, 100);
});

test("ring modulation counts on a triangle and not on a waveform without one", async () => {
  assert.equal((await judge((s) => { s.instruments.bass.ring = true; })).verdict, "transparent");
  const triangle = base(), ringing = base();
  triangle.instruments.bass.waveform = "tri";
  Object.assign(ringing.instruments.bass, { waveform: "tri", ring: true });
  const engine = sharedEngine();
  const { report } = await judgeReplica(input(triangle), input(ringing), { seconds: 3, engine, audioEngine: engine, registersOnly: true });
  assert.ok(report.groups.some((g) => g.class === "waveform" && g.voice === 2), JSON.stringify(report.groups));
});

test("the comparison of the sound agrees with the registers", async () => {
  assert.equal((await judge(() => {}, { registersOnly: false })).verdict, "identical");
  const report = await judge((s) => { s.instruments.bass.waveform = "noise"; }, { registersOnly: false });
  assert.equal(report.verdict, "audible");
  assert.ok(report.audible.seconds > 0.3, JSON.stringify(report.audible));
});

test("an audible reconstruction keeps the ring modulation of a note that never changes its waveform", async () => {
  const doc = base();
  doc.instruments = { ...doc.instruments, lead: { waveform: "tri", ring: true, adsr: [0, 4, 10, 2], wavetable: [{ wave: "tri", ring: true, calls: 1 }] } };
  const engine = sharedEngine();
  const { score } = await reconstructSid(input(doc).bytes, { engine, seconds: 3, audible: true });
  const instruments = Object.values(YAML.parse(score).instruments);
  const played = instruments.filter((inst) => inst.ring);
  assert.ok(played.length > 0);
  for (const inst of played) assert.ok(inst.wavetable.some((step) => step.ring !== false), JSON.stringify(inst));
});

test("a note that ends inside the program of a longer note keeps its pitch in the release", async () => {
  const doc = base();
  // Equal starts; the long note goes down an octave exactly where the short one releases.
  const step = (note, calls) => ({ wave: "pulse", note, calls });
  const common = { waveform: "pulse", adsr: [0, 4, 10, 9], pulse_width: 0.5, hard_restart: { frames: 2 } };
  doc.instruments = { ...doc.instruments, lead: { ...common, wavetable: [step("+0", 6), step("-12", 20)] }, short: { ...common, wavetable: [step("+0", 6)] } };
  doc.voices = [{ id: 1, instrument: "lead", patterns: { a: { length: 1, groove: ["C5", { note: "C5", inst: "short", gate_off: 18 }, "E5", { note: "E5", inst: "short", gate_off: 18 }] } } }];
  doc.timeline = [{ bars: 2, layers: { v1: "a" } }];
  const engine = sharedEngine();
  const { score } = await reconstructSid(input(doc).bytes, { engine, seconds: 4, audible: true });
  const { report } = await judgeReplica(input(doc), input(score), { seconds: 4, engine, audioEngine: engine, registersOnly: true });
  assert.ok(!report.groups.some((group) => /pitch|note/.test(group.class)), JSON.stringify(report.groups.slice(0, 2)));
});

test("a note whose last table step has another pitch than its release keeps both", async () => {
  const doc = base();
  // A drum: the pitch jumps up for one call and returns to the note's pitch in the call of the gate-off.
  doc.instruments = { drum: { waveform: "tri", adsr: [0, 7, 5, 8], wavetable: [{ wave: "pulse" }, { wave: "tri", note: "+16" }, { wave: "tri", note: "+0", gate: false, frames: 12 }] } };
  doc.voices = [{ id: 1, instrument: "drum", patterns: { a: { length: 1, groove: "E5 E5 C5 E5" } } }];
  doc.timeline = [{ bars: 2, layers: { v1: "a" } }];
  const engine = sharedEngine();
  const { score } = await reconstructSid(input(doc).bytes, { engine, seconds: 4, audible: true });
  const { report } = await judgeReplica(input(doc), input(score), { seconds: 3, engine, audioEngine: engine, registersOnly: true });
  assert.equal(report.score, 100, JSON.stringify(report.groups.slice(0, 2)));
});

test("a tune that stops writing before the end of the recording is followed by silence, not by its start", async () => {
  const doc = base();
  doc.timeline = [{ section: "Main", bars: 1, layers: { v1: "a", v2: "a", v3: "a" } }];
  const { prg: _prg, bytes } = compileSidwaveBytes(parseSidwave(YAML.stringify(doc)), { format: "sid", loop: false });
  const engine = sharedEngine();
  const { score, report } = await reconstructSid(new Uint8Array(bytes), { engine, seconds: 9, audible: true });
  assert.ok(report.compile.ok);
  const { tempo, timeline } = YAML.parse(score);
  assert.ok(timeline.reduce((sum, section) => sum + section.bars, 0) * 240 / tempo > 8.9);
});

test("a click of the volume register before the first note is no difference of the music", async () => {
  // Both files wait eight calls before the music; only the second one changes the volume in them.
  const wait = (volume) => ({ soft_start: false, start: Array.from({ length: 8 }, (_, i) => [{ reg: "$D418", value: i >= 3 && i < 6 ? volume : 15 }]) });
  const quiet = { ...base(), player: wait(15) };
  const click = { ...base(), player: wait(0) };
  const engine = sharedEngine();
  const { report } = await judgeReplica(input(quiet), input(click), { seconds: 3, engine, audioEngine: engine });
  assert.ok(!report.groups.some((group) => group.class === "sound"), JSON.stringify(report.groups.slice(0, 2)));
});

test("an audible reconstruction of a tune with sweeps, drums, bends and several calls per frame cannot be told apart", { timeout: 120_000 }, async () => {
  const tune = base();
  tune.speed = 2;
  tune.instruments.lead.vibrato = { depth: 0.3, rate: 6, delay: 4 };
  tune.instruments.bass.filtertable = { steps: [{ cutoff: 1600, frames: 1 }, { add: -40, frames: 24 }] };
  const original = input(tune);
  const engine = sharedEngine();
  const result = await reconstructSid(original.bytes, { engine, seconds: 5, audible: true });
  const { report } = await judgeReplica({ bytes: original.bytes }, input(result.score), { seconds: 4, engine, audioEngine: engine });
  assert.notEqual(report.verdict, "audible", JSON.stringify(report.groups.slice(0, 3)));
  assert.equal(report.score, 100);
});

test("the judge ignores cutoffs below the lowest notes and a sweep that the other tune meets a step later", { timeout: 120_000 }, async () => {
  const engine = sharedEngine();
  const judged = async (one, other) => {
    const tune = (steps) => ({ ...base(), instruments: { ...base().instruments, bass: { ...base().instruments.bass, filtertable: { steps } } } });
    const { report } = await judgeReplica(input(tune(one)), input(tune(other)), { seconds: 3, engine, registersOnly: true });
    return report.groups.some((group) => group.class === "cutoff");
  };
  const low = (cutoff) => [{ cutoff, resonance: 4, type: "lowpass", frames: 1 }, { add: 0, frames: 200 }];
  assert.equal(await judged(low(0), low(16)), false);
  assert.equal(await judged(low(0), low(200)), true);
});

test("an audible reconstruction keeps a restart that silences the oscillator and leaves the envelope alone", { timeout: 120_000 }, async () => {
  const tune = base();
  tune.instruments.lead = { waveform: "pulse", adsr: [0, 4, 15, 10], hard_restart: { frames: 1, adsr: [0, 4, 15, 10], test: true, wave: "none" }, wavetable: [{ wave: "pulse", frames: 3 }, { wave: "pulse", gate: false, frames: 100 }] };
  const original = input(tune);
  const engine = sharedEngine();
  // The restart also drops the waveform of the wavetable step that is due after the gate-off.
  const calls = irOfTrace(await engine.trace({ sid: original.bytes, seconds: 1, sampleRate: 8000 }), {}).calls.map((call) => call.sids[0].regs[4]);
  assert.ok(calls.includes(0x08) && !calls.includes(0x48), String(calls));
  const result = await reconstructSid(original.bytes, { engine, seconds: 5, audible: true });
  assert.match(result.score, /test: true/);
  const { report } = await judgeReplica({ bytes: original.bytes }, input(result.score), { seconds: 4, engine, registersOnly: true });
  assert.equal(report.score, 100, JSON.stringify(report.groups.slice(0, 3)));
});

test("a restart that clears the envelope and then sets that of the next note keeps the cleared envelope", () => {
  const writes = [];
  for (let k = 0; k < 480; k += 1) {
    const at = 5000 + k * 19_656, step = k % 12, cleared = step === 10, note = [4096, 5120][Math.floor(k / 12) % 2];
    [[0, note & 255], [1, note >> 8], [2, 0], [3, 8], [5, cleared ? 0 : 0x5c], [6, cleared ? 0 : 0xb9], [4, step < 8 ? 0x41 : step < 10 ? 0x40 : 0x08], [24, 15]].forEach(([reg, value], i) => writes.push(0, reg, value, at + i * 10));
  }
  const { text } = recoverScore(buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 482 * 19_656 }), { audible: true });
  // The two calls stay notes of their own, because one restart has one envelope.
  assert.doesNotMatch(text, /hard_restart:\n\s+frames: 2/);
});

test("an audible reconstruction does not share a table that moves on during the release of a note with a changed envelope", { timeout: 120_000 }, async () => {
  const tune = base();
  const rise = (hold) => ({ waveform: "tri", adsr: [0, 4, 12, 10], hard_restart: { frames: 1 }, wavetable: [{ wave: "tri", frames: 10 }, { wave: "tri", gate: false, frames: hold }, { wave: "tri", gate: false, note: "+2", frames: 100 }] });
  tune.instruments.lead = rise(4);
  tune.instruments.still = rise(100);
  const envelope = { note: "~", set: { adsr: [2, 4, 8, 10] } };
  tune.voices[0].patterns.a = { length: 0.125, groove: ["C4", envelope, "~ ~ ~ ~ ~ ~", "E4@still", envelope, "~ ~ ~ ~ ~ ~"] };
  const original = input(tune);
  const engine = sharedEngine();
  const result = await reconstructSid(original.bytes, { engine, seconds: 5, audible: true });
  const { report } = await judgeReplica({ bytes: original.bytes }, input(result.score), { seconds: 4, engine, registersOnly: true });
  assert.equal(report.score, 100, JSON.stringify(report.groups.slice(0, 3)));
});

test("an audible reconstruction keeps a pulse width of 1 and turns ring modulation off within a note", { timeout: 120_000 }, async () => {
  const tune = base();
  tune.instruments.lead = { waveform: "tri", ring: true, adsr: [0, 4, 12, 4], hard_restart: { frames: 1 }, wavetable: [{ wave: "tri", frames: 6 }, { wave: "tri", ring: false, frames: 6 }, { wave: "tri", ring: false, note: "+12", frames: 1 }] };
  tune.instruments.bass = { waveform: "pulse", adsr: [0, 4, 12, 4], hard_restart: { frames: 1 }, pulsetable: { steps: [{ set: 0.00025, frames: 1 }, { add: 255, frames: 1 }, { add: 64, frames: 20 }] } };
  const original = input(tune);
  const engine = sharedEngine();
  const result = await reconstructSid(original.bytes, { engine, seconds: 5, audible: true });
  const { report } = await judgeReplica({ bytes: original.bytes }, input(result.score), { seconds: 4, engine, audioEngine: engine, registersOnly: true });
  assert.equal(report.score, 100, JSON.stringify(report.groups.slice(0, 3)));
});

test("noise combined with a waveform is written to the control register and recovered", { timeout: 120_000 }, async () => {
  const tune = base();
  tune.instruments.kick = { waveform: "tri", adsr: [0, 9, 0, 3], hard_restart: { frames: 2, test: true }, wavetable: [{ wave: "saw+pulse", note: "+12", frames: 3 }, { wave: "noise+tri", sync: true, note: "+0", frames: 6 }] };
  assert.throws(() => parseSidwave(YAML.stringify({ ...tune, sidwave: "1.7" })), /noise combined with a waveform in a wavetable step/);
  const original = input(tune);
  const engine = sharedEngine();
  const trace = await engine.trace({ sid: original.bytes, seconds: 1, sampleRate: 8000 });
  const controls = new Set();
  for (let i = 0; i < trace.count; i += 1) if (trace.records[4 * i + 1] === 18) controls.add(trace.records[4 * i + 2] & 0xf6);
  assert.ok(controls.has(0x92), [...controls].join(" "));
  const result = await reconstructSid(original.bytes, { engine, seconds: 5, audible: true });
  assert.match(result.score, /noise\+tri/);
  const { report } = await judgeReplica({ bytes: original.bytes }, input(result.score), { seconds: 4, engine, audioEngine: engine, registersOnly: true });
  assert.equal(report.score, 100, JSON.stringify(report.groups.slice(0, 3)));
});

test("an audible reconstruction gets samples of a voice back as samples of the score", { timeout: 120_000 }, async () => {
  const tune = base();
  tune.voices.pop();
  delete tune.timeline[0].layers.v3;
  delete tune.instruments.kick;
  tune.samples = { method: "oscillator", rate: 7819, defs: { hit: { synth: { osc: "sine", freq: 300, ms: 180 } } }, triggers: [{ sample: "hit", bar: 1, beat: 2 }, { sample: "hit", bar: 2, beat: 1 }] };
  const original = input(tune);
  const engine = sharedEngine();
  const result = await reconstructSid(original.bytes, { engine, seconds: 5, audible: true });
  const { samples } = parseSidwave(result.score);
  assert.ok(samples?.oscillator, "the score has oscillator samples");
  const { report } = await judgeReplica({ bytes: original.bytes }, input(result.score), { seconds: 4, engine, audioEngine: engine, registersOnly: true });
  assert.ok(report.score >= 98, `${report.score} ${JSON.stringify(report.groups.slice(0, 3))}`);
});

test("the listening test page's probability of guessing follows the binomial distribution", () => {
  assert.equal(guessingProbability(0, 16), 1);
  assert.ok(Math.abs(guessingProbability(12, 16) - 0.0384) < 0.0001);
  assert.ok(Math.abs(guessingProbability(16, 16) - 2 ** -16) < 1e-9);
});

test("--corpus --reconstruct writes the scores, judges them and records the change since the last run", { timeout: 180_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-corpus-"));
  try {
    fs.writeFileSync(path.join(dir, "one.sid"), input(base()).bytes);
    fs.writeFileSync(path.join(dir, "tunes.json"), JSON.stringify([{ id: "one", sid: "one.sid", score: "one.yaml", seconds: 3 }]));
    const run = async () => {
      let out = "";
      const code = await runCli(["replica", "--corpus", "tunes.json", "--reconstruct", "--registers-only", "--ledger", "ledger.jsonl", "--json"], { cwd: dir, out: (text) => { out += text; }, err: () => {} });
      return { code, result: JSON.parse(out).result };
    };
    const first = await run();
    assert.equal(first.code, 0, JSON.stringify(first.result));
    assert.equal(first.result.summary.meanScore, 100);
    assert.match(fs.readFileSync(path.join(dir, "one.yaml"), "utf8"), /^sidwave: "1\.8"/);
    const second = await run();
    assert.equal(second.result.results[0].change, 0);
    assert.equal(fs.readFileSync(path.join(dir, "ledger.jsonl"), "utf8").trim().split("\n").length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a new attack at frequency 0 is not a missing note when both tunes sound the same afterwards", () => {
  const timeline = (writes) => buildTimeline({ records: Float64Array.from(writes.flatMap(([reg, value, seconds]) => [0, reg, value, seconds * 985_248])),
    count: writes.length, clock: "PAL", originCycle: 0 }, 4);
  // A held triangle stops at 1 s (frequency 0) and sounds again from `back` on; only the original starts its envelope again at 1 s.
  const tune = (attack, back) => timeline([[24, 15, 0], [5, 0, 0], [6, 0xf0, 0], [1, 0x10, 0.1], [4, 0x11, 0.1], [1, 0, 1],
    ...(attack ? [[4, 0x10, 1.0001], [4, 0x11, 1.0002]] : []), ...(back ? [[1, 0x20, back]] : [])]);
  const missing = (replica) => compareTimelines(tune(true, 2.8), replica, ["8580"]).filter((d) => d.class === "missing_note").length;
  assert.equal(missing(tune(false, 2.8)), 0);
  // A replica that stays silent does miss the note.
  assert.equal(missing(tune(false, 0)), 1);
});

test("a fast pitch sweep that starts up to 3 ms later is the same, and one that is four semitones lower is not", () => {
  // A player that is called 300 times per second lowers the pitch by a semitone in every call and starts again after 20 calls.
  const sweep = (late, lower) => {
    const writes = [[24, 15, 0], [5, 0, 0], [6, 0xf0, 0], [4, 0x11, 0.01]];
    for (let k = 0; k < 600; k++) {
      const freq = Math.round(0x8000 * 2 ** (-(k % 20 + lower) / 12)), at = 0.02 + k / 300 + late;
      writes.push([0, freq & 255, at], [1, freq >> 8, at + 0.00001]);
    }
    return buildTimeline({ records: Float64Array.from(writes.flatMap(([reg, value, seconds]) => [0, reg, value, seconds * 985_248])),
      count: writes.length, clock: "PAL", originCycle: 0 }, 2);
  };
  const pitch = (replica) => compareTimelines(sweep(0, 0), replica, ["8580"]).filter((d) => d.class === "pitch" || d.class === "wrong_note");
  for (const late of [0.0005, 0.001, 0.0015, 0.002, 0.0025, 0.003]) assert.deepEqual(pitch(sweep(late, 0)), [], `${late} s later`);
  assert.ok(pitch(sweep(0, 4)).length > 0, "a sweep four semitones lower is a difference");
  assert.ok(pitch(sweep(0.02, 0)).length > 0, "a sweep 20 ms later is a difference");
});

test("short notes that start half a millisecond later have the same envelope, and louder ones have not", () => {
  // Notes of 20 ms every 40 ms with the fastest attack, which takes 2.3 ms.
  const notes = (late, sustain) => {
    const writes = [[24, 15, 0], [1, 0x20, 0], [5, 0, 0], [6, sustain << 4, 0]];
    for (let k = 0; k < 60; k++) writes.push([4, 0x21, 0.0201 + 0.0403 * k + late], [4, 0x20, 0.0401 + 0.0403 * k + late]);
    return buildTimeline({ records: Float64Array.from(writes.flatMap(([reg, value, seconds]) => [0, reg, value, seconds * 985_248])),
      count: writes.length, clock: "PAL", originCycle: 0 }, 2.5);
  };
  const differences = (replica) => compareTimelines(notes(0, 5), replica, ["8580"]);
  for (const late of [0.0002, 0.0005, 0.0009]) assert.deepEqual(differences(notes(late, 5)), [], `${late} s later`);
  assert.ok(differences(notes(0, 8)).some((d) => d.class === "level"));
});

/** Runs the script of a listening test page with a minimal page around it; `answer` gets the drawn X (0 = A, 1 = B). */
function takeListeningTest(html, answer) {
  const nodes = new Map();
  const element = (id) => {
    if (!nodes.has(id)) nodes.set(id, { textContent: "", disabled: false, hidden: true, classList: { remove() {}, toggle() {} }, insertRow: () => ({ insertCell: () => ({}) }) });
    return nodes.get(id);
  };
  let drawn = 0, n = 0;
  const context = vm.createContext({ document: { getElementById: element }, crypto: { getRandomValues: (bytes) => { drawn = n++ % 2; bytes[0] = drawn; return bytes; } } });
  vm.runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);
  for (let trial = 0; trial < 16; trial++) element(answer(drawn) === 0 ? "isA" : "isB").onclick();
  return { verdict: element("verdict").textContent, shown: !element("end").hidden, locked: element("isA").disabled };
}

test("--abx writes a listening test with the sound of both tunes, which counts the answers", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abx-"));
  try {
    fs.writeFileSync(path.join(dir, "original.sid"), input(base()).bytes);
    const other = base();
    other.voices[0].patterns.a.groove = "C4 E4 A4 C5 B4 G4 E4 D4";
    fs.writeFileSync(path.join(dir, "score.yaml"), YAML.stringify(other));
    let errors = "";
    const run = (...more) => runCli(["replica", "original.sid", "score.yaml", "--seconds", "6", "--abx", "test.html", ...more], { cwd: dir, out: () => {}, err: (text) => { errors += text; } });
    assert.equal(await run(), 1, errors);
    const html = fs.readFileSync(path.join(dir, "test.html"), "utf8");
    const data = JSON.parse(html.match(/const DATA=(\[.*?\]),TRIALS=16;/)[1]);
    assert.ok(data.length >= 1);
    for (const { a, b } of data) {
      const [original, replica] = [a, b].map((text) => Buffer.from(text, "base64"));
      for (const wav of [original, replica]) {
        assert.equal(wav.toString("latin1", 0, 4) + wav.toString("latin1", 8, 16), "RIFFWAVEfmt ");
        assert.equal(wav.readUInt32LE(4), wav.length - 8);
        assert.equal(wav.readUInt32LE(40), wav.length - 44);
        // Four seconds of 16-bit samples that are not silent.
        assert.equal(wav.length - 44, 4 * 2 * wav.readUInt32LE(24));
        assert.ok(wav.subarray(44).some((byte) => byte !== 0));
      }
    }
    assert.ok(data.some(({ a, b }) => a !== b), "the excerpts contain the wrong note");
    const sharp = takeListeningTest(html, (drawn) => drawn);
    assert.match(sharp.verdict, /^16 of 16 right\. This listener hears a difference/);
    assert.ok(sharp.shown && sharp.locked);
    // X alternates in this test, so somebody who always answers A is right half of the time.
    assert.match(takeListeningTest(html, () => 0).verdict, /^8 of 16 right\. No evidence of a difference/);
    // An existing page is replaced only on request.
    fs.writeFileSync(path.join(dir, "test.html"), "kept");
    assert.notEqual(await run(), 0);
    assert.equal(fs.readFileSync(path.join(dir, "test.html"), "utf8"), "kept");
    assert.match(errors, /--force/);
    await run("--force");
    assert.notEqual(fs.readFileSync(path.join(dir, "test.html"), "utf8"), "kept");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the start of a tune with a long pause is found, and repeated bars do not move it", () => {
  // Three voices with uneven distances, so that no other lag fits all notes.
  const notes = [0, 0.3, 0.45, 0.9, 1.05, 1.5, 2.1, 2.22, 2.7, 3.3, 3.42, 4.0, 4.8, 5.1, 5.25, 6];
  const voices = (from) => [0, 1, 2].map((v) => notes.map((time) => ({ time: from + time * (1 + v / 10) })));
  assert.ok(Math.abs(findStart(voices(7.8), voices(0.02)) + 7.78) < 0.002);
  assert.ok(Math.abs(findStart(voices(0.02), voices(0.5)) - 0.48) < 0.002);
  // Notes that only partly agree at a far distance do not count.
  const other = [0, 1, 2].map((v) => notes.map((time, i) => ({ time: time * (1 + v / 10) + (i % 2 ? 9 : 0) })));
  assert.ok(Math.abs(findStart(voices(0), other)) < 0.01);
  assert.equal(findStart([[], [], []], voices(0)), undefined);
});

test("a slide or a small vibrato that is a few milliseconds ahead is the same, and a wide one that is 25 ms ahead is not", () => {
  const FRAME = 19_656, RATE = FRAME / 8;
  /** One held note whose register pair at `reg` follows `value(call)`, eight calls per frame. */
  const timeline = (reg, value) => {
    const writes = [[0, 0], [1, 16], [2, 0], [3, 8], [5, 0], [6, 0xf0], [24, 15], [4, reg ? 0x41 : 0x21]].map(([r, v], i) => [0, r, v, 100 + 10 * i]);
    for (let k = 1; k < 800; k += 1) writes.push([0, reg, value(k) & 255, k * RATE], [0, reg + 1, value(k) >> 8, k * RATE + 10]);
    return buildTimeline({ records: Float64Array.from(writes.flat()), count: writes.length, clock: "PAL", originCycle: 0, horizonCycles: 100 * FRAME }, 1.8);
  };
  const audible = (reg, value, by) => compareTimelines(timeline(reg, value), timeline(reg, (k) => value(Math.max(0, k + by))), ["8580"]).length > 0;
  const wave = (middle, depth) => (k) => Math.round(middle + depth * Math.sin(k / 9));
  assert.deepEqual(compareTimelines(timeline(0, wave(4096, 1500)), timeline(0, (k) => wave(4096, 1500)(k + 1)), ["8580"]), []);
  assert.equal(audible(0, wave(4096, 1500), 10), true);
  assert.equal(audible(0, wave(4096, 35), 4), false);
  assert.equal(audible(2, wave(1800, 1500), 1), false);
});

test("the last samples of a sound that move by a single step are the same as a held volume, and louder ones are not", () => {
  // A held note, and 0.3 seconds of samples at 8 kHz from 0.5 s on, whose last tenth of a second moves by `depth`.
  const tune = (depth) => {
    const writes = [[0, 0], [1, 16], [5, 0], [6, 0xf0], [24, 7], [4, 0x21]].map(([r, v], i) => [0, r, v, 100 + 10 * i]);
    const start = 492_624, samples = depth ? 2400 : 1600;
    for (let i = 0; i < samples; i += 1) writes.push([0, 24, i < 1600 ? (i * 5) % 16 : 7 + (i % 16 < 8 ? depth : 0), start + i * 123]);
    writes.push([0, 24, 7, start + samples * 123]);
    return buildTimeline({ records: Float64Array.from(writes.flat()), count: writes.length, clock: "PAL", originCycle: 0, horizonCycles: 1.5 * 985_248 }, 1.3);
  };
  assert.deepEqual(compareTimelines(tune(1), tune(0), ["8580"]), []);
  assert.deepEqual(compareTimelines(tune(0), tune(1), ["8580"]), []);
  assert.ok(compareTimelines(tune(4), tune(0), ["8580"]).some(({ class: kind }) => kind === "sample"));
});

test("a pitch that a player writes for half a millisecond in each call is not heard, and one that stays for half of the call is", () => {
  const RATE = 4700;
  /** A held note whose pitch is another one for `cycles` cycles at the start of each call, 200 calls per second. */
  const tune = (cycles) => {
    const writes = [[0, 0], [1, 16], [5, 0], [6, 0xf0], [24, 15], [4, 0x21]].map(([r, v], i) => [0, r, v, 100 + 10 * i]);
    for (let k = 1; k < 300; k += 1) if (cycles) writes.push([0, 1, 20, k * RATE], [0, 1, 16, k * RATE + cycles]);
    return buildTimeline({ records: Float64Array.from(writes.flat()), count: writes.length, clock: "PAL", originCycle: 0, horizonCycles: 300 * RATE }, 1.4);
  };
  assert.deepEqual(compareTimelines(tune(500), tune(0), ["8580"]), []);
  assert.ok(compareTimelines(tune(2500), tune(0), ["8580"]).some(({ class: kind }) => kind === "pitch"));
});

test("jumps at half the speed, or that last twice as long, are heard although every value comes within 5 ms", () => {
  // A player that is called 400 times per second; `value` gives the frequency of a call.
  const trace = (value, every = 1) => {
    const writes = [[24, 15, 0], [5, 0, 0], [6, 0xf0, 0], [4, 0x21, 0.001]];
    for (let k = 0; k < 800; k += every) { const freq = value(k / every); writes.push([0, freq & 255, 0.002 + k / 400], [1, freq >> 8, 0.00202 + k / 400]); }
    return { records: Float64Array.from(writes.flatMap(([reg, x, at]) => [0, reg, x, at * 985_248])), count: writes.length, clock: "PAL", originCycle: 0 };
  };
  const flutter = (x, y) => compareFlutter(x, y, buildTimeline(x, 2), buildTimeline(y, 2));
  const trill = trace((k) => k % 2 ? 1113 : 556), slow = trace((k) => k % 2 ? 1113 : 556, 2);
  assert.deepEqual(flutter(trill, trill), []);
  assert.equal(flutter(trill, slow)[0].class, "flutter");
  assert.match(flutter(trill, slow)[0].original, /jumps (39\d|40\d) times/);
  // One call in eight is two octaves higher, or two of them.
  const hits = trace((k) => k % 8 ? 1873 : 7492), long = trace((k) => k % 8 > 1 ? 1873 : 7492);
  assert.ok(Math.abs(flutter(hits, long)[0].amount - 3) < 0.1);
  // The same trill one call later is the same, and so is a slow arpeggio at another speed: its notes are judged one by one.
  assert.deepEqual(flutter(trill, trace((k) => k % 2 ? 556 : 1113)), []);
  assert.deepEqual(flutter(trace((k) => (k >> 4) % 2 ? 1113 : 556), trace((k) => (k >> 5) % 2 ? 1113 : 556)), []);
});

test("the pitch of a voice that the TEST bit stops does not count as a jump", () => {
  const trace = (silent) => {
    const writes = [[24, 15, 0], [5, 0, 0], [6, 0xf0, 0]];
    for (let k = 0; k < 800; k += 1) { const test = k % 4 === 0; writes.push([4, test ? 0x49 : 0x41, 0.001 + k / 400], [1, test ? silent : 16, 0.00102 + k / 400]); }
    return { records: Float64Array.from(writes.flatMap(([reg, x, at]) => [0, reg, x, at * 985_248])), count: writes.length, clock: "PAL", originCycle: 0 };
  };
  const [x, y] = [trace(16), trace(200)];
  assert.deepEqual(compareFlutter(x, y, buildTimeline(x, 2), buildTimeline(y, 2)), []);
});

test("the comparison of fast jumps ends for every position of the first call", () => {
  // At these origins the end of some half-second window, computed back from the cycle, still falls into the window before.
  for (const originCycle of [12345.678, 339745.37]) {
    const trace = { records: Float64Array.from([0, 4, 0x41, originCycle + 10, 0, 1, 16, originCycle + 20]), count: 2, clock: "PAL", originCycle };
    assert.deepEqual(compareFlutter(trace, trace, buildTimeline(trace, 100), buildTimeline(trace, 100)), []);
  }
});

test("a moment in which the original differs from itself at another start delay is not a difference of the replica", async () => {
  const { bytes } = input(base());
  // The sound is made up: a tone, in which some renderings have a loud burst of another tone at 1.5 s.
  const render = (burst) => ({ samples: Int16Array.from({ length: 44_100 * 6 }, (_, i) => 6000 * Math.sin(i / 20) + (burst && Math.abs(i / 44_100 - 1.5) < 0.05 ? 20_000 * Math.sin(i / 3) : 0)) });
  const judge = async (originalBursts, replicaBursts) => {
    const delays = [];
    let renders = 0;
    const audioEngine = { render: async ({ powerOnDelay }) => {
      if (powerOnDelay !== undefined) { delays.push(powerOnDelay); return render(delays.length % 2 ? originalBursts : replicaBursts); }
      renders += 1;
      return render(renders === 2);
    } };
    const { report } = await judgeReplica({ bytes }, { bytes }, { seconds: 3, engine: sharedEngine(), audioEngine });
    return { report, delays };
  };
  const steady = await judge(false, true), random = await judge(true, true), once = await judge(false, false);
  assert.deepEqual([...new Set(steady.report.differences.map((d) => d.class))], ["sound"]);
  assert.equal(steady.delays.length, 6);
  assert.deepEqual(random.report.differences, []);
  // The first of the other delays already explains the moment.
  assert.equal(random.delays.length, 2);
  // So does a replica that does not have the burst with another delay.
  assert.deepEqual(once.report.differences, []);
});

test("the faint end of a release may differ, and a sound that is missing may not", () => {
  // Half a second of a loud tone, then a faint one; `faint` and `loud` are the amplitudes.
  const sound = (loud, faint, hz = 500) => loudness(Int16Array.from({ length: 44_100 }, (_, i) => i < 22_050 ? loud * Math.sin(i * 0.07) : faint * Math.sin((i * 2 * Math.PI * hz) / 44_100)), 0, 44_100);
  const late = (a, b) => Math.max(...perceivedDifference(a, b).subarray(28, 40));
  assert.ok(late(sound(9000, 100), sound(9000, 0)) < 0.45);
  assert.ok(late(sound(9000, 900), sound(9000, 0)) > 0.45);
  assert.ok(late(sound(9000, 300), sound(9000, 0)) > 0.45);
});

test("jumps while the envelope is down are not heard", () => {
  // Each period of 14 calls has 12 calls of an arpeggio; then the envelope is cut, and the pitch of the last call differs.
  const trace = (silent) => {
    const writes = [[24, 15, 0], [5, 0, 0]];
    for (let k = 0; k < 400; k += 1) {
      const at = 0.002 + k / 200, step = k % 14, freq = step > 12 ? silent : step % 2 ? 1113 : 1873;
      writes.push([0, freq & 255, at], [1, freq >> 8, at + 0.00002]);
      if (step === 0) writes.push([6, 0xf0, at + 0.00004], [4, 0x21, at + 0.00006]);
      if (step === 11) writes.push([6, 0, at + 0.00004], [4, 0x20, at + 0.00006]);
    }
    return { records: Float64Array.from(writes.flatMap(([reg, x, at]) => [0, reg, x, at * 985_248])), count: writes.length, clock: "PAL", originCycle: 0 };
  };
  const [x, y] = [trace(1113), trace(3000)];
  assert.deepEqual(compareFlutter(x, y, buildTimeline(x, 2), buildTimeline(y, 2)), []);
});

test("two oscillators below the lowest pitch count as the same pitch", () => {
  const trace = (slow) => {
    const writes = [[24, 15, 0], [5, 0, 0], [6, 0xf0, 0], [4, 0x81, 0.001]];
    for (let k = 0; k < 400; k += 1) {
      const freq = k % 2 ? slow : 8000, at = 0.002 + k / 200;
      writes.push([0, freq & 255, at], [1, freq >> 8, at + 0.00002]);
    }
    return { records: Float64Array.from(writes.flatMap(([reg, x, at]) => [0, reg, x, at * 985_248])), count: writes.length, clock: "PAL", originCycle: 0 };
  };
  const found = (a, b) => { const [x, y] = [trace(a), trace(b)]; return compareFlutter(x, y, buildTimeline(x, 2), buildTimeline(y, 2)).length; };
  assert.equal(found(4, 300), 0);
  assert.ok(found(4, 1200) > 0, "a pitch that can be heard still counts");
});

test("a short time without a pitch does not move the mean pitch, a longer one counts", () => {
  // Ten times per second the oscillator nearly stops between two notes, for `still` milliseconds.
  const trace = (still) => {
    const writes = [[24, 15, 0], [5, 0, 0], [6, 0xf0, 0], [4, 0x41, 0.001]];
    for (let k = 0; k < 40; k += 1) for (const [freq, at] of [[3, 0], [16821, still / 1000], [2103, 0.025], [16821, 0.05], [2103, 0.075]]) writes.push([0, freq & 255, 0.002 + k / 10 + at], [1, freq >> 8, 0.00202 + k / 10 + at]);
    return { records: Float64Array.from(writes.flatMap(([reg, x, at]) => [0, reg, x, at * 985_248])), count: writes.length, clock: "PAL", originCycle: 0 };
  };
  const found = (a, b) => { const [x, y] = [trace(a), trace(b)]; return compareFlutter(x, y, buildTimeline(x, 4), buildTimeline(y, 4)).map(({ original }) => original.split(" jumps")[0]); };
  assert.deepEqual(found(4.2, 6.5), []);
  assert.ok(found(4.2, 20).includes("share without a pitch"));
});

test("an attack that begins late because of the order of the writes is named with its voice", { timeout: 120_000 }, async () => {
  // The registers after each call are the same in both tunes. Only one of them writes the slow release before the gate goes on.
  const program = (late) => {
    const code = [0xa9, 0x0f, 0x8d, 0x18, 0xd4, 0xa9, 0x20, 0x8d, 0x01, 0xd4, 0x60];
    const put = (register, value) => [0xa9, value, 0x8d, register, 0xd4];
    const wait = [0xa2, 0x40, 0xca, 0xd0, 0xfd];
    const attack = late ? [...put(6, 0xac), ...wait, ...put(4, 0x21)] : [...put(4, 0x21), ...wait, ...put(6, 0xac)];
    const release = [...put(4, 0x20), ...put(6, 0xa0)];
    // Every 32 calls a note of 24 calls.
    const play = [0xee, 0x00, 0x20, 0xad, 0x00, 0x20, 0x29, 0x1f, 0xc9, 0x01, 0xd0, attack.length + 1, ...attack, 0x60, 0xc9, 0x18, 0xd0, release.length, ...release, 0x60];
    const header = new Uint8Array(0x7e), view = new DataView(header.buffer);
    header.set([0x50, 0x53, 0x49, 0x44]);
    [[4, 2], [6, 0x7c], [10, 0x1000], [12, 0x1000 + code.length], [14, 1], [16, 1], [0x76, 0x24]].forEach(([at, value]) => view.setUint16(at, value));
    header.set([0x00, 0x10], 0x7c);
    return { bytes: Uint8Array.from([...header, ...code, ...play]) };
  };
  const engine = sharedEngine();
  const { report } = await judgeReplica(program(false), program(true), { seconds: 4, engine, audioEngine: engine });
  const [group] = report.groups;
  assert.equal(group?.class, "sound", JSON.stringify(report.groups));
  assert.equal(group.voice, 1);
  assert.match(group.examples[0].original, /^attack begins 0\.\d+ ms after the gate$/);
  assert.match(group.examples[0].replica, /^attack begins 3[0-3](\.\d+)? ms after the gate$/);
  assert.equal((await judgeReplica(program(true), program(true), { seconds: 4, engine, audioEngine: engine })).report.score, 100);
});

test("two slow attacks that pass the silent levels a moment apart sound the same", () => {
  // The envelope of the second tune is one level higher from the start on, as after a short attack before.
  const trace = (early) => {
    const writes = [[0, 24, 15, 0], [0, 1, 0x20, 0], [0, 6, 0xf0, 0], [0, 5, 0x00, 100], ...(early ? [[0, 4, 0x21, 40_000], [0, 5, 0xf0, 40_010]] : [[0, 5, 0xf0, 40_000], [0, 4, 0x21, 40_010]])];
    return { records: Float64Array.from(writes.flat()), count: writes.length, clock: "PAL", originCycle: 0 };
  };
  const levels = (differences) => differences.filter((d) => d.class === "level");
  const [a, b] = [buildTimeline(trace(false), 1), buildTimeline(trace(true), 1)];
  const at = a.chips[0].voices[0].env.findIndex((level, i) => level <= 5 && b.chips[0].voices[0].env[i] > 5);
  assert.ok(at > 0, "one envelope is silent while the other is not");
  assert.deepEqual(levels(compareTimelines(a, b, ["8580"])), []);
  // A note that is missing is still a difference of the level or a missing note.
  const none = trace(false);
  none.count -= 1;
  assert.ok(compareTimelines(a, buildTimeline(none, 1), ["8580"]).length > 0);
});

test("the same high note on two chips is not a difference when only the time between the chips differs", { timeout: 120_000 }, async () => {
  // Every 32 calls both chips play a triangle of 2.6 kHz, whose period is 374 cycles. The second attack comes 346 cycles and
  // `turns` of five cycles after the first: two periods with 80 turns, so that the chips add up in one channel, and one and a
  // half with 43, so that they cancel. With `late` the envelope of the second chip rises 33 ms late.
  const program = (turns, high = 0xaf, late = false) => {
    const code = [0xa9, 0x0f, 0x8d, 0x18, 0xd4, 0x8d, 0x18, 0xd5, 0x60];
    const put = (register, value, page) => [0xa9, value, 0x8d, register, page];
    const wait = (n) => [0xa2, n, 0xca, 0xd0, 0xfd];
    const attack = (page, pitch, slow) => [...put(0, 0x74, page), ...put(1, pitch, page), ...(slow ? [...put(6, 0xac, page), ...wait(0x40), ...put(4, 0x11, page)] : [...put(4, 0x11, page), ...wait(0x40), ...put(6, 0xac, page)])];
    const release = [0xd4, 0xd5].flatMap((page) => [...put(4, 0x10, page), ...put(6, 0xa0, page)]);
    const start = [...attack(0xd4, 0xaf, false), ...wait(turns), ...attack(0xd5, high, late), 0x60];
    const play = [0xee, 0x00, 0x20, 0xad, 0x00, 0x20, 0x29, 0x1f, 0xc9, 0x01, 0xd0, start.length, ...start, 0xc9, 0x18, 0xd0, release.length, ...release, 0x60];
    const header = new Uint8Array(0x7e), view = new DataView(header.buffer);
    header.set([0x50, 0x53, 0x49, 0x44]);
    [[4, 3], [6, 0x7c], [10, 0x1000], [12, 0x1000 + code.length], [14, 1], [16, 1], [0x76, 0xa4]].forEach(([at, value]) => view.setUint16(at, value));
    header[0x7a] = 0x50;
    header.set([0x00, 0x10], 0x7c);
    return { bytes: Uint8Array.from([...header, ...code, ...play]) };
  };
  const engine = sharedEngine(), run = async (original, replica) => (await judgeReplica(original, replica, { seconds: 4, engine, audioEngine: engine })).report;
  const shifted = await run(program(80), program(43));
  assert.equal(shifted.score, 100, JSON.stringify(shifted.groups));
  const late = await run(program(80, 0x20), program(80, 0x20, true));
  assert.ok(late.score < 100);
  assert.equal(late.groups[0].voice, 4);
});

test("a voice that one tune changes more often is found with its number of steps", () => {
  // Voice 2 of the second SID: 20 steps in the original and 10 in the replica. Voice 1 is the same in both.
  const trace = (every) => {
    const writes = [];
    for (let call = 0; call < 20; call += 1) {
      const at = 1000 + call * 2800;
      writes.push(4, 1, 10 + call, at, 4, 0, 7 * call, at + 8);
      if (call % every === 0) writes.push(5, 8, 20 + call, at + 100, 5, 7, call, at + 108, 5, 11, call % 4 ? 0x41 : 0x81, at + 116);
      // A write of the same value and one of the pulse width are no step.
      writes.push(5, 11, 0x41, at + 1200, 5, 9, call, at + 1300);
    }
    return stepsOf({ records: Float64Array.from(writes), count: writes.length / 4, originCycle: 0 });
  };
  const [full, half] = [trace(1), trace(2)];
  assert.equal(full.get(0).length, 20);
  const found = fasterVoice(full, half, 0, 60_000);
  assert.equal(found.voice, 4);
  assert.ok(found.original > 1.5 * found.replica, JSON.stringify(found));
  assert.equal(fasterVoice(full, full, 0, 60_000), undefined);
  // Too few steps to say anything.
  assert.equal(fasterVoice(full, half, 0, 9000), undefined);
});

test("a drum that is played at half the call rate names the voice and both rates", { timeout: 120_000 }, async () => {
  const tune = (rate) => {
    // Hits of 40 ms, too short for a rate of the pitch over half a second.
    const steps = Array.from({ length: 14 }, (_, i) => ({ wave: ["noise", "saw", "pulse", "noise"][i % 4], reg: [30_000, 1800, 11_000, 5000][i % 4], calls: 1 })).filter((_, i) => rate === 352 || i % 2 === 0);
    steps.push({ wave: "saw", reg: 1800, calls: 200 });
    const text = YAML.stringify({ sidwave: "1.8", tempo: 120, call_rate: rate, cpu: "turbo", player: { soft_start: false },
      instruments: { drum: { waveform: "pulse", adsr: [0, 2, 0, 0], hard_restart: { frames: 0 }, wavetable: steps } },
      voices: [{ id: 2, instrument: "drum", patterns: { a: { length: 1, groove: "C4 C4 C4 C4" } } }], timeline: [{ bars: 2, layers: { v2: "a" } }] });
    return { bytes: new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes) };
  };
  const engine = sharedEngine(), { report } = await judgeReplica(tune(352), tune(176), { seconds: 3, engine, audioEngine: engine });
  const named = report.groups.filter((group) => group.class === "sound" && group.voice === 2).flatMap((group) => group.examples);
  assert.ok(named.some(({ original, replica }) => /^pitch or waveform changes \d+ times per second$/.test(original) && Number(original.match(/\d+/)[0]) > 1.5 * Number(replica.match(/\d+/)[0])), JSON.stringify(report.groups).slice(0, 900));
});

test("a note that starts right behind the last sample of its voice counts as a note", () => {
  // Samples of one voice at 0 to 0.2 s, then the gate goes off and on. `pause` is the time to the gate that starts the note.
  const timeline = (pause) => {
    const writes = [];
    let at = 1000;
    for (let i = 0; i < 1400; i += 1, at += 141) writes.push([4, 0x11, at], [4, 0x09, at + 8], [1, 60 + i * 37 % 120, at + 16], [4, 0x01, at + 24]);
    writes.push([4, 0, at], [5, 0, at + 10], [6, 0xf0, at + 20], [4, 0x09, at + pause], [4, 0x41, at + 19_000], [4, 0x40, at + 80_000]);
    return buildTimeline({ records: Float64Array.from(writes.flatMap(([reg, value, cycle]) => [0, reg, value, cycle])), count: writes.length, clock: "PAL", originCycle: 0, horizonCycles: 400_000 }, 0.35);
  };
  // Behind the samples a pause of 560 cycles still looks like the distance of two samples; one of 1400 cycles does not.
  const [near, far] = [560, 1400].map((pause) => timeline(pause).onsets[0]);
  assert.deepEqual([near.length, far.length], [1, 1]);
  assert.ok(Math.abs(far[0].time - near[0].time - 840 / 985_248) < 1e-6);
  assert.deepEqual(compareTimelines(timeline(560), timeline(1400), ["8580"]).filter(({ class: kind }) => kind === "missing_note" || kind === "extra_note"), []);
});
