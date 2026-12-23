// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// SIDWave 1.8, `player.steady_writes`: the short way through the player for a voice whose tables stand still.
import test from "node:test";
import assert from "node:assert/strict";
import YAML from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { Cpu6502 } from "../src/sidwaveEmulator.js";
import { skipStillVoices } from "../src/sidwave18/stillVoices.js";

const score = (steady, instruments = {}) => ({
  sidwave: "1.8", title: "T", tempo: 125, player: { soft_start: false, ...(steady ? { steady_writes: true } : {}) },
  instruments: {
    lead: { waveform: "pulse", adsr: [0, 4, 12, 4], wavetable: [{ wave: "noise", note: "C6", calls: 1 }, { wave: "pulse", calls: 9 }, { wave: "pulse", add: 30, calls: 5 }, { wave: "pulse", add: 0, calls: 60 }], pulsetable: { steps: [{ set: 1500, frames: 1 }, { add: 24, frames: 6 }, { add: 0, frames: 60 }] } },
    bass: { waveform: "saw", adsr: [0, 8, 6, 3], wavetable: [{ wave: "saw", calls: 200 }] },
    drum: { waveform: "tri", adsr: [0, 5, 0, 0], wavetable: [{ wave: "noise", calls: 2 }, { wave: "tri", note: "-12", calls: 3 }, { wave: "tri", gate: false, note: "-24", calls: 40 }] },
    ...instruments,
  },
  voices: [
    { id: 1, instrument: "lead", patterns: { a: { length: 1, groove: "C4 - G4 C5" } } },
    { id: 2, instrument: "bass", patterns: { a: { length: 2, groove: "C2 G2" } } },
    { id: 3, instrument: "drum", patterns: { a: { length: 1, groove: "C3 C3 - C3" } } },
  ],
  timeline: [{ section: "Main", bars: 2, layers: { v1: "a", v2: "a", v3: "a" } }],
});

/** The registers after every call and the cycles of all calls. */
const play = (document) => {
  const { bytes, summary } = compileSidwaveBytes(parseSidwave(YAML.stringify(document)), { format: "prg", loop: true });
  const memory = new Uint8Array(65536);
  memory.set(bytes.subarray(2), bytes[0] | bytes[1] << 8);
  memory[1] = 0x37;
  const cpu = new Cpu6502(memory);
  cpu.call(summary.initAddress);
  const calls = [];
  let cycles = 0;
  for (let i = 0; i < summary.totalFrames; i += 1) {
    cycles += cpu.call(summary.playAddress);
    calls.push(Buffer.from(memory.subarray(0xd400, 0xd419)).toString("hex"));
  }
  return { calls, mean: cycles / calls.length };
};

test("voices that stand still give the same registers with steady_writes and take less time", () => {
  const direct = play(score(false)), steady = play(score(true));
  // The copy is written one call later.
  assert.deepEqual(steady.calls.slice(3), direct.calls.slice(2, -1));
  // Without the short way the collected writes would cost about 200 cycles more than the direct ones.
  assert.ok(steady.mean < direct.mean + 50, `${steady.mean} and ${direct.mean} cycles`);
});

test("a vibrato keeps moving with steady_writes", () => {
  const vibrato = { bass: { waveform: "saw", adsr: [0, 8, 6, 3], vibrato: { depth: 0.3, rate: 6 } } };
  assert.deepEqual(play(score(true, vibrato)).calls.slice(3), play(score(false, vibrato)).calls.slice(2, -1));
});

test("player code that is not known stays as it is", () => {
  assert.equal(skipStillVoices("voice:\n  rts\n", [0, 7, 14]), "voice:\n  rts\n");
});

test("pulse tables of every kind give the same registers with steady_writes", () => {
  // A small generator with a fixed seed, so that a failure can be repeated.
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (let round = 0; round < 24; round += 1) {
    const wrap = round % 3 === 2, part = round % 3 === 1 ? 0.25 : 0;
    const steps = [{ set: random(4096), frames: 1 + random(4) }, ...Array.from({ length: 1 + random(5) }, () => random(4)
      ? { add: random(400) - 200 + part, frames: 1 + random(9) } : { set: random(4096), frames: 1 + random(6) })];
    const pulsetable = { steps, ...(wrap ? { wrap: true } : {}), ...(random(3) ? { loop: random(steps.length) } : {}) };
    const lead = { waveform: "pulse", adsr: [0, 4, 12, 4], pulsetable, wavetable: [{ wave: "pulse", calls: 1 + random(12) }, { wave: "pulse", ...(random(2) ? { add: 20 } : { note: "+12" }), calls: 1 + random(20) }, { wave: "pulse", calls: 60 }] };
    const [direct, steady] = [false, true].map((on) => play(score(on, { lead })));
    assert.deepEqual(steady.calls.slice(3), direct.calls.slice(2, -1), JSON.stringify(lead));
  }
});

test("a voice of which only the pulse width moves skips the calculation of its pitch", () => {
  const sweep = (steps) => ({ lead: { waveform: "pulse", adsr: [0, 4, 12, 4], wavetable: [{ wave: "pulse", calls: 200 }], pulsetable: { steps, loop: 1 } } });
  const still = play(score(true, sweep([{ set: 900, frames: 200 }, { set: 900, frames: 200 }])));
  const moving = play(score(true, sweep([{ set: 900, frames: 1 }, { add: 20, frames: 60 }, { add: -20, frames: 60 }])));
  // The sweep costs its addition and two registers, not the calculation of the whole voice (about 330 cycles).
  assert.ok(moving.mean - still.mean < 150, `${moving.mean} and ${still.mean} cycles`);
});
