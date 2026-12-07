// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.7 sampler: the start code on an emulated 6502, high bank bases, loop points with trim, the loop of the
// sampler writes over several passes, the cycle bound and the derived version of extracted documents.

import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCli } from "../src/cli.ts";
import { buildPlayTune } from "../src/play/source.ts";
import { parseSidwave } from "../src/sidwave.ts";
import { compileSidwaveToPrg, samplerRunWrites, samplerWritesAtCall, sidwaveSamplerEvents } from "../src/sidwaveCompiler.ts";
import { traceDocument } from "../src/compose/trace.ts";
import { Cpu6502 } from "../src/sidwaveEmulator.ts";
import { SAMPLER_ALL_STOP, buildSamplerBank, samplerDeviceModel } from "../src/sidwaveSampler.ts";
import { compareSamplerWrites, encodeWav, samplerTraceRows } from "../src/sidwaveTools.ts";
import { derivedVersion } from "../src/analyze/instruments.ts";
import { calibratedSamplerMatrix, checkSamplerCalibrations, renderSampler, samplerCalibrations, selectSamplerCalibration } from "../src/sidwaveSamplerMix.ts";

const DEFS = `  defs:
    kick: { kit: kick, rate: 16000 }
    tone: { synth: { osc: sine, freq: 440, ms: 100 }, rate: 16000, bits: 16, root: A4, loop: { start: 0, end: 800 } }`;

const score = ({ bank = "", defs = DEFS, voices, bars = 2 } = {}) => `sidwave: "1.7"
title: T
tempo: 120
sampler:
${bank}${defs}
instruments: { lead: { waveform: pulse } }
voices:
  - { id: 1, instrument: lead, patterns: { a: { groove: "C4 - E4 -" } } }
${voices ?? `  - { id: u1, sampler: [0, 1], patterns: { b: { length: 0.5, drums: { kit: { k: "sample:kick" }, steps: "k.k." } } } }`}
timeline: [{ bars: ${bars}, layers: { v1: a, u1: b } }]
`;

/** Loads the PRG of `doc` into a 64 KB memory with the modelled devices and runs `ua_install`. */
function install(text, device = {}) {
  const compiled = compileSidwaveToPrg(parseSidwave(text));
  const mem = new Uint8Array(0x10000);
  mem.set(compiled.prg.subarray(2), compiled.loadAddress);
  const model = device.model ?? samplerDeviceModel(device);
  model.attach?.(mem);
  const writes = [];
  const cpu = new Cpu6502(mem, {
    read: (address) => model.read(address),
    write: (address, value) => {
      if (address >= 0xdf20 && address < 0xe000) writes.push({ offset: address - 0xdf20, value, port: mem[1] });
      model.write(address, value);
    },
  });
  cpu.call(compiled.sampler.installAddress);
  return { compiled, mem, model, writes, cpu, present: mem[compiled.sampler.flagAddress] };
}

// ---------------------------------------------------------------------------
// Detection, REU check, bank load and all-stop on the 6502

test("ua_install finds the sampler and the REU, loads the embedded bank and restores the probed REU bytes", () => {
  const text = score({ bank: "  bank: { base: 0x10000 }\n" });
  const bank = buildSamplerBank(parseSidwave(text).sampler).bytes;
  const run = install(text);
  assert.equal(run.present, 1);
  assert.deepEqual(run.model.reu.subarray(0x10000, 0x10000 + bank.length), bank);
  assert.ok(run.model.commands.includes(0x91) && run.model.commands.includes(0x90));
  assert.deepEqual(run.writes, [], "detection only reads the sampler registers");
  // With the bank loaded from outside, the probe must leave the REU as it found it: the top of the bank and its aliases.
  const external = score({ bank: "  bank: { base: 0x10000, load: external }\n" });
  const model = samplerDeviceModel();
  for (let i = 0; i < model.reu.length; i++) model.reu[i] = (i * 7 + (i >> 16)) & 0xff;
  const before = Uint8Array.from(model.reu);
  assert.equal(install(external, { model }).present, 1);
  assert.ok(model.reu.every((x, i) => x === before[i]), "the REU check restores every byte it probed");
});

test("ua_install leaves the sampler off when detection or the REU check fails", () => {
  const cases = {
    "open bus (no cartridge I/O)": { sampler: false },
    "no REU": { reuBytes: 0 },
    "an REU smaller than the bank address (the top aliases)": { reuBytes: 0x10000 },
    // $DF20 must read $00: a device that answers $10 everywhere is not the sampler.
    // The REU works, so only the register check can refuse it.
    "$DF20 reads $10": (() => {
      const base = samplerDeviceModel();
      return { model: { ...base, read: (a) => (a >= 0xdf20 && a < 0xe000 ? 0x10 : base.read(a)) } };
    })(),
    // All 256 rounds must pass, not the first ones only.
    "the signature disappears after 100 reads": (() => {
      const base = samplerDeviceModel();
      let reads = 0;
      return { model: { ...base, read: (a) => (a === 0xdf21 && ++reads > 100 ? 0xff : base.read(a)) } };
    })(),
  };
  for (const [name, device] of Object.entries(cases)) {
    const run = install(score({ bank: "  bank: { base: 0x20000 }\n" }), device);
    assert.equal(run.present, 0, name);
    if (device.sampler === false) assert.deepEqual(run.model.commands, [], "no DMA without the sampler");
  }
});

test("init stops every sampler voice after it has mapped the I/O area in, and writes nothing when the sampler is absent", () => {
  const run = install(score());
  assert.equal(run.present, 1);
  run.mem[1] = 0x34;
  run.cpu.call(run.compiled.initAddress);
  const stops = run.writes.map((w) => [w.offset, w.value]);
  assert.deepEqual([...stops].sort((a, b) => a[0] - b[0] || a[1] - b[1]), [...SAMPLER_ALL_STOP].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
  assert.ok(run.writes.every((w) => w.port === 0x36), `processor port during the stops: ${[...new Set(run.writes.map((w) => w.port))]}`);
  const absent = install(score(), { sampler: false });
  absent.cpu.call(absent.compiled.initAddress);
  assert.deepEqual(absent.writes, []);
});

test("a bank at a high REU base assembles and loads ($C00000 and $FF0000)", () => {
  for (const base of [0xc00000, 0xff0000]) {
    const text = score({ bank: `  bank: { base: 0x${base.toString(16)} }\n` });
    const run = install(text);
    assert.equal(run.present, 1, `base $${base.toString(16)}`);
    const bank = buildSamplerBank(parseSidwave(text).sampler).bytes;
    assert.deepEqual(run.model.reu.subarray(base, base + 64), bank.subarray(0, 64));
  }
});

// ---------------------------------------------------------------------------
// Loop points and trim

test("loop points count samples of the source before trim and must lie inside the trimmed part", () => {
  const defs = (loop) => `  defs:
    tone: { synth: { osc: sine, freq: 440, ms: 100 }, rate: 16000, root: A4, trim: { start_ms: 10, end_ms: 90 }, loop: ${loop} }`;
  const voices = `  - { id: u1, sampler: 0, instrument: sample:tone, patterns: { b: { groove: [A4] } } }`;
  const entry = buildSamplerBank(parseSidwave(score({ defs: defs("{ start: 400, end: 1200 }"), voices })).sampler).entries[0];
  // The trim starts at source sample 160 (10 ms at 16 kHz), so the loop starts 240 samples into the stored sample.
  assert.deepEqual(entry.loop, { start: 240, end: 1040 });
  assert.equal(entry.length >= 1280, true);
  assert.throws(() => parseSidwave(score({ defs: defs("{ start: 100, end: 1200 }"), voices })), /inside the trimmed sample \(source samples 160-1440\)/);
  assert.throws(() => parseSidwave(score({ defs: defs("{ start: 400, end: 1500 }"), voices })), /inside the trimmed sample/);
});

// ---------------------------------------------------------------------------
// Sampler writes over several passes

test("the sampler writes of a looping song repeat from the loop frame; a song that plays once ends", () => {
  const doc = parseSidwave(score());
  const writes = sidwaveSamplerEvents(doc);
  assert.equal(writes.loopFrame, 0);
  const total = writes.totalFrames;
  for (const call of [0, 12, 25]) assert.deepEqual(samplerWritesAtCall(writes, total + call), writes.frames.get(call) ?? []);
  assert.deepEqual(samplerWritesAtCall(writes, 3 * total), writes.frames.get(0));
  const run = samplerRunWrites(writes, 3 * total);
  assert.equal(run.size, 3 * writes.frames.size);
  // The trace rows of two passes are twice those of one; verify compares calls of the second pass.
  const one = samplerTraceRows(writes, "PAL", 0, total / writes.fps);
  const two = samplerTraceRows(writes, "PAL", 0, 2 * total / writes.fps);
  assert.equal(two.length, 2 * one.length);
  assert.ok(two.at(-1).cycle > one.at(-1).cycle);
  assert.equal(compareSamplerWrites(writes, writes, 2 * total).status, "equal");
  const once = sidwaveSamplerEvents(doc, { loop: false });
  assert.equal(once.loopFrame, undefined);
  assert.deepEqual(samplerWritesAtCall(once, total + 1), []);
  assert.equal(samplerRunWrites(once, 3 * total).size, once.frames.size);
});

// ---------------------------------------------------------------------------
// Cycle bound and derived version

test("the cycle estimate bounds the measured sampler cost of every call", () => {
  const doc = parseSidwave(score({ bars: 4 }));
  const compiled = compileSidwaveToPrg(doc);
  const present = traceDocument(doc, { compiled });
  const absent = traceDocument(doc, { compiled, sampler: "absent" });
  let worst = 0;
  for (let call = 0; call < present.callCount; call++) worst = Math.max(worst, present.cycles[call] - absent.cycles[call]);
  assert.ok(worst > 0 && worst <= compiled.sampler.worstCyclesPerCall, `measured ${worst}, estimate ${compiled.sampler.worstCyclesPerCall}`);
});

// ---------------------------------------------------------------------------
// Calibration of the render mixer

const pulse = (voice, { volume = 32, pan = 8, control = 0x01 } = {}) => {
  const b = voice * 32;
  const u24 = (v) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  return [
    [b, 0], [b + 4, 1], [b + 5, 0], [b + 6, 0], [b + 7, 0], ...u24(6).map((v, i) => [b + 9 + i, v]),
    ...u24(0xffffff).map((v, i) => [b + 0x11 + i, v]), ...u24(0xffffff).map((v, i) => [b + 0x15 + i, v]),
    [b + 0x0e, 6249 >> 8], [b + 0x0f, 6249 & 0xff], [b, control], [b + 1, volume], [b + 2, pan],
  ];
};
const BANK = Uint8Array.from([0x40, 0x40, 0x40, 0x40, 0, 0]);
const level = (settings, writes = pulse(0)) => {
  const out = renderSampler({ target: "c64u", bank: BANK, base: 0, frames: new Map([[0, writes]]), fps: 50 }, 48000, 0.01, settings);
  return { left: out.left[100], right: out.right[100], calibration: out.calibration };
};
const measured = (extra = {}) => ({
  id: "c64u-test", target: "c64u", evidence: "measured", mixer: { volume: 24, panLeft: 2, panRight: 8 },
  matrix: { leftToLeft: 0.5, leftToRight: 0.01, rightToLeft: 0.02, rightToRight: 0.4 },
  provenance: { device: "C64 Ultimate", firmware: "test", date: "2026-12-07", method: "test" }, ...extra,
});
const set = (...calibrations) => checkSamplerCalibrations({ defaults: { c64u: calibrations[0].id }, calibrations: [...calibrations, ...samplerCalibrations().calibrations] });

test("the shipped calibrations load, and every target has a default", () => {
  const shipped = samplerCalibrations();
  for (const target of ["c64u", "u64", "u64e2", "u2", "u2plus", "u2plusl"]) assert.ok(shipped.calibrations.some((c) => c.id === shipped.defaults[target]), target);
  const model = level({});
  assert.ok(model.calibration.id && model.calibration.provenance.date);
});

test("a measured calibration sets the level: matrix with crosstalk, gain, volume law and 16-bit correction", () => {
  // Pan 8: FPGA factors 7 (L) and 7 (R); the voice level is 0x4000 * 32 >> 5 = 16384, 14336 / 131072 per channel.
  const unit = 0.109375;
  const exact = level({ calibrations: set(measured()) });
  assert.equal(exact.calibration.id, "c64u-test");
  assert.equal(exact.calibration.exact, true);
  assert.ok(Math.abs(exact.left - unit * (0.5 + 0.02)) < 1e-6 && Math.abs(exact.right - unit * (0.01 + 0.4)) < 1e-6, `${exact.left} ${exact.right}`);
  const louder = level({ calibrations: set(measured({ gainDb: 6 })) });
  assert.ok(Math.abs(louder.left / exact.left - 10 ** (6 / 20)) < 1e-4);
  const extra = level({ calibrations: set(measured()), gainDb: -6 });
  assert.ok(Math.abs(extra.left / exact.left - 10 ** (-6 / 20)) < 1e-4);
  // Volume law: register 16 at 0.25 of register 32 instead of the model's 0.5.
  const law = set(measured({ volumeLaw: [[0, 0], [16, 0.25], [32, 1], [63, 2]] }));
  assert.ok(Math.abs(level({ calibrations: law }, pulse(0, { volume: 16 })).left / exact.left - 0.25) < 1e-3);
  // 16-bit correction applies to 16-bit voices only (control bits 5-4 = 01).
  const sixteen = set(measured({ sixteenBitDb: -6 }));
  assert.ok(Math.abs(level({ calibrations: sixteen }).left - exact.left) < 1e-9);
  const bank16 = Uint8Array.from([0, 0x40, 0, 0x40, 0, 0x40, 0, 0]);
  const at = (calibrations) => renderSampler({ target: "c64u", bank: bank16, base: 0, frames: new Map([[0, pulse(0, { control: 0x11 })]]), fps: 50 }, 48000, 0.01, { calibrations }).left[200];
  assert.ok(Math.abs(at(sixteen) / at(set(measured())) - 10 ** (-6 / 20)) < 1e-3);
});

test("another mixer setting carries the calibration with the firmware model and reports it as not exact", () => {
  const calibrations = set(measured());
  const shipped = level({ calibrations });
  const quieter = level({ calibrations, volume: 12 });
  assert.equal(quieter.calibration.exact, false);
  // Mixer volume 12 is 0x20 against 0x80 at index 24.
  assert.ok(Math.abs(quieter.left / shipped.left - 0.25) < 1e-6);
  const neutral = { ...measured({ id: "c64u-neutral", mixer: { volume: 24, panLeft: 5, panRight: 5 }, matrix: { leftToLeft: 0.3, leftToRight: 0.3, rightToLeft: 0.3, rightToRight: 0.3 } }) };
  const both = checkSamplerCalibrations({ defaults: { c64u: "c64u-test" }, calibrations: [measured(), neutral] });
  const atNeutral = level({ calibrations: both, panLeft: 5, panRight: 5 });
  assert.equal(atNeutral.calibration.id, "c64u-neutral");
  assert.equal(atNeutral.calibration.exact, true);
  assert.equal(selectSamplerCalibration(both, "c64u", { volume: 24, panLeft: 2, panRight: 8 }).calibration.id, "c64u-test");
});

test("checkSamplerCalibrations names the first problem", () => {
  const cases = [
    [{ defaults: {}, calibrations: {} }, /\$: expected/],
    [{ defaults: { c64u: "x" }, calibrations: [] }, /\$\.defaults\.c64u: no calibration x/],
    [{ defaults: {}, calibrations: [measured(), measured()] }, /duplicate id/],
    [{ defaults: {}, calibrations: [measured({ evidence: "guess" })] }, /evidence/],
    [{ defaults: {}, calibrations: [measured({ mixer: { volume: 31, panLeft: 2, panRight: 8 } })] }, /mixer\.volume/],
    [{ defaults: {}, calibrations: [measured({ matrix: { leftToLeft: -1, leftToRight: 0, rightToLeft: 0, rightToRight: 0 } })] }, /matrix\.leftToLeft/],
    [{ defaults: {}, calibrations: [measured({ volumeLaw: [[32, 1], [16, 0.5]] })] }, /volumes must increase/],
    [{ defaults: {}, calibrations: [measured({ provenance: { device: "x" } })] }, /provenance\.firmware/],
    [{ defaults: {}, calibrations: [measured({ target: "any" })] }, /a measured calibration names its target/],
  ];
  for (const [value, pattern] of cases) assert.throws(() => checkSamplerCalibrations(value), pattern);
});

// The measured C64U case end to end: a full-scale 16-bit 440 Hz sine at volume 63 and pan 8 against a one-voice
// 440 Hz triangle ($18 = 15, sustain 15). Capture rms (SID Noel docs/STATE.md, Calibration): neutral mixer sampler
// 0.4280 per channel, SID triangle 0.0817; shipped mixer sampler 0.1879 per channel, SID triangle 0.0872 / 0.0281,
// 0.0648 over both channels (the render's SID is centred, so it compares with the rms over both channels).
const CALIBRATION_SCORE = `sidwave: "1.7"
title: Calibration
tempo: 60
sampler:
  defs:
    sine: { synth: { osc: sine, freq: 440, ms: 1000 }, rate: 22050, bits: 16, root: A4, normalize: true, loop: true }
  instruments:
    s: { sample: sine, volume: 63, pan: 8 }
instruments: { tri: { waveform: triangle, adsr: [0, 0, 15, 0] } }
voices:
  - { id: 1, instrument: tri, patterns: { a: { groove: [{ note: A4, len: 4 }] } } }
  - { id: u1, sampler: 0, instrument: sample:s, patterns: { b: { groove: [{ note: A4, len: 4 }] } } }
timeline: [{ bars: 1, layers: { v1: a, u1: b } }]
`;

const wavChannels = (bytes) => {
  const channels = bytes.readUInt16LE(22);
  const data = new Int16Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.length));
  return Array.from({ length: channels }, (_, c) => Float64Array.from({ length: data.length / channels }, (_, i) => data[i * channels + c] / 32768));
};
const rms = (x, from, to) => {
  let mean = 0;
  for (let i = from; i < to; i++) mean += x[i];
  mean /= to - from;
  let sum = 0;
  for (let i = from; i < to; i++) sum += (x[i] - mean) ** 2;
  return Math.sqrt(sum / (to - from));
};

test("the render reproduces the measured C64U level of the sampler against the SID within 3 %", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-sampler-level-")));
  try {
    fs.writeFileSync(path.join(dir, "c.yaml"), CALIBRATION_SCORE);
    const render = async (args) => {
      const r = await cli(dir, ["render", "c.yaml", "-o", "-", "--seconds", "3", "--model", "8580", "--channels", "2", "--json", ...args]);
      assert.equal(r.code, 0, r.err);
      return { channels: wavChannels(r.bytes), summary: JSON.parse(r.err).result };
    };
    const sid = (await render(["--no-sampler"])).channels[0];
    // From 1 s to 2.5 s: the attack is over and the note holds.
    const from = 48000, to = 120000;
    const sidRms = rms(sid, from, to);
    assert.ok(Math.abs(sidRms / 0.0627 - 1) < 0.03, `SID triangle rms ${sidRms}, reference 0.0627`);
    for (const [name, args, sampler, reference] of [["c64u-neutral", [], 0.4280, 0.0817], ["c64u-shipped", ["--sampler-volume", "18", "--sampler-pan", "2,8"], 0.1879, 0.0648]]) {
      const { channels, summary } = await render(args);
      assert.equal(summary.sampler.calibration.id, name);
      assert.equal(summary.sampler.calibration.exact, true);
      for (const channel of channels) {
        const ua = rms(channel.map((x, i) => x - sid[i]), from, to);
        const ratio = ua / sidRms;
        assert.ok(Math.abs(ratio / (sampler / reference) - 1) < 0.03, `${name}: sampler / SID ${ratio.toFixed(3)}, measured ${(sampler / reference).toFixed(3)}`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the shipped C64U calibration is the default, and a 6581 render scales the sampler by the measured model ratio", () => {
  const shipped = samplerCalibrations();
  assert.equal(shipped.defaults.c64u, "c64u-neutral");
  const neutral = shipped.calibrations.find((c) => c.id === "c64u-neutral");
  assert.equal(neutral.evidence, "measured");
  const mixer = neutral.mixer;
  const m8580 = calibratedSamplerMatrix(neutral, mixer, 0, "8580");
  const m6581 = calibratedSamplerMatrix(neutral, mixer, 0, "6581");
  assert.equal(m8580.leftToLeft, neutral.matrix.leftToLeft);
  assert.ok(Math.abs(m6581.leftToLeft / m8580.leftToLeft - 0.752) < 1e-9);
  // The model entry equals the neutral calibration at its own setting.
  const model = shipped.calibrations.find((c) => c.id === "model");
  assert.ok(Math.abs(calibratedSamplerMatrix(model, mixer).leftToLeft / neutral.matrix.leftToLeft - 1) < 1e-3);
});

// ---------------------------------------------------------------------------
// Command line

async function cli(cwd, args) {
  const out = [], err = [], bytes = [];
  const code = await runCli(args, { cwd, out: (t) => out.push(t), err: (t) => err.push(t), outBytes: (b) => bytes.push(Buffer.from(b)) });
  return { code, out: out.join(""), err: err.join(""), bytes: Buffer.concat(bytes) };
}

test("render, trace and verify of a sampler score on the command line", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-sampler-cli-")));
  try {
    fs.writeFileSync(path.join(dir, "a.yaml"), score());
    const render = await cli(dir, ["render", "a.yaml", "-o", "a.wav", "--seconds", "0.5", "--sampler-volume", "18", "--sampler-pan", "3,7", "--sampler-gain", "-3", "--json"]);
    assert.equal(render.code, 0, render.err);
    const result = JSON.parse(render.out).result;
    assert.equal(result.channels, 2);
    assert.deepEqual([result.sampler.volume, result.sampler.panLeft, result.sampler.panRight, result.sampler.gainDb], [18, 3, 7, -3]);
    assert.equal(result.sampler.calibration.exact, false);
    const plain = await cli(dir, ["render", "a.yaml", "-o", "b.wav", "--seconds", "0.5"]);
    assert.match(plain.out, /stereo.*Ultimate Audio sampler level from calibration/);
    const mono = await cli(dir, ["render", "a.yaml", "-o", "c.wav", "--seconds", "0.5", "--no-sampler", "--channels", "1", "--json"]);
    assert.equal(JSON.parse(mono.out).result.sampler, undefined);
    assert.equal((await cli(dir, ["render", "a.yaml", "--seconds", "0.5", "--sampler-pan", "3"])).code, 2);
    assert.equal((await cli(dir, ["trace", "a.yaml", "--sampler-gain", "1"])).code, 2);
    fs.writeFileSync(path.join(dir, "one.yaml"), score({ bars: 1 }));
    const trace = await cli(dir, ["trace", "one.yaml", "-o", "-", "--seconds", "5"]);
    assert.equal(trace.code, 0, trace.err);
    // The song is one bar of 2 s: the trace of 5 s holds the sampler rows of three passes.
    const rows = trace.out.split("\n").filter((line) => line.startsWith("ua,"));
    const events = sidwaveSamplerEvents(parseSidwave(score({ bars: 1 })));
    const perPass = [...events.frames.values()].reduce((n, w) => n + w.length, 0);
    assert.equal(rows.length, samplerTraceRows(events, "PAL", 0, 5).length);
    assert.ok(rows.length > 2 * perPass, `${rows.length} rows, ${perPass} per pass`);
    const verify = await cli(dir, ["verify", "a.yaml", "a.yaml", "--seconds", "1"]);
    assert.match(verify.out, /Ultimate Audio sampler: writes equal over \d+ player calls/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Definitions from files, key zones, envelopes and the errors around them

const sineWav = (rate, seconds, silence) => {
  const n = Math.round(rate * seconds), pad = Math.round(rate * silence);
  const pcm = new Int16Array(n + 2 * pad);
  for (let i = 0; i < n; i++) pcm[pad + i] = Math.round(16000 * Math.sin(2 * Math.PI * 440 * i / rate));
  return encodeWav(pcm, rate, 1);
};

test("a WAV definition is trimmed, key zones choose the sample, and envelopes and cuts shape the volume", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-sampler-file-")));
  try {
    const wav = path.join(dir, "sine.wav");
    fs.writeFileSync(wav, sineWav(16000, 0.25, 0.05));
    const read = { readFile: (p) => fs.readFileSync(p) };
    const text = (instrument, groove = `[{ note: A4, len: 1 }, { note: C5, len: 1 }, "-", A4]`) => `sidwave: "1.7"
title: Files
tempo: 120
sampler:
  defs:
    sine: { file: ${JSON.stringify(wav)}, root: A4, trim: true }
    kick: { kit: kick, rate: 16000, root: C5 }
  instruments:
    keys: ${instrument}
instruments: { lead: { waveform: pulse } }
voices:
  - { id: 1, instrument: lead, patterns: { a: { groove: "C4 - E4 -" } } }
  - { id: u1, sampler: [0, 1], instrument: sample:keys, patterns: { b: { groove: ${groove} } } }
timeline: [{ bars: 1, layers: { v1: a, u1: b } }]
`;
    const doc = parseSidwave(text(`{ zones: [{ sample: sine, lo: C3, hi: B4 }, { sample: kick, lo: C5 }], env: { a: 20, d: 40, s: 0.5, r: 200 }, cut_ms: 10 }`), read);
    const entry = buildSamplerBank(doc.sampler).entries[0];
    // 0.25 s of tone between 0.05 s of silence at each end; trim keeps the tone (about 4,000 samples), not 5,600.
    assert.ok(entry.length < 4200 && entry.length > 3900, String(entry.length));
    const events = sidwaveSamplerEvents(doc);
    const starts = events.notes.map((n) => n.sample);
    assert.deepEqual([...new Set(starts)].sort(), ["kick", "sine"]);
    const volumes = [...events.frames.values()].flat().filter(([o]) => o % 32 === 1).map(([, v]) => v);
    assert.ok(new Set(volumes).size >= 4, `the envelope writes changing volumes: ${volumes}`);
    const errors = [
      [`{ sample: sine, zones: [{ sample: sine }] }`, /give either sample or zones/],
      [`{ zones: [{ sample: sine, lo: C5, hi: C4 }] }`, /lo is above hi/],
      [`{ zones: [{ sample: sine, lo: C3, hi: C5 }, { sample: kick, lo: C4 }] }`, /zones/],
      [`{ zones: [] }`, /zones/],
      [`{ sample: sine, release: play_out }`, /play_out needs looped samples/],
      [`{ sample: nothing }`, /is not/],
    ];
    for (const [instrument, pattern] of errors) assert.throws(() => parseSidwave(text(instrument), read), pattern, instrument);
    assert.throws(() => compileSidwaveToPrg(parseSidwave(text("{ sample: sine }", "[{ note: B7, len: 1 }]"), read)), /divider/);
    fs.writeFileSync(path.join(dir, "empty.wav"), encodeWav(new Int16Array(0), 16000, 1));
    fs.writeFileSync(path.join(dir, "bad.wav"), Buffer.from("not a wave file"));
    for (const [file, pattern] of [["empty.wav", /no audio frames/], ["bad.wav", /sampler\.defs\.sine/]]) {
      assert.throws(() => parseSidwave(text("{ sample: sine }").replace(JSON.stringify(wav), JSON.stringify(path.join(dir, file))), read), pattern);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an embedded bank too large for the PRG asks for load external; sampler off drops the sampler", () => {
  const big = score({ defs: `  defs:
    kick: { kit: kick, rate: 16000 }
    long: { synth: { osc: sine, freq: 440, ms: 1000 }, rate: 48000, bits: 16, root: A4 }` });
  assert.throws(() => compileSidwaveToPrg(parseSidwave(big)), /use bank\.load: external/);
  const off = compileSidwaveToPrg(parseSidwave(score()), { sampler: "off" });
  assert.equal(off.sampler, undefined);
  assert.equal(sidwaveSamplerEvents(parseSidwave(score()), { sampler: "off" }), undefined);
  assert.throws(() => checkSamplerCalibrations({ defaults: {}, calibrations: [measured({ sidModel: undefined, otherSidModelScale: 0.7 })] }), /needs sidModel/);
});

test("compile writes the bank files for load external, and the local play source plays the SID voices", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-sampler-bank-")));
  try {
    const text = score({ bank: "  bank: { base: 0x10000, load: external }\n" });
    fs.writeFileSync(path.join(dir, "x.yaml"), text);
    const result = await cli(dir, ["compile", "x.yaml", "-o", "x.prg"]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.err, /sampler bank: .*x\.ua\.bin \(\d+ bytes at REU offset \$10000\)/);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "x.ua.json"), "utf8"));
    assert.equal(manifest.base, 0x10000);
    assert.equal(fs.readFileSync(path.join(dir, "x.ua.bin")).length, manifest.size);
    const source = { kind: "score", format: "sidwave", doc: parseSidwave(text), notes: [] };
    const local = buildPlayTune(source, { target: "local" });
    assert.ok(local.sid && local.notes.some((n) => /does not play the Ultimate Audio sampler/.test(n)));
    assert.ok(buildPlayTune(source, { target: "vice" }).notes.some((n) => /VICE has no Ultimate Audio sampler/.test(n)));
    assert.ok(buildPlayTune(source, { target: "u64" }).notes.some((n) => /Ultimate Audio enabled/.test(n)));
    const limited = await cli(dir, ["trace", "x.yaml", "-o", "-", "--seconds", "1", "--max-records", "5"]);
    assert.notEqual(limited.code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a document extracted from a 1.7 score keeps version 1.7", () => {
  assert.equal(derivedVersion({ sidwave: "1.7" }), "1.7");
  assert.equal(derivedVersion({ sidwave: "1.6" }), "1.6");
  assert.equal(derivedVersion({ sidwave: "1.3" }), "1.4");
});
