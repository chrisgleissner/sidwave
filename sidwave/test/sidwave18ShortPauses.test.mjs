// SPDX-License-Identifier: GPL-2.0-or-later
// Recovery of tunes that are called so often that the pause between two player calls is shorter than usual.
import test from "#test/runner";
import assert from "#test/assert";
import { playerCalls } from "../src/reconstruct/reconstruct.js";

test("800 calls per second are told apart when a few of them end shortly before the next one", () => {
  const PERIOD = 1229, CALLS = 2000, records = [];
  for (let k = 0; k < CALLS; k += 1) {
    // Two in 40 calls work for 480 cycles between their writes, so only about 420 are left before the next call, and 900 after the others.
    const work = k % 40 > 37 ? 480 : 0;
    [0, 1, 4, 7, 8, 11, 14, 15, 18, 22, 23, 24].forEach((register, i) => records.push(0, register, register === 0 ? k & 255 : 16 + register, k * PERIOD + i * 30 + (i > 2 ? work : 0)));
  }
  const { calls } = playerCalls({ records: Float64Array.from(records), count: records.length / 4, clock: "PAL", originCycle: 0, horizonCycles: CALLS * PERIOD });
  assert.ok(calls.length > 0.94 * CALLS && calls.length <= CALLS, `${calls.length} calls`);
});
