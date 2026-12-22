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
