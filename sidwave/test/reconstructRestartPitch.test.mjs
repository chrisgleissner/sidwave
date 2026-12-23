// SPDX-License-Identifier: GPL-2.0-or-later
// Recovery of a drum whose pitch goes on moving while the restart of the next note has already begun.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { reconstructSid } from "../src/reconstruct/reconstruct.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const bytesOf = (text) => new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);

/** The frequency register of voice 1 after each player call. */
async function pitches(sid) {
  const { records, count } = await sharedEngine().trace({ sid, seconds: 3, clock: "PAL" });
  const list = [], regs = [0, 0];
  for (let i = 0, last = -1e9; i < count; i += 1) {
    const [, reg, value, cycle] = records.subarray(4 * i, 4 * i + 4);
    if (cycle - last > 5000) list.push(regs[1] * 256 + regs[0]);
    last = cycle;
    if (reg < 2) regs[reg] = value;
  }
  return list;
}

test("a drum keeps its last pitch step when the restart of the next note has begun", async () => {
  // The ninth step is played in the restart call. Its pitch occurs nowhere else. Every note has nine calls: the
  // table of a longer one would show the step before its restart.
  const rate = 985_248 / 19_656, regs = [30000, 9000, 7000, 5000, 20000, 6000, 11000, 1768], late = 15880;
  const wavetable = [...regs.map((reg, i) => ({ wave: "noise", reg, calls: 1, gate: i < 6 })), { wave: "noise", reg: late, calls: 1, gate: false }];
  const sid = bytesOf(YAML.stringify({ sidwave: "1.8", tempo: rate * 60 / 36, call_rate: rate, player: { soft_start: false },
    instruments: { a: { waveform: "noise", adsr: [0, 0, 14, 7], hard_restart: { frames: 1, adsr: [15, 15, 0, 0] }, wavetable } },
    voices: [{ id: 1, instrument: "a", patterns: { a: { length: 0.25, bars: 1, groove: Array(16).fill("C4").join(" ") } } }],
    timeline: [{ bars: 8, layers: { v1: "a" } }] }));
  const played = await pitches(sid);
  assert.ok(played.filter((pitch) => pitch === late).length > 10, "the tune plays the step in the restart");
  const { score } = await reconstructSid(sid, { engine: sharedEngine(), seconds: 5, audible: true });
  const again = await pitches(bytesOf(score));
  assert.equal(again.filter((pitch) => pitch === late).length, played.filter((pitch) => pitch === late).length);
});
