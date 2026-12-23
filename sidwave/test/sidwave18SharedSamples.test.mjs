// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: a sample definition that shares the memory of another one, and the recovery that uses it.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { recoverSamples } from "../src/reconstruct/oscillatorSamples.js";
import { shareSamples } from "../src/reconstruct/sharedSamples.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

/** Levels 1 to 14 in an order without repetition. */
const noise = (length, seed) => { let state = seed; return Array.from({ length }, () => { state = (state * 1103515245 + 12345) & 0x7fffffff; return 1 + (state >> 16) % 14; }); };
const hex = (levels) => levels.map((level) => level.toString(16)).join("");
const score = (defs, triggers, method = "volume_fast") => YAML.stringify({ sidwave: "1.8", tempo: 150, samples: { method, rate: 5000, defs, triggers }, voices: [], timeline: [{ bars: 1 }] });
const bytesOf = (text) => new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);

/** The values of the volume register after a time, without repetitions of one value. */
async function volumes(sid, from, to) {
  const { records, count } = await sharedEngine().trace({ sid, seconds: 1.5, clock: "PAL" });
  const list = [];
  for (let i = 0; i < count; i += 1) if (records[4 * i + 1] === 24 && records[4 * i + 3] >= from * 985_248 && records[4 * i + 3] < to * 985_248) list.push(records[4 * i + 2] & 15);
  return list;
}

test("a definition with of plays the rest of another sample and takes no memory for data", async () => {
  const data = noise(1500, 7), own = { a: { hex: hex(data) } };
  const both = bytesOf(score({ ...own, b: { of: "a", skip: 500 } }, [{ sample: "a", at_beat: [0] }, { sample: "b", at_beat: [2] }]));
  const copied = bytesOf(score({ ...own, b: { hex: hex(data.slice(500)) } }, [{ sample: "a", at_beat: [0] }, { sample: "b", at_beat: [2] }]));
  assert.equal(copied.length - both.length, 501, "the data and its end mark are saved");
  // The song starts 0.37 seconds into the trace, and beat 2 follows 0.8 seconds later.
  const [shared, stored] = [await volumes(both, 1.1, 1.45), await volumes(copied, 1.1, 1.45)];
  assert.ok(shared.length > 900 && hex(stored).includes(hex(data.slice(502, 900))), `${stored.length} values`);
  assert.deepEqual(shared, stored);
});

test("a wrong share is refused with the field", () => {
  const parse = (defs, method) => () => parseSidwave(score(defs, [{ sample: "b", at_beat: [0] }], method));
  const a = { hex: hex(noise(200, 1)) };
  assert.throws(parse({ a, b: { of: "c", skip: 2 } }), /defs\.b\.of/);
  assert.throws(parse({ a, b: { of: "a", skip: 3 } }), /defs\.b\.skip: expected an even number/);
  assert.throws(parse({ a, b: { of: "a", skip: 400 } }), /defs\.b\.skip/);
  assert.throws(parse({ a: { ...a, loop: true }, b: { of: "a", skip: 2 } }), /looping/);
  assert.throws(parse({ a, b: { of: "a", skip: 2 } }, "volume"), /volume_fast/);
  assert.throws(parse({ a, c: { of: "a", skip: 2 }, b: { of: "c", skip: 2 } }), /its own source/);
});

/** What the starts play: each goes on to the next one, and a recording ends with the volume of the pauses. */
function played({ recordings, starts }, length, rest, size) {
  const out = new Uint8Array(length).fill(rest);
  const all = starts.flatMap(({ recording, skip, at }) => at.map((call) => ({ recording, skip, call }))).sort((a, b) => a.call - b.call);
  all.forEach(({ recording, skip, call }, i) => {
    const end = all[i + 1] ? all[i + 1].call * size : length;
    for (let k = call * size; k < end; k += 1) out[k] = recordings[recording]?.[skip + k - call * size] ?? rest;
  });
  return out;
}

/** A stream of parts of one recording at places that fit no grid, with pauses in between. */
function pieces() {
  const long = noise(3000, 99), values = [];
  [[0, 3000], [400, 900], [1000, 2600], [203, 1500], [0, 700], [1801, 3000], [0, 3000], [777, 2222]].forEach(([from, to], i) => {
    values.push(...new Array(130 + 37 * i).fill(15), ...long.slice(from, to));
  });
  return Uint8Array.from([...values, ...new Array(300).fill(15)]);
}

test("a stream that repeats parts of a sound at any distance is stored once", () => {
  const values = pieces(), size = 100, shared = shareSamples(values, 15, (sample) => sample / size);
  const stored = shared.recordings.reduce((sum, data) => sum + data.length, 0);
  assert.ok(stored < 4600, `${stored} of ${values.length} samples`);
  // A start in the middle of a byte is one sample late.
  const out = played(shared, values.length, 15, size);
  let wrong = 0;
  for (let i = 1; i < values.length; i += 1) if (out[i] !== values[i] && out[i] !== values[i - 1]) wrong += 1;
  assert.ok(wrong < 40, `${wrong} samples differ`);
});

test("a recovered stream shares its memory only when it would not fit otherwise", () => {
  const values = pieces(), period = 100, cycles = Float64Array.from(values, (_, i) => i * period);
  const recover = (room) => recoverSamples({ sid: 0, rest: 15, period, values, cycles }, 1_000_000, 10_000, (cycle) => cycle / 10_000, room);
  const tight = recover(2600), wide = recover(20_000);
  assert.ok(Object.values(tight.block.defs).some((def) => def.of), "the recordings are shared");
  assert.ok(tight.block.rate > 9000 && !tight.dropped, `${tight.block.rate} Hz`);
  assert.ok(Object.values(wide.block.defs).every((def) => !def.of));
});

for (const [method, data, most] of [["volume_fast", { b64: Buffer.alloc(8, 0x5a).toString("base64") }, 16], ["oscillator", { levels: Buffer.alloc(8, 90).toString("base64") }, 16]]) test(`${method}: a further sample costs little more than its data`, () => {
  // Each start once had its own routine of 26 bytes and more.
  const size = (count) => {
    const names = Array.from({ length: count }, (_, i) => `s${i}`);
    return compileSidwaveToPrg(parseSidwave(YAML.stringify({ sidwave: "1.8", tempo: 120, cpu: "turbo",
      samples: { method, rate: 5000, ...(method === "oscillator" ? { on_voice: 3 } : {}), defs: Object.fromEntries(names.map((name) => [name, data])), triggers: names.map((sample, i) => ({ sample, at_beat: [i / 8] })) },
      voices: [], timeline: [{ bars: 4 }] }))).prg.length;
  };
  const each = (size(100) - size(20)) / 80;
  assert.ok(each <= most, `${each} bytes for each sample of 8 bytes`);
});
