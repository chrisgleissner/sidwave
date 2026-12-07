// SIDWave 1.7: the Ultimate Audio sampler. Parse and errors, sample conversion, the divider per target, register write
// order, allocation, the trace, the PSID refusal and the SID-only build, the game build, the render mixer, verify and
// rule A (a 1.7 document without the sampler compiles to the same bytes as 1.6).
import test from "#test/runner";
import assert from "#test/assert";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSidwave } from "../src/sidwave.ts";
import { compileSidwaveGameImage, compileSidwaveToPrg, sidwaveSamplerEvents } from "../src/sidwaveCompiler.ts";
import { compileSidwave as compileGame } from "../src/sidwaveGame.ts";
import { compileSidwaveBytes, confinedReadOptions } from "../src/sidwaveOps.ts";
import { traceDocument } from "../src/compose/trace.ts";
import {
  SAMPLER_ALL_STOP, buildSamplerBank, checkSamplerBank, parseSamplerNote, samplerDivider, samplerPeriod, samplerRate, samplerStartWrites,
} from "../src/sidwaveSampler.ts";
import { renderSampler } from "../src/sidwaveSamplerMix.ts";
import { compareSamplerWrites, formatTrace, samplerTraceRows } from "../src/sidwaveTools.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const DEFS = `  defs:
    kick: { kit: kick, rate: 16000 }
    tone: { synth: { osc: sine, freq: 440, ms: 100 }, rate: 16000, bits: 16, root: A4, loop: { start: 0, end: 800 } }`;

/** A sampler score; `voices` and `layers` replace the sampler voices and their layers. */
const score = ({ version = "1.7", sampler = `sampler:\n${DEFS}`, voices, layers = "u1: b", bars = 1 } = {}) => `sidwave: "${version}"
title: T
tempo: 120
${sampler}
instruments: { lead: { waveform: pulse } }
voices:
  - { id: 1, instrument: lead, patterns: { a: { groove: "C4 - E4 -" } } }
${voices ?? `  - { id: u1, sampler: 0, patterns: { b: { length: 0.5, drums: { kit: { k: "sample:kick" }, steps: "k.k." } } } }`}
timeline: [{ bars: ${bars}, layers: { v1: a, ${layers} } }]
`;

const parseError = (text) => { try { parseSidwave(text); } catch (error) { return error.message; } return "no error"; };

// ---------------------------------------------------------------------------
// Parse

test("the sampler needs sidwave 1.7, and a 1.7 document reports its version", () => {
  assert.match(parseError(score({ version: "1.6" })), /requires sidwave: 1\.7/);
  assert.equal(parseSidwave(score()).version, "1.7");
  assert.equal(parseSidwave(score()).sampler.voices.length, 1);
});

test("the parser rejects invalid sampler blocks and voices with the path", () => {
  const cases = [
    [score({ sampler: `sampler:\n  bank: { load: uci }\n${DEFS}` }), /\$\.sampler\.bank\.load: uci loading is not yet available/],
    [score({ sampler: `sampler:\n  target: c128\n${DEFS}` }), /\$\.sampler\.target/],
    [score({ sampler: `sampler:\n  bank: { base: 0xFFFF00 }\n${DEFS}` }), /past the end of a 16 MB REU/],
    [score({ voices: `  - { id: u1, sampler: [0, 1], patterns: { b: { drums: { kit: { k: "sample:kick" }, steps: "k" } } } }\n  - { id: u2, sampler: [1], patterns: { b: { drums: { kit: { k: "sample:kick" }, steps: "k" } } } }`, layers: "u1: b, u2: b" }), /\$\.voices\[2\]\.sampler: sampler voice 1 is already owned by u1/],
    [score({ voices: `  - { id: u1, sampler: 7, patterns: { b: { drums: { kit: { k: "sample:kick" }, steps: "k" } } } }` }), /\$\.voices\[1\]\.sampler/],
    [score({ voices: `  - { id: u1, sampler: 0, instrument: lead, patterns: { b: { groove: [C4] } } }` }), /expected sample:<instrument>/],
    [score({ sampler: "" }), /sampler/],
    [score({ sampler: `sampler:\n  defs:\n    t: { synth: { osc: sine, freq: 440, ms: 100 }, rate: 16000, loop: { start: 10, end: 5 } }` , voices: `  - { id: u1, sampler: 0, instrument: sample:t, patterns: { b: { groove: [C4] } } }` }), /loop/],
  ];
  for (const [text, pattern] of cases) assert.match(parseError(text), pattern, text.split("\n").slice(3, 6).join(" | "));
});

test("a note on a sample without root, and a note beyond max_cents, are errors that name the note", () => {
  const noRoot = score({ voices: `  - { id: u1, sampler: 0, instrument: sample:kick, patterns: { b: { groove: [C4] } } }` });
  assert.throws(() => compileSidwaveToPrg(parseSidwave(noRoot)), /has no root note/);
  const strict = score({ sampler: `sampler:\n  max_cents: 0.01\n${DEFS}`, voices: `  - { id: u1, sampler: 0, instrument: sample:tone, patterns: { b: { groove: [C#5] } } }` });
  assert.throws(() => compileSidwaveToPrg(parseSidwave(strict)), /note C#5 of sample tone is [\d.]+ cents off/);
});

test("parseSamplerNote reads note names with cents", () => {
  assert.equal(parseSamplerNote("A4", "$"), 69);
  assert.equal(parseSamplerNote("A4+12c", "$"), 69.12);
  assert.equal(parseSamplerNote("Bb2-30c", "$"), 46 - 0.3);
});

// ---------------------------------------------------------------------------
// Conversion and bank

test("conversion is deterministic: the bank bytes and hashes are fixed", () => {
  const a = buildSamplerBank(parseSidwave(score()).sampler);
  const b = buildSamplerBank(parseSidwave(score()).sampler);
  assert.deepEqual(a.bytes, b.bytes);
  assert.deepEqual(a.entries.map((e) => [e.name, e.offset, e.address, e.length, e.bits, e.divider, e.loop, e.sha256]), [
    ["kick", 0, 0x1000000, 2737, 8, 389, undefined, "8f200892ef7d06dc2aeaafb34121a974daf9ce7cbd6ecd1a18e219d88a98a926"],
    ["tone", 2816, 0x1000b00, 3228, 16, 389, { start: 0, end: 1598 }, "6757815f077402c28468d00cc5887314bc2a6ec70a6fb329633311d8225d8c44"],
  ]);
  // A 16-sample zero tail ends every definition, so a voice that reaches its length rests at level 0.
  assert.ok(a.bytes.subarray(2737 - 16, 2737).every((x) => x === 0));
});

test("the bank base moves every address, and checkSamplerBank requires repeat B below the length", () => {
  const based = buildSamplerBank(parseSidwave(score({ sampler: `sampler:\n  bank: { base: 0xC00000 }\n${DEFS}` })).sampler);
  assert.equal(based.entries[0].address, 0x1000000 + 0xc00000);
  const config = parseSidwave(score()).sampler;
  const tone = config.defs[1];
  assert.throws(() => checkSamplerBank({ ...config, defs: [config.defs[0], { ...tone, loop: { start: 0, end: tone.sampleCount } }] }), /repeat B|loop/);
});

// ---------------------------------------------------------------------------
// Divider per target

test("the period follows divider + 1 + f*k per target, matching the measured anchors", () => {
  // Measured: C64U 130.0000 ticks at divider 128 (16-bit), 392.5 at divider 391 (8-bit); U64 MK1 21,949 Hz at 283 (8-bit).
  assert.equal(samplerPeriod(128, 16, "c64u"), 130);
  assert.equal(samplerPeriod(391, 8, "c64u"), 392.5);
  assert.equal(Math.round(samplerRate(283, 8, "u64")), 21949);
  assert.equal(samplerPeriod(283, 8, "u2plusl"), 285);
  assert.equal(samplerPeriod(283, 16, "u2plus"), 283 + 1 + 1.6);
  assert.equal(samplerPeriod(283, 8, "u64e2"), 284.5);
  for (const target of ["c64u", "u64e2", "u64", "u2plus", "u2", "u2plusl"]) {
    for (const hz of [8000, 16000, 22050, 44100]) {
      const d = samplerDivider(hz, 8, target);
      assert.ok(Math.abs(samplerRate(d, 8, target) - hz) <= samplerRate(d, 8, target) - samplerRate(d + 1, 8, target), `${target} ${hz}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Register writes and allocation

test("a start writes control 0 first, then address, length, repeat A and B, divider and control", () => {
  const config = parseSidwave(score()).sampler;
  const bank = buildSamplerBank(config);
  const oneShot = samplerStartWrites(config, { voice: 2, def: 0, divider: 389, volume: 32, pan: 8 }, bank);
  const b = 64;
  assert.deepEqual(oneShot, [
    [b + 0x00, 0x00],
    [b + 0x04, 0x01], [b + 0x05, 0x00], [b + 0x06, 0x00], [b + 0x07, 0x00],
    [b + 0x09, 0x00], [b + 0x0a, 0x0a], [b + 0x0b, 0xb1],
    [b + 0x11, 0xff], [b + 0x12, 0xff], [b + 0x13, 0xff],
    [b + 0x15, 0xff], [b + 0x16, 0xff], [b + 0x17, 0xff],
    [b + 0x0e, 0x01], [b + 0x0f, 0x85],
    [b + 0x00, 0x01],
  ]);
  const looped = samplerStartWrites(config, { voice: 0, def: 1, divider: 389, volume: 32, pan: 8 }, bank);
  assert.deepEqual(looped.slice(8, 14).map(([, v]) => v), [0, 0, 0, 0, 0x06, 0x3e]);
  assert.deepEqual(looped.at(-1), [0x00, 0x13]);
  assert.deepEqual(SAMPLER_ALL_STOP.slice(0, 2), [[0x00, 0], [0x01, 0]]);
  assert.deepEqual(SAMPLER_ALL_STOP.at(-1), [0x1f, 0xff]);
  assert.equal(SAMPLER_ALL_STOP.length, 15);
});

test("allocation depends only on the hit: a pool alternates by sixteenth, shifted by samplerOriginBeats", () => {
  const text = score({ voices: `  - { id: u1, sampler: [3, 5], instrument: sample:tone, patterns: { b: { length: 0.25, groove: [A4, A4, A4, A4] } } }`, layers: "u1: b" });
  const voices = (options) => sidwaveSamplerEvents(parseSidwave(text), options).spans.slice(0, 4).map((s) => s.voice);
  assert.deepEqual(voices(), [3, 5, 3, 5]);
  assert.deepEqual(voices({ samplerOriginBeats: 0.25 }), [5, 3, 5, 3]);
  assert.deepEqual(voices({ samplerOriginBeats: 0.5 }), [3, 5, 3, 5]);
});

test("every start is preceded by the stop of the hit it cuts, and the song end stops every voice", () => {
  const events = sidwaveSamplerEvents(parseSidwave(score()));
  const frames = [...events.frames.keys()].sort((a, b) => a - b);
  const last = events.frames.get(frames.at(-1));
  assert.deepEqual(last.filter(([o]) => o === 0x00 || o === 0x01), [[0x00, 0], [0x01, 0]]);
  assert.ok(frames.at(-1) < events.totalFrames);
  for (const span of events.spans) assert.ok(span.end > span.start, JSON.stringify(span));
});

test("a choke group stops the other score voice of the group", () => {
  const text = score({
    sampler: `sampler:\n${DEFS}\n  instruments:\n    a: { sample: tone, choke: g }\n    b: { sample: kick, choke: g, cut_ms: 20 }`,
    voices: `  - { id: u1, sampler: 0, patterns: { b: { length: 2, drums: { kit: { k: "sample:a" }, steps: "k." } } } }\n  - { id: u2, sampler: 1, patterns: { b: { length: 1, drums: { kit: { k: "sample:b" }, steps: ".k.." } } } }`,
    layers: "u1: b, u2: b",
  });
  const events = sidwaveSamplerEvents(parseSidwave(text));
  const first = events.spans.find((s) => s.voice === 0);
  const second = events.spans.find((s) => s.voice === 1);
  // The looped tone would sound until its note ends at beat 2; the choke stops it where voice 1 starts at beat 1.
  assert.equal(first.end, second.start, "voice 0 stops where voice 1 starts");});

// ---------------------------------------------------------------------------
// PRG, trace, PSID, game

test("the trace records the PRG's sampler writes, which equal the host-side writes in every call", () => {
  const doc = parseSidwave(readFileSync(join(ROOT, "examples/sampler/bells_and_drums.yaml"), "utf8"));
  const trace = traceDocument(doc);
  const host = sidwaveSamplerEvents(doc);
  let compared = 0;
  for (let call = 0; call < trace.callCount; call++) {
    const got = [];
    for (let j = trace.samplerStarts[call]; j < trace.samplerStarts[call + 1]; j++) got.push([trace.samplerWrites[j] >> 8, trace.samplerWrites[j] & 0xff]);
    assert.deepEqual(got, host.frames.get(call) ?? [], `call ${call}`);
    compared += got.length;
  }
  assert.ok(compared > 200, `${compared} writes`);
  assert.equal(trace.samplerSpans.length, host.spans.length);
  const absent = traceDocument(doc, { sampler: "absent" });
  assert.equal(absent.samplerWrites.length, 0);
  assert.deepEqual(absent.writes, trace.writes, "the SID writes do not depend on the sampler");
});

test("init writes the all-stop list when the sampler is present, and nothing when it is absent", () => {
  const doc = parseSidwave(score());
  // The player walks the voices from 6 down to 0; the order of the stops does not matter, the IRQ clear comes last.
  const encoded = SAMPLER_ALL_STOP.map(([o, v]) => (o << 8) | v);
  const init = [...traceDocument(doc, { calls: 1 }).samplerInitWrites];
  assert.deepEqual([...init].sort((a, b) => a - b), [...encoded].sort((a, b) => a - b));
  assert.equal(init.at(-1), 0x1fff);
  assert.deepEqual([...traceDocument(doc, { calls: 1, sampler: "absent" }).samplerInitWrites], []);
});

test("a PSID of a sampler score is refused; sampler off builds the SID-only program", () => {
  const doc = parseSidwave(score());
  assert.throws(() => compileSidwaveBytes(doc, { format: "sid" }), /the Ultimate Audio sampler needs PRG or game output/);
  const sid = compileSidwaveBytes(doc, { format: "sid", sampler: "off" });
  assert.equal(String.fromCharCode(...sid.bytes.subarray(0, 4)), "PSID");
  assert.equal(sid.result.sampler, undefined);
  const prg = compileSidwaveBytes(doc, { format: "prg" });
  assert.ok(prg.summary.sampler && prg.summary.sampler.bankBytes > 0);
  assert.ok(prg.bytes.length > sid.result.prg.length + prg.summary.sampler.embeddedBytes - 1);
});

test("a game build needs bank.load external and exports the detection routine and the bank in the contract", () => {
  const embed = parseSidwave(score());
  assert.throws(() => compileSidwaveGameImage(embed, { origin: 0x1000, zeroPage: 0xf0 }), /\$\.sampler\.bank\.load: a game build does not carry the sampler bank/);
  const doc = parseSidwave(score({ sampler: `sampler:\n  bank: { base: 0x10000, load: external }\n${DEFS}` }));
  const build = compileGame(doc, { target: "game", origin: 0x1000, zeroPage: 0xf0, symbols: ["acme"] });
  const ua = build.contract.sampler;
  assert.ok(ua && ua.detect > 0x1000 && ua.present > 0x1000);
  assert.equal(ua.reuBase, 0x10000);
  assert.deepEqual(ua.registers, { start: 0xdf20, end: 0xe000 });
  assert.equal(ua.bank.length, 2);
  assert.equal(build.labels.sidwave_sampler_detect, ua.detect);
  assert.match(build.symbols.acme, /sidwave_sampler_detect/);
  assert.match(build.symbols.acme, /Ultimate Audio sampler: detect \$/);
});

// ---------------------------------------------------------------------------
// Render mixer

/** The FPGA and firmware model at unit gain, at the firmware's default mixer setting (0 dB, Left 3 / Right 3). */
const UNIT = {
  defaults: { c64u: "unit" },
  calibrations: [{ id: "unit", target: "any", evidence: "model", mixer: { volume: 24, panLeft: 2, panRight: 8 }, provenance: { device: "none", firmware: "source", date: "2026-12-07", method: "model" } }],
};

const writesFor = (voice, { volume = 32, pan = 8, control = 0x01, length = 6, divider = 6249, start = 0 } = {}) => {
  const b = voice * 32;
  const u24 = (v) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  return [
    [b, 0], [b + 4, 1], [b + 5, (start >> 16) & 0xff], [b + 6, (start >> 8) & 0xff], [b + 7, start & 0xff],
    ...u24(length).map((v, i) => [b + 9 + i, v]), ...u24(0xffffff).map((v, i) => [b + 0x11 + i, v]), ...u24(0xffffff).map((v, i) => [b + 0x15 + i, v]),
    [b + 0x0e, divider >> 8], [b + 0x0f, divider & 0xff], [b, control], [b + 1, volume], [b + 2, pan],
  ];
};

test("the mixer outputs 0 for the first period, then the samples, and rests at the zero tail", () => {
  // Divider 6249 on the C64U (8-bit): 6250.5 ticks of 6.25 MHz per sample, 48.004 output samples at 48 kHz.
  const bank = Uint8Array.from([0x40, 0x40, 0x40, 0x40, 0, 0]);
  const out = renderSampler({ target: "c64u", bank, base: 0, frames: new Map([[0, writesFor(0)]]), fps: 50 }, 48000, 0.01, { calibrations: UNIT });
  // (0x4000 * 32) >> 5 = 16384; x 7 per side = 114688; top 18 of 21 bits: 14336 / 131072 = 0.109375; the firmware mixer
  // adds the L channel at 243/256 (Left 3) and the R channel at 79/256 to the left output.
  const level = 0.109375 * (243 + 79) / 256;
  assert.equal(out.left[10], 0);
  assert.ok(Math.abs(out.left[100] - level) < 1e-6 && Math.abs(out.right[100] - level) < 1e-6, String(out.left[100]));
  assert.equal(out.left[300], 0);
  assert.equal(out.saturated, 0);
});

test("the mixer pans with the FPGA factors and saturates the 21-bit sum like the FPGA", () => {
  const bank = Uint8Array.from([0x40, 0x40, 0x40, 0x40, 0, 0]);
  const left = renderSampler({ target: "c64u", bank, base: 0, frames: new Map([[0, writesFor(0, { pan: 0 })]]), fps: 50 }, 48000, 0.01, { panLeft: 0, panRight: 10, calibrations: UNIT });
  // Pan 0: L factor 7, R factor 0; firmware pans L fully left (256) and R fully right.
  assert.ok(Math.abs(left.left[100] - 0.109375) < 1e-6 && left.right[100] === 0, `${left.left[100]} ${left.right[100]}`);
  const loud = Uint8Array.from([0x7f, 0x7f, 0x7f, 0x7f, 0, 0]);
  const frames = new Map([[0, [0, 1, 2].flatMap((v) => writesFor(v, { volume: 63 }))]]);
  assert.ok(renderSampler({ target: "c64u", bank: loud, base: 0, frames, fps: 50 }, 48000, 0.01).saturated > 0);
  const two = new Map([[0, [0, 1].flatMap((v) => writesFor(v, { volume: 63 }))]]);
  assert.equal(renderSampler({ target: "c64u", bank: loud, base: 0, frames: two, fps: 50 }, 48000, 0.01).saturated, 0);
});

test("a start that does not pass through control 0 does not restart a finished voice", () => {
  const bank = Uint8Array.from([0x40, 0x40, 0, 0]);
  const restart = writesFor(0, { length: 4 }).filter(([o, v], i) => !(i === 0 && o === 0 && v === 0));
  const frames = new Map([[0, writesFor(0, { length: 4 })], [1, restart]]);
  const out = renderSampler({ target: "c64u", bank, base: 0, frames, fps: 50 }, 48000, 0.04);
  // Frame 1 starts at 20 ms (sample 960): the finished voice keeps enable = 1, so nothing plays again.
  assert.ok(out.left.subarray(960 + 100, 960 + 200).every((x) => x === 0));
  const proper = renderSampler({ target: "c64u", bank, base: 0, frames: new Map([[0, writesFor(0, { length: 4 })], [1, writesFor(0, { length: 4 })]]), fps: 50 }, 48000, 0.04);
  assert.ok(proper.left[960 + 100] > 0);
});

// ---------------------------------------------------------------------------
// Verify and trace rows

test("verify compares the sampler writes per call and names the first difference", () => {
  const a = sidwaveSamplerEvents(parseSidwave(score()));
  const b = sidwaveSamplerEvents(parseSidwave(score({ voices: `  - { id: u1, sampler: 1, patterns: { b: { length: 0.5, drums: { kit: { k: "sample:kick" }, steps: "k.k." } } } }` })));
  assert.equal(compareSamplerWrites(a, a, a.totalFrames).status, "equal");
  const diff = compareSamplerWrites(a, b, a.totalFrames);
  assert.equal(diff.status, "different");
  assert.equal(diff.firstDifference.call, 0);
  assert.equal(compareSamplerWrites(a, undefined, a.totalFrames).status, "different");
});

test("trace rows of the sampler carry sid ua and the cycle of their call", () => {
  const events = sidwaveSamplerEvents(parseSidwave(score()));
  const rows = samplerTraceRows(events, "PAL", 1000, 0.5);
  assert.ok(rows.length > 0 && rows.every((r) => r.address < 0xe0 && r.cycle >= 1000));
  const text = formatTrace(Float64Array.from([0, 4, 17, 1000, 0, 4, 16, 50000]), "csv", rows.slice(0, 2));
  assert.deepEqual(text.trim().split("\n").slice(0, 4), ["sid,address,value,cycle", `ua,${rows[0].address},${rows[0].value},1000`, `ua,${rows[1].address},${rows[1].value},1000`, "0,4,17,1000"]);
  assert.equal(formatTrace(Float64Array.from([0, 4, 17, 1000]), "csv"), "sid,address,value,cycle\n0,4,17,1000\n");
});

// ---------------------------------------------------------------------------
// Rule A for 1.7

function corpus() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.ya?ml$/.test(name)) files.push(path);
    }
  };
  for (const dir of ["data/sound/examples", "examples/game", "test/fixtures"]) walk(join(ROOT, dir));
  return files.filter((file) => {
    const text = readFileSync(file, "utf8");
    return !/^song:/m.test(text) && !/^library:/m.test(text) && /^sidwave:/m.test(text);
  });
}

const redeclare = (text, version) => text.replace(/^sidwave:.*$/m, `sidwave: "${version}"`);
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const outcome = (run) => { try { return hex(run()); } catch (error) { return `error: ${String(error.message).replace(/sidwave: "?1\.[567]"?/g, "sidwave: V").replace(/1\.6 or 1\.7|1\.6/g, "V")}`; } };

function compiled(text, file) {
  let doc;
  try { doc = parseSidwave(text, confinedReadOptions(dirname(file), [], file)); } catch (error) { return { parse: error.message.replace(/1\.[67]/g, "V") }; }
  const parts = {
    prg: outcome(() => compileSidwaveBytes(doc, { format: "prg", loop: false }).bytes),
    prgLoop: outcome(() => compileSidwaveBytes(doc, { format: "prg", loop: true }).bytes),
    game: outcome(() => compileSidwaveGameImage(doc, { origin: 0x1000, zeroPage: 0xf0 }).player),
  };
  for (let song = 0; song < (doc.songs?.length ?? 1); song++) parts[`psid${song}`] = outcome(() => compileSidwaveBytes(doc, { format: "sid", song }).bytes);
  return parts;
}

test("rule A: every committed score compiles to the same bytes declared as 1.6 and as 1.7", () => {
  const files = corpus();
  assert.ok(files.length >= 40, `corpus has ${files.length} scores`);
  let parts = 0;
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const v16 = compiled(redeclare(text, "1.6"), file);
    assert.deepEqual(compiled(redeclare(text, "1.7"), file), v16, `${relative(ROOT, file)}: 1.6 and 1.7 differ`);
    parts += Object.values(v16).filter((part) => !part.startsWith("error")).length;
  }
  assert.ok(parts >= 100, `${parts} compiled parts`);
});
