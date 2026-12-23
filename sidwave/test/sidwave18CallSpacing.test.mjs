// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: player calls at uneven distances (`call_spacing`), SIDs at $DE00 to $DFE0, and the recovery of tunes whose
// player calls are uneven, close together or hidden behind repeated writes.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { buildIr, joinCalls, splitRepeatedCalls } from "../src/reconstruct/ir.js";
import { irOfTrace, playerCalls, reconstructSid } from "../src/reconstruct/reconstruct.js";
import { judgeReplica } from "../src/replica/replica.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const FRAME = 19_656;
const score = (extra = {}, sidwave = "1.8") => YAML.stringify({
  sidwave, tempo: 150, player: { soft_start: false }, ...extra,
  instruments: { a: { waveform: "saw", adsr: [0, 9, 8, 6], wavetable: [{ wave: "saw", note: "+0" }, { wave: "saw", note: "+7" }, { wave: "saw", note: "+12" }], loop: 0 } },
  voices: [{ id: 1, ...(extra.sids ? { sid: extra.sids[0].id, channel: 1 } : {}), instrument: "a", patterns: { a: { length: 1, groove: "C4 E4 G4 C5" } } }],
  timeline: [{ bars: 2, layers: { v1: "a" } }],
});
const bytesOf = (text) => new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);

/** Cycles of the first write of each player call. */
async function starts(bytes, seconds = 2) {
  const { records, count } = await sharedEngine().trace({ sid: bytes, seconds, clock: "PAL" });
  const list = [];
  for (let i = 0, last = -1e9; i < count; i += 1) {
    const cycle = records[4 * i + 3];
    if (cycle - last > 2500) list.push(cycle);
    last = cycle;
  }
  return list.slice(4);
}

test("call_spacing repeats a pattern of distances between the player calls", async () => {
  const times = await starts(bytesOf(score({ call_rate: 100.249, call_spacing: [1, 3] })));
  const distances = times.slice(1).map((time, i) => time - times[i]);
  assert.ok(distances.length > 150);
  const short = distances[0] < FRAME / 2 ? 0 : 1;
  distances.forEach((distance, i) => {
    const expected = i % 2 === short ? FRAME / 4 : 3 * FRAME / 4;
    assert.ok(Math.abs(distance - expected) < 700, `call ${i}: ${distance} instead of ${expected}`);
  });
});

test("call_spacing needs a rate and sensible steps", () => {
  const parse = (extra, version) => () => parseSidwave(score(extra, version));
  assert.throws(parse({ call_spacing: [1, 2] }), /call_spacing/);
  assert.throws(parse({ call_rate: 100, call_spacing: [1] }), /call_spacing/);
  assert.throws(parse({ call_rate: 100, call_spacing: [1, 40] }), /call_spacing/);
  assert.throws(parse({ call_rate: 400, call_spacing: [1, 9] }), /call_spacing/);
  assert.throws(parse({ call_rate: 100, call_spacing: [1, 2] }, "1.7"), /need sidwave: 1.8/);
});

test("a tune with uneven calls is recovered with their spacing and sounds the same", async () => {
  const engine = sharedEngine(), sid = bytesOf(score({ call_rate: 100.249, call_spacing: [1, 3] }));
  const { score: text } = await reconstructSid(sid, { engine, seconds: 6, audible: true });
  assert.ok([[1, 3], [3, 1]].some((spacing) => YAML.parse(text).call_spacing?.join() === spacing.join()), text.match(/call_\w+:.*/g)?.join(" "));
  const { report } = await judgeReplica({ bytes: sid }, { bytes: bytesOf(text) }, { seconds: 5, engine, audioEngine: engine, registersOnly: true });
  assert.equal(report.score, 100, JSON.stringify(report.groups[0]));
});

test("the long distance stays at the same call of a recovered tune that starts with writes of its own", async () => {
  // The calls before the first note become `player.start`, and they use the distances first. Four lengths of the start, one for each call of the pattern.
  const engine = sharedEngine();
  /** The distances between the calls from the first gate on, in fifths of a frame. */
  const distances = async (sid) => {
    const { records, count } = await engine.trace({ sid, seconds: 2, clock: "PAL" });
    const calls = [];
    let gate = -1;
    for (let i = 0, last = -1e9; i < count; i += 1) {
      const [, reg, value, cycle] = records.subarray(4 * i, 4 * i + 4);
      if (cycle - last > 2500) calls.push(cycle);
      last = cycle;
      if (gate < 0 && reg === 4 && value & 1) gate = calls.length - 1;
    }
    return calls.slice(gate + 1, gate + 41).map((cycle, i) => Math.round((cycle - calls[gate + i]) / (FRAME / 5)));
  };
  for (const steps of [1, 2, 3, 4]) {
    const start = Array.from({ length: steps }, (_, i) => [{ reg: "$D416", value: 10 + i }, { reg: "$D40B", value: 8 }]);
    const sid = bytesOf(score({ call_rate: 200.498, call_spacing: [1, 1, 1, 2], player: { soft_start: false, start } }));
    const { score: text } = await reconstructSid(sid, { engine, seconds: 6, audible: true });
    assert.ok(YAML.parse(text).player.start?.length, `${steps} steps: the score has start steps`);
    const played = await distances(sid);
    assert.deepEqual([...new Set(played)].sort(), [1, 2]);
    assert.deepEqual(await distances(bytesOf(text)), played, `${steps} steps`);
  }
});

test("a SID can lie at $DE00 to $DFE0 since 1.8", () => {
  const sids = (address) => ({ sids: [{ id: "main", address: "$D400" }, { id: "second", address }] });
  for (const address of ["$DE00", "$DF80", "$DFE0"]) assert.equal(parseSidwave(score(sids(address))).sids[1].address, Number.parseInt(address.slice(1), 16));
  for (const address of ["$DE10", "$DC00", "$E000"]) assert.throws(() => parseSidwave(score(sids(address))), /SID address/);
  assert.throws(() => parseSidwave(score(sids("$DE00"), "1.7")), /SID address/);
});

test("a tune with a second SID at $DF00 is recovered with it", async () => {
  const text = YAML.parse(score({ sids: [{ id: "main", address: "$D400" }, { id: "second", address: "$DF00" }] }));
  text.voices.push({ ...text.voices[0], id: 2, sid: "second", channel: 1 });
  text.timeline[0].layers.v2 = "a";
  const engine = sharedEngine(), sid = bytesOf(YAML.stringify(text));
  const recovered = await reconstructSid(sid, { engine, seconds: 5, audible: true });
  assert.deepEqual(parseSidwave(recovered.score).sids.map(({ address }) => address), [0xd400, 0xdf00]);
  const { report } = await judgeReplica({ bytes: sid }, { bytes: bytesOf(recovered.score) }, { seconds: 4, engine, audioEngine: engine, registersOnly: true });
  assert.equal(report.score, 100, JSON.stringify(report.groups[0]));
});

const traced = (writes, frames) => ({ records: Float64Array.from(writes), count: writes.length / 4, clock: "PAL", originCycle: 0, horizonCycles: frames * FRAME });
/** All registers of voice 1 and the volume, once per call. */
const call = (cycle, k) => [k & 255, 0x10 + (k >> 8), 0, 8, 0x41, 9, 0xa0].flatMap((value, reg) => [0, reg, value, cycle + 10 * reg]).concat([0, 24, 15, cycle + 80]);

test("eight calls per frame are found although the pause between them is short", () => {
  const writes = Array.from({ length: 800 }, (_, k) => call(Math.round(k * FRAME / 8), k)).flat();
  const { calls } = irOfTrace(traced(writes, 101), { splitRepeats: true, burstGapCycles: 1000 });
  assert.ok(Math.abs(calls.length - 800) <= 1, `${calls.length} calls`);
});

test("joined calls keep the time of the attacks and the last value of each register", () => {
  // Eight calls per frame; the gate goes on in calls 9, 25 and 41, so the first call of a pair has an odd number.
  const step = FRAME / 8;
  const writes = Array.from({ length: 64 }, (_, k) => [0, 0, k, k * step, 0, 4, k % 16 >= 9 ? 0x41 : 0x40, k * step + 10]).flat();
  const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 8 * FRAME, burstGapCycles: 1000 });
  assert.equal(ir.calls.length, 64);
  const joined = joinCalls(ir, 2, step);
  assert.equal(joined.calls.length, 33);
  const attack = joined.calls.find(({ sids }) => sids[0].regs[4] & 1);
  assert.equal(attack.startCycle, 9 * step);
  assert.equal(attack.sids[0].regs[0], 10);
  assert.deepEqual(attack.sids[0].control[0], [0x41, 0x41]);
});

test("a gate pulse of one call is kept when calls are joined", () => {
  const step = FRAME / 8;
  const joined = (pulse) => {
    const writes = Array.from({ length: 64 }, (_, k) => [0, 0, k, k * step, 0, 4, pulse(k) ?? (k % 32 === 1 ? 0x41 : 0x40), k * step + 10]).flat();
    const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 8 * FRAME, burstGapCycles: 1000 });
    return joinCalls(ir, 2, step).calls.map(({ sids }) => sids[0].regs[4]);
  };
  // Calls 1 and 33 are the first of their pairs; a pulse in call 18 lies in the second one and only sets the test bit.
  const controls = joined((k) => k === 18 ? 0x09 : undefined);
  assert.deepEqual(controls.flatMap((value, i) => value & 1 ? [[i, value]] : []), [[1, 0x41], [9, 0x41], [17, 0x41]]);
});

test("a burst of several hundred thousand writes does not exhaust the stack", () => {
  const burst = Array.from({ length: 300_000 }, (_, i) => ({ sid: 0, reg: 24, value: i & 15, cycle: i }));
  assert.equal(splitRepeatedCalls([burst], 2000)[0].length, 300_000);
});

test("the shape of an attack within a call is read from the order of its writes", () => {
  const frame = (k, writes) => writes.flatMap(([reg, value, cycle]) => [0, reg, value, k * FRAME + cycle]);
  const attacksOf = (writes) => {
    const { calls } = buildIr(Float64Array.from([...frame(0, [[5, 0xfd, 0], [6, 0x0b, 10], [4, 0x41, 20]]), ...frame(1, [[4, 0x41, 0]]), ...frame(2, writes), ...frame(3, [[4, 0x41, 0]])]), { clock: "PAL", originCycle: 0, horizonCycles: 4 * FRAME });
    return calls.map(({ sids }) => sids[0].attacks?.[0]);
  };
  // The envelope of the gap counts, not the one that is set right before the gate goes on.
  assert.deepEqual(attacksOf([[4, 0x40, 0], [5, 0, 10], [6, 0, 20], [5, 0xfd, 1500], [6, 0x0b, 1510], [4, 0x41, 1520]])[2], { off: { cycles: 1480, ad: 0, sr: 0 } });
  assert.deepEqual(attacksOf([[4, 0x40, 0], [5, 0x0f, 10], [4, 0x41, 20], [5, 0xe0, 200]])[2], { level: 20, rate: 0 });
  assert.equal(attacksOf([[4, 0x40, 0], [5, 0xfd, 10], [4, 0x41, 60]])[2], undefined);
});

test("noise of one call stays when calls are joined, with its frequency", () => {
  const step = FRAME / 8;
  const writes = Array.from({ length: 64 }, (_, k) => [0, 1, k % 16 === 1 ? 0x90 : 0x20, k * step, 0, 4, k % 16 === 1 ? 0x81 : 0x41, k * step + 10]).flat();
  const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 8 * FRAME, burstGapCycles: 1000 });
  // The gate is on all the time, so each pair starts with an even call and its second call is noise; one call later it is the first.
  for (const shift of [0, 1]) {
    const calls = joinCalls({ ...ir, calls: ir.calls.slice(shift) }, 2, step).calls.map(({ sids }) => [sids[0].regs[4], sids[0].regs[1]]);
    assert.deepEqual(calls.filter(([control]) => control === 0x81), Array(4).fill([0x81, 0x90]), `shift ${shift}`);
  }
});

test("the peaks of a vibrato stay when calls are joined, and the notes of an arpeggio do not move", () => {
  const step = FRAME / 8, joined = (values) => {
    const writes = values.flatMap((value, k) => [0, 0, value & 255, k * step, 0, 1, value >> 8, k * step + 5, 0, 4, 0x21, k * step + 10]);
    const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 8 * FRAME, burstGapCycles: 1000 });
    return joinCalls(ir, 2, step).calls.map(({ sids }) => sids[0].regs[0] | sids[0].regs[1] << 8);
  };
  // The highest and the lowest value lie in the first call of a pair, whose second one gave the value before.
  const vibrato = [18600, 18800, 19000, 18800, 18600, 18400, 18200, 18000, 18200, 18400];
  const played = joined(Array.from({ length: 60 }, (_, k) => vibrato[k % 10]));
  assert.equal(Math.max(...played), 19000);
  assert.equal(Math.min(...played), 18000);
  // On the way between them each pair has the middle of its two values.
  const sweep = joined(Array.from({ length: 64 }, (_, k) => 10_000 + 100 * k));
  assert.ok(sweep.slice(2, 30).every((value, i, all) => value % 100 === 50 && (i === 0 || value - all[i - 1] === 200)), sweep.join(","));
  const chord = joined(Array.from({ length: 64 }, (_, k) => [8000, 10000, 12000, 14000][k % 4]));
  assert.deepEqual([...new Set(chord)], [10000, 14000]);
  // A jump of one call that comes back stays, wherever it lies in its pair.
  const jumps = joined(Array.from({ length: 64 }, (_, k) => k % 8 === 3 || k % 16 === 6 ? 7492 : 1873));
  assert.equal(jumps.filter((value) => value === 7492).length, 12);
  const turns = joined(Array.from({ length: 64 }, (_, k) => k % 2 ? 988 : 1978)).slice(2, 30);
  assert.ok(turns.every((value, i) => i === 0 || value !== turns[i - 1]), turns.join(","));
});

test("calls that follow each other closely in a busy part are told apart", async () => {
  // Four calls per frame. In every eighth frame the player is late, so only 1,500 cycles lie between its calls.
  const writes = [];
  for (let k = 0; k < 400; k++) {
    const busy = k % 32 < 8, start = 20_000 + k * FRAME / 4;
    for (let reg = 0; reg < 21; reg++) writes.push([0, reg, (k * 7 + reg) & 0x7f, Math.round(start + reg * (busy ? (FRAME / 4 - 1500) / 21 : 40))]);
  }
  const records = Float64Array.from(writes.flat()), trace = { records, count: writes.length, clock: "PAL", originCycle: 0, horizonCycles: 102 * FRAME };
  const calls = playerCalls(trace).calls;
  assert.ok(Math.abs(calls.length - 400) <= 1, `${calls.length} calls`);
});

test("noise and a pulse that take turns in every call both stay when calls are joined", () => {
  const step = FRAME / 8;
  const writes = Array.from({ length: 64 }, (_, k) => [0, 1, k % 2 ? 0x20 : 0x90, k * step, 0, 4, k % 2 ? 0x41 : 0x81, k * step + 10]).flat();
  const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 8 * FRAME, burstGapCycles: 1000 });
  const calls = joinCalls(ir, 2, step).calls.map(({ sids }) => `${sids[0].regs[4]} ${sids[0].regs[1]}`).slice(2, 30);
  assert.deepEqual([...new Set(calls)].sort(), [`${0x81} ${0x90}`, `${0x41} ${0x20}`].sort());
  assert.ok(calls.every((value, i) => i === 0 || value !== calls[i - 1]), calls.join(", "));
  // Two calls of noise and two of the pulse, so that each pair has one of both.
  const pairs = Array.from({ length: 64 }, (_, k) => [0, 4, (k + 1) % 4 < 2 ? 0x81 : 0x41, k * step + 10, 0, 1, k, k * step + 20]).flat();
  const controls = joinCalls(buildIr(Float64Array.from(pairs), { clock: "PAL", originCycle: 0, horizonCycles: 8 * FRAME, burstGapCycles: 1000 }), 2, step).calls.map(({ sids }) => sids[0].regs[4]).slice(2, 30);
  assert.ok(controls.every((value, i) => i === 0 || value !== controls[i - 1]), controls.join(","));
});

test("calls of a player that a sample interrupt slows down are separated although each voice is a burst of its own", () => {
  // Six voices on two SIDs, each written in a burst after a pause that is as long as the one between two calls.
  const call = (start, value, envelope) => Array.from({ length: 6 }, (_, k) => {
    const first = 7 * (k % 3);
    return [0, 1, 2, 3, 4, ...(envelope ? [5, 6] : [])].map((reg, i) => ({ sid: k < 3 ? 0 : 1, reg: first + reg, value: value + k, cycle: start + 1400 * k + 8 * i }));
  }).flat();
  const three = [...call(0, 10), ...call(8400, 20, true), ...call(16_800, 30)];
  assert.deepEqual(splitRepeatedCalls([three], 2000).map((group) => [group[0].cycle, group.length]), [[0, 30], [8400, 42], [16_800, 30]]);
  // One call that pauses between its voices stays one call, also when it writes a voice twice.
  const one = call(0, 10, true);
  assert.equal(splitRepeatedCalls([one], 2000).length, 1);
  assert.equal(splitRepeatedCalls([[...one, ...one.slice(0, 7).map((write) => ({ ...write, cycle: write.cycle + 8400 }))]], 2000).length, 1);
});
