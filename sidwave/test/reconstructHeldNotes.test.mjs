// SPDX-License-Identifier: GPL-2.0-or-later
// Audible recoveries of tunes whose pulse width runs on across notes, and of notes that change while they are held.
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { buildIr } from "../src/reconstruct/ir.js";
import { recoverScore } from "../src/reconstruct/recover.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const FRAME = 19656;

/** Recovers a tune that writes `regs(call)` (registers 0 to 6 of voice 1) in every frame, and returns what the score writes per call. */
async function played(calls, regs) {
  const writes = [];
  for (let k = 0; k < calls; k++) {
    regs(k).forEach((value, reg) => writes.push(0, reg, value, k * FRAME + 10 * reg));
    writes.push(0, 24, 15, k * FRAME + 80);
  }
  const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: calls * FRAME });
  const { document } = recoverScore(ir, { audible: true, playPeriodCycles: FRAME });
  const { bytes } = compileSidwaveBytes(parseSidwave(YAML.stringify(document)), { format: "sid", loop: false });
  const trace = await sharedEngine().trace({ sid: new Uint8Array(bytes), seconds: (calls * FRAME) / 985_248, sampleRate: 8000, maxRecords: 2_000_000 });
  const state = new Uint8Array(32), rows = [];
  let last = -Infinity;
  for (let i = 0; i < trace.count; i++) {
    const cycle = trace.records[4 * i + 3];
    if (cycle - last > FRAME / 2) rows.push(undefined);
    last = cycle;
    state[trace.records[4 * i + 1]] = trace.records[4 * i + 2];
    rows[rows.length - 1] = state.slice(0, 7);
  }
  return { rows, document };
}

test("a pulse width that also moves in the last call of each note does not drift apart over many notes", async () => {
  const NOTE = 7, NOTES = 260;
  const width = (k) => 300 + 4 * k;
  // Every note has another pitch movement and width, so that there are more programs than instruments with fixed widths.
  const { rows, document } = await played(NOTE * NOTES, (k) => {
    const n = Math.floor(k / NOTE), step = k % NOTE, high = 8 + (n % 5) * 3;
    return [0, step ? high : high + 4, width(k) & 255, (width(k) >> 8) & 15, step < NOTE - 2 ? 0x41 : 0x40, 0x00, 0x8a];
  });
  assert.ok(Object.values(document.instruments).some((instrument) => instrument.pulsetable?.continue), "the widths are relative");
  const at = (k) => rows[k][2] | (rows[k][3] & 15) << 8;
  const start = rows.findIndex((row) => row[4] & 1);
  // The score can start one call early or late; four units per call are allowed for that, and for the call without a step.
  for (const k of [NOTE * 20, NOTE * 120, NOTE * 250]) {
    const off = (at(start + k) - width(k) + 2048 + 8192) % 4096 - 2048;
    assert.ok(Math.abs(off) <= 16, `${off} units off after ${k / NOTE} notes`);
  }
});

test("a held note that changes its envelope does not take the oscillator sync of its attack", async () => {
  const LENGTH = 40;
  const { rows, document } = await played(LENGTH * 6, (k) => {
    const step = k % LENGTH;
    // The first call has oscillator sync. After ten calls the release changes and the pitch starts to move.
    return [0, step < 10 ? 16 : 16 + step % 4, 0, 8, step < 34 ? (step ? 0x41 : 0x43) : 0x40, 0x09, step < 10 ? 0x95 : 0x9c];
  });
  assert.match(JSON.stringify(document), /"note":"~","set":\{"adsr"/);
  assert.ok(Object.values(document.instruments).some((instrument) => instrument.sync), "an instrument with sync");
  const start = rows.findIndex((row) => row[4] & 1);
  const synced = rows.slice(start, start + LENGTH).filter((row) => row[4] & 2).length;
  assert.equal(synced, 1);
});
