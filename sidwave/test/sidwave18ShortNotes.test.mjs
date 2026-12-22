// SPDX-License-Identifier: GPL-2.0-or-later
// Notes of 1.8 that are shorter than their own hard restart: the restart takes place at the end of the note before.
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { buildIr } from "../src/reconstruct/ir.js";
import { recoverScore } from "../src/reconstruct/recover.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const FRAME = 19656;

/** Registers 0 to 6 of voice 1 after each player call. */
async function callsOf(bytes, calls) {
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
  return rows;
}

/** 24 rows of one frame each; the restart lasts four frames unless `restart` says otherwise. */
const score = (sidwave, groove, restart = { hard_restart: { frames: 4, adsr: [0, 0, 0, 0] } }) => parseSidwave({
  sidwave, title: "Short", mode: "PAL", tempo: { frames: [1], row: 1 / 6 }, player: { soft_start: false },
  instruments: { a: { waveform: "saw", adsr: [0, 0, 15, 5], ...restart } },
  voices: [{ id: 1, instrument: "a", patterns: { p: { length: 1 / 6, groove } } }],
  timeline: [{ bars: 1, layers: { v1: "p" } }],
});
const compile = (doc) => compileSidwaveBytes(doc, { format: "sid", loop: false }).bytes;
const LONG_SHORT = ["C3", ...Array(9).fill("~"), "E3", "~", ...Array(12).fill("-")];

test("a note may be shorter than its hard restart when the note before leaves room", async () => {
  const rows = await callsOf(compile(score("1.8", LONG_SHORT)), 24);
  const starts = rows.flatMap((row, k) => (row[4] & 1 && !(rows[k - 1]?.[4] & 1) ? [k] : []));
  assert.equal(starts.length, 2);
  assert.equal(starts[1] - starts[0], 10);
  // The four calls before the second note have the envelope of the restart, and no call before them.
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => rows[starts[1] - n][6]), [0, 0, 0, 0, 0xf5]);
});

test("1.7 still refuses such a note", () => {
  assert.throws(() => compile(score("1.7", LONG_SHORT)), /needs at least 5 frames including its hard restart/);
});

test("a note before that leaves no room for the hard restart is refused", () => {
  const early = ["C3", "~", "~", "E3", ...Array(8).fill("~"), ...Array(12).fill("-")];
  assert.throws(() => compile(score("1.8", early)), /needs 4 hard restart calls after the preceding note/);
  // The default hard restart lasts two frames and needs room as well.
  const tight = ["C3", "~", "E3", ...Array(9).fill("~"), ...Array(12).fill("-")];
  assert.throws(() => compile(score("1.8", tight, {})), /needs 2 hard restart calls after the preceding note/);
});

test("an audible recovery keeps the length of a hard restart in front of a short note", async () => {
  const LENGTH = 16, RESTART = 6, calls = LENGTH * 8;
  const writes = [];
  for (let k = 0; k < calls; k++) {
    // Long notes of 13 calls and short ones of 3 calls take turns; six calls before each long note end with ADSR 0000.
    const step = k % LENGTH, short = step >= 13;
    const row = [0, short ? 0x20 : 0x10, 0, 8, short || step >= 13 - RESTART ? (short && step === 13 ? 0x21 : 0x20) : 0x21, 0, !short && step >= 13 - RESTART ? 0 : 0xf5];
    row.forEach((value, reg) => writes.push(0, reg, value, k * FRAME + 10 * reg));
    writes.push(0, 24, 15, k * FRAME + 80);
  }
  const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: calls * FRAME });
  const { document, report } = recoverScore(ir, { audible: true, playPeriodCycles: FRAME });
  assert.ok(!JSON.stringify(report ?? {}).includes("the restart was shortened"));
  const rows = await callsOf(compile(parseSidwave(YAML.stringify(document))), calls);
  // Every short note after the first is preceded by all six calls of the restart.
  const starts = rows.flatMap((row, k) => (row[1] === 0x20 && row[4] & 1 && !(rows[k - 1]?.[4] & 1) ? [k] : []));
  assert.ok(starts.length >= 7);
  for (const start of starts.slice(1)) {
    assert.deepEqual(Array.from({ length: RESTART }, (_, n) => rows[start - 1 - n][6]), Array(RESTART).fill(0));
    assert.equal(rows[start - 1 - RESTART][6], 0xf5);
  }
});

test("an audible recovery of nine calls per frame can write a rest of one call", () => {
  const PER_FRAME = 9, period = Math.round(FRAME / PER_FRAME), calls = 40 * PER_FRAME, writes = [];
  for (let k = 0; k < calls; k++) {
    // Notes of 21 calls with one call of silence between them.
    const step = k % 21, row = [k & 255, 0x10 + (Math.floor(k / 21) % 3), 0, 8, step === 20 ? 0x20 : 0x21, 0, 0xf5];
    row.forEach((value, reg) => writes.push(0, reg, value, k * period + 10 * reg));
  }
  const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: calls * period, burstGapCycles: 700 });
  const { document } = recoverScore(ir, { audible: true, playPeriodCycles: period });
  // 9 calls per frame are 144 calls per beat of 16 frames, and no row may be shorter than 1/128 beat.
  assert.doesNotThrow(() => parseSidwave(YAML.stringify(document)));
  assert.ok((60 * document.call_rate) / document.tempo <= 128);
});
