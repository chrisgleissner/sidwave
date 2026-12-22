// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: samples in the volume register next to a register table that sets $D418, and their recovery from a tune.
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { reconstructSid } from "../src/reconstruct/reconstruct.js";
import { judgeReplica } from "../src/replica/replica.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const bytesOf = (score) => new Uint8Array(compileSidwaveBytes(parseSidwave(typeof score === "string" ? score : YAML.stringify(score)), { format: "sid", loop: true }).bytes);

/** The writes to $D418 of each SID as `{ sid, value, seconds }`. */
async function volumeWrites(score, seconds) {
  const { records, count, originCycle } = await sharedEngine().trace({ sid: bytesOf(score), seconds, sampleRate: 8000, maxRecords: 2_000_000 });
  const list = [];
  for (let i = 0; i < count; i++) if (records[4 * i + 1] === 24) list.push({ sid: records[4 * i], value: records[4 * i + 2], seconds: (records[4 * i + 3] - originCycle) / 985_248 });
  const first = Math.min(...list.map((write) => write.sid));
  return list.map((write) => ({ ...write, sid: write.sid - first }));
}

// 160 samples that alternate between 2 and 13, played as a loop.
const SQUARE = Buffer.from(Array.from({ length: 80 }, (_, i) => (i >> 2) % 2 ? 0xdd : 0x22)).toString("base64");
const table = { steps: [{ d418: 0x1f, calls: 30 }, { d418: 0x4f, calls: 30 }], loop: 0 };
const score = (sidwave, sids, samples = {}) => ({
  sidwave, title: "Samples", tempo: 150, player: { soft_start: false }, sids,
  instruments: { a: { waveform: "saw", adsr: [0, 9, 9, 3] } },
  voices: [{ id: 1, instrument: "a", patterns: { a: { length: 1, groove: "C3 E3 G3 C4" } } }],
  samples: { rate: 4000, defs: { tone: { b64: SQUARE, loop: true } }, triggers: [{ sample: "tone", bar: 1, beat: 1, length_beats: 7 }], ...samples },
  timeline: [{ bars: 2, layers: { v1: "a" } }],
});

test("samples in the volume register take the filter mode of a register table", async () => {
  const one = [{ id: "main", address: "$D400", model: "8580", global_table: table }];
  const writes = (await volumeWrites(score("1.8", one), 2.4)).filter(({ seconds }) => seconds > 0.2);
  assert.ok(writes.length > 8000, `${writes.length} writes: the samples play`);
  // While the samples play, only their values reach the low bits; the table's full volume would click.
  assert.deepEqual([...new Set(writes.map(({ value }) => value & 15))].sort((a, b) => a - b), [2, 13]);
  const modes = writes.map(({ value }) => value >> 4);
  assert.deepEqual([...new Set(modes)].sort(), [1, 4]);
  // The mode changes every 30 calls and at no other time.
  const changes = writes.filter((_, i) => i && modes[i] !== modes[i - 1]).map(({ seconds }) => seconds);
  assert.ok(changes.length >= 3);
  changes.slice(1).forEach((at, i) => assert.ok(Math.abs(at - changes[i] - 0.6) < 0.03, `${at - changes[i]} s between two changes`));
});

test("only the SID with the table follows it", async () => {
  const two = [{ id: "main", address: "$D400", model: "8580", global_table: table }, { id: "right", address: "$D420", model: "8580", volume: 9 }];
  const writes = (await volumeWrites(score("1.8", two, { triggers: [{ sample: "tone", sid: "right", bar: 1, beat: 1, length_beats: 7 }] }), 2.4)).filter(({ seconds }) => seconds > 0.2);
  assert.deepEqual([...new Set(writes.filter(({ sid }) => sid === 0).map(({ value }) => value))].sort((a, b) => a - b), [0x1f, 0x4f]);
  assert.deepEqual([...new Set(writes.filter(({ sid }) => sid === 1).map(({ value }) => value))].sort((a, b) => a - b), [2, 13]);
});

test("1.7 refuses a table that sets d418 next to samples", () => {
  const { sids: _, ...rest } = score("1.7", []);
  assert.throws(() => bytesOf({ ...rest, global_table: table }), /a table that sets d418 cannot be combined with samples/);
});

/** Recovers the tune of a score and compares both; the samples of the recovery are in `samples`. */
async function recovered(original) {
  const engine = sharedEngine(), bytes = bytesOf(original);
  const result = await reconstructSid(bytes, { engine, seconds: 5, audible: true });
  const { report } = await judgeReplica({ bytes }, { bytes: bytesOf(result.score) }, { seconds: 4, engine, audioEngine: engine, registersOnly: true });
  return { samples: YAML.parse(result.score).samples, report };
}
const HIT = { synth: { osc: "sine", freq: 300, ms: 180 } };

test("an audible reconstruction gets samples of the volume register back next to the notes", { timeout: 120_000 }, async () => {
  const tune = score("1.8", [{ id: "main", address: "$D400", model: "8580", volume: 15 }], { defs: { hit: HIT }, triggers: [{ sample: "hit", at_beat: [1, 4, 6] }] });
  const { samples, report } = await recovered(tune);
  assert.equal(samples.method, undefined);
  assert.ok(Math.abs(samples.rate - 4000) < 60, `${samples.rate} Hz`);
  // The sound that plays three times is stored once.
  assert.ok(samples.triggers.some(({ at }) => at.length >= 3), JSON.stringify(samples.triggers));
  assert.ok(report.score >= 97, `${report.score} ${JSON.stringify(report.groups.slice(0, 3))}`);
});

test("an audible reconstruction of a tune of samples alone keeps their start", { timeout: 120_000 }, async () => {
  const { report } = await recovered({ sidwave: "1.8", title: "Samples alone", tempo: 120, voices: [],
    samples: { rate: 5000, defs: { hit: HIT }, triggers: [{ sample: "hit", at_beat: [2, 3, 5, 6] }] }, timeline: [{ bars: 2 }] });
  assert.ok(report.score >= 95, `${report.score} ${JSON.stringify(report.groups.slice(0, 3))}`);
});
