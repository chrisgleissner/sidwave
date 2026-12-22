// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: `hard_restart.wave` with a waveform, in the player and in scores that are recovered from a tune.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { reconstructSid } from "../src/reconstruct/reconstruct.js";
import { programFromScore } from "../src/interchange/program/fromScore.js";
import { programToScore } from "../src/interchange/program/toScore.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const score = ({ sidwave = "1.8", wave = "noise+saw", wavetable = true, next = "b" } = {}) => YAML.stringify({
  sidwave, tempo: 150, player: { soft_start: false },
  instruments: {
    a: { waveform: "pulse", adsr: [0, 9, 8, 6], ...(wavetable ? { wavetable: [{ wave: "pulse", frames: 1 }, { wave: "tri", frames: 2 }] } : {}) },
    b: { waveform: "saw", adsr: [0, 9, 8, 6], hard_restart: { frames: 2, adsr: [15, 15, 0, 0], test: true, ...(wave ? { wave } : {}) } },
  },
  voices: [{ id: 1, instrument: "a", patterns: { a: { length: 0.5, groove: `C4 C4@${next} C4 C4@${next}` } } }],
  timeline: [{ bars: 2, layers: { v1: "a" } }],
});
const bytesOf = (text) => new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);

/** The control register of voice 1 after each call, equal neighbours joined. */
async function controls(text, seconds = 3) {
  const { records, count } = await sharedEngine().trace({ sid: bytesOf(text), seconds, clock: "PAL" });
  const list = [];
  let last = -1e9;
  for (let i = 0; i < count; i += 1) {
    const [chip, register, value, cycle] = records.subarray(4 * i, 4 * i + 4);
    if (chip !== 0 || register !== 4) continue;
    if (cycle - last < 5000) list.pop();
    last = cycle;
    if (list.at(-1) !== value) list.push(value);
  }
  return list;
}
const has = (list, part) => list.some((_, i) => part.every((value, k) => list[i + k] === value));

for (const wavetable of [true, false]) {
  test(`the restart holds the given waveform and the TEST bit ${wavetable ? "with" : "without"} a wavetable`, async () => {
    const before = wavetable ? 0x11 : 0x41;
    const list = await controls(score({ wavetable }));
    assert.ok(has(list, [before, 0xa8, 0x21]), list.map((x) => x.toString(16)).join(" "));
    assert.ok(has(await controls(score({ wavetable, wave: null })), [before, (before & 0xf0) | 8, 0x21]));
    assert.ok(has(await controls(score({ wavetable, wave: "none" })), [before, 8, 0x21]));
  });
}

test("a default restart after a restart with a waveform keeps the waveform of its own note", async () => {
  // Both notes have wavetables here, so the control register is composed from the row that is due.
  for (const wave of ["none", "noise+saw"]) {
    const doc = YAML.parse(score({ wave }));
    doc.instruments.b.wavetable = [{ wave: "saw", frames: 1 }, { wave: "tri", frames: 2 }];
    const list = await controls(YAML.stringify(doc));
    // Note b ends in the triangle, whose waveform stays when the restart of note a closes the gate.
    assert.ok(has(list, [0x21, 0x11, 0x10, 0x41]), `${wave}: ${list.map((x) => x.toString(16)).join(" ")}`);
  }
});

test("a restart accepts the waveforms of a wavetable step in 1.8 only", () => {
  assert.throws(() => parseSidwave(score({ wave: "organ" })), /hard_restart\.wave: expected none or a waveform of a wavetable step/);
  assert.throws(() => parseSidwave(score({ sidwave: "1.7" })), /hard_restart\.wave: expected none$/);
  assert.equal(parseSidwave(score()).instruments.b.hard_restart.wave, "noise+saw");
});

test("a restart with a waveform of its own is recovered", async () => {
  const { score: recovered } = await reconstructSid(bytesOf(score()), { seconds: 6, engine: sharedEngine(), audible: true });
  const document = YAML.parse(recovered);
  const restarts = Object.values(document.instruments).map((instrument) => instrument.hard_restart).filter((restart) => restart?.wave);
  assert.ok(restarts.length > 0 && restarts.every((restart) => restart.wave === "noise+saw" && restart.test), JSON.stringify(document.instruments));
  assert.ok(has(await controls(recovered), [0x11, 0xa8, 0x21]));
});

test("the instrument program for other formats names the waveform of the restart", () => {
  const program = programFromScore(parseSidwave(score()), "b");
  assert.equal(program.hardRestart.wave, "noise+saw");
  assert.equal(programToScore(program).def.hard_restart.wave, "noise+saw");
  for (const wave of ["tri+saw", "saw+pulse", "noise+tri+saw+pulse"]) assert.equal(programFromScore(parseSidwave(score({ wave })), "b").hardRestart.wave, wave);
});
