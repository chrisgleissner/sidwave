// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: attacks that are shaped within one player call (`hard_restart.regate` and `hard_restart.start_level`), in
// the player and in scores that are recovered from a tune.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { differentStarts, reconstructSid } from "../src/reconstruct/reconstruct.js";
import { judgeReplica } from "../src/replica/replica.js";
import { attacksOf } from "../src/replica/attacks.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const PAL = 985_248;
const score = (hard_restart, { player = {}, sidwave = "1.8", length = 0.05, sids, call_rate = 50, adsr = [10, 9, 8, 6] } = {}) => YAML.stringify({
  sidwave, tempo: 150, ...(call_rate ? { call_rate } : {}), player: { soft_start: false, ...player }, ...(sids ? { sids } : {}),
  instruments: { a: { waveform: "saw", adsr, hard_restart } },
  voices: [{ id: 1, instrument: "a", patterns: { a: { length, groove: "C4 E4 G4 C5" } } }],
  timeline: [{ bars: 1, layers: { v1: "a" } }],
});
const bytesOf = (text) => new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);

/** Writes to the control register, attack/decay and sustain/release of voice 1 as `[register, value, cycle]`, one list per call. */
async function calls(text, seconds = 1) {
  const { records, count } = await sharedEngine().trace({ sid: bytesOf(text), seconds, clock: "PAL" });
  const list = [];
  let last = -1e9;
  for (let i = 0; i < count; i += 1) {
    const [, register, value, cycle] = records.subarray(4 * i, 4 * i + 4);
    if (cycle - last > 5000) list.push([]);
    last = cycle;
    if (register >= 4 && register <= 6) list.at(-1).push([register, value, cycle]);
  }
  return list;
}
const attacks = (list) => list.filter((writes) => writes.some(([register, value], i) => register === 4 && !(value & 1) && writes.slice(i).some(([next, on]) => next === 4 && on & 1)));

for (const steady_writes of [false, true]) test(`regate starts a note in every call${steady_writes ? " with steady writes" : ""}`, async () => {
  // Four notes last a twentieth of a bar of 1.6 seconds, which is one call each.
  const list = attacks(await calls(score({ frames: 0, regate: true }, { player: { steady_writes } })));
  assert.ok(list.length > 25, `${list.length} attacks in a second`);
  for (const writes of list.slice(2)) {
    const control = writes.filter(([register]) => register === 4).map(([, value]) => value);
    assert.equal(control[0], 0x20, "the gate goes off first");
    assert.equal(control.at(-1), 0x21);
  }
});

for (const steady_writes of [false, true]) test(`regate does nothing when the wavetable has switched off the gate before${steady_writes ? " with steady writes" : ""}`, async () => {
  const text = (steps) => score({ frames: 0, regate: true }, { player: { steady_writes }, length: 0.125 }).replace("    waveform: saw\n", `    waveform: saw\n    wavetable: ${JSON.stringify(steps)}\n`);
  const controls = async (steps) => (await calls(text(steps))).slice(4, 40).map((writes) => writes.filter(([register]) => register === 4).length);
  assert.ok((await controls([{ wave: "saw", calls: 1 }, { gate: false, calls: 1 }])).every((count) => count === 1), "each call writes the control register once");
  assert.ok((await controls([{ wave: "saw", calls: 1 }])).some((count) => count > 1), "a gate that is still on goes off first");
});

test("the note before sounds up to the call of the attack", async () => {
  const gates = (list) => list.slice(4, 40).filter((writes) => writes.length && !(writes.at(-1)[1] & 1) && writes.at(-1)[0] === 4).length;
  const long = { length: 0.125 };
  assert.equal(gates(await calls(score({ frames: 0, regate: true }, long))), 0, "no call ends with the gate off");
  assert.ok(gates(await calls(score({ frames: 0 }, long))) >= 3, "without regate the call before each attack does");
});

for (const steady_writes of [false, true]) test(`the gate stays off for the given time with its own envelope${steady_writes ? " with steady writes" : ""}`, async () => {
  const [, , writes] = attacks(await calls(score({ frames: 0, regate: 1500, adsr: [1, 2, 3, 0] }, { player: { steady_writes }, length: 0.125 })));
  const at = (register, value) => writes.find(([r, v]) => r === register && v === value)?.[2];
  const off = at(4, 0x20), on = writes.find(([r, v, cycle]) => r === 4 && v & 1 && cycle > off)[2];
  assert.ok(on - off > 1400 && on - off < 1950, `${on - off} cycles`);
  assert.ok(at(5, 0x12) > off && at(5, 0x12) < off + 100);
  assert.ok(at(6, 0x30) > off && at(6, 0x30) < off + 100);
  assert.ok(at(5, 0xa9) > off + 1400 && at(5, 0xa9) < on, "the envelope of the note comes before its gate");
});

test("with steady writes the gaps of notes that start together pass at the same time", async () => {
  const gaps = { 1: 1500, 2: 1200, 3: 2100 }, text = YAML.parse(score({ frames: 0, regate: 1500 }, { player: { steady_writes: true }, length: 0.125 }));
  for (const [id, regate] of Object.entries(gaps)) text.instruments[`g${id}`] = { waveform: "saw", adsr: [10, 9, 8, 6], hard_restart: { frames: 0, regate, adsr: [0, 0, 0, 0] } };
  text.voices = Object.keys(gaps).map((id) => ({ ...text.voices[0], id: Number(id), instrument: `g${id}` }));
  text.timeline[0].layers = { v1: "a", v2: "a", v3: "a" };
  const { records, count } = await sharedEngine().trace({ sid: bytesOf(YAML.stringify(text)), seconds: 1, clock: "PAL" });
  const off = {}, seen = { 1: [], 2: [], 3: [] };
  for (let i = 0; i < count; i += 1) {
    const [, register, value, cycle] = records.subarray(4 * i, 4 * i + 4), id = (register - 4) / 7 + 1;
    if (!seen[id] || cycle < 100_000) continue;
    if (!(value & 1)) off[id] ??= cycle;
    else if (off[id]) {
      // Longer than one call is the end of a note and not a gap.
      if (cycle - off[id] < PAL / 50) seen[id].push([off[id], cycle]);
      off[id] = undefined;
    }
  }
  // The end of a gap is the write that switches the gate on. The registers of the voices before are written in between.
  for (const [id, regate] of Object.entries(gaps)) {
    assert.ok(seen[id].length > 2, `voice ${id} has ${seen[id].length} gaps`);
    for (const [from, to] of seen[id]) assert.ok(to - from > regate - 200 && to - from < Math.max(regate, 1500) + 700, `voice ${id}: ${to - from} cycles`);
  }
  assert.ok(seen[3][0][1] - seen[1][0][0] < 2900, `all three attacks take ${seen[3][0][1] - seen[1][0][0]} cycles`);
});

for (const steady_writes of [false, true]) test(`start_level raises the envelope with the fastest attack${steady_writes ? " with steady writes" : ""}`, async () => {
  const list = await calls(score({ frames: 2, start_level: 40 }, { player: { steady_writes }, length: 0.25 }));
  const writes = list.filter((call) => call.some(([register, value]) => register === 5 && value === 0) && call.some(([register, value]) => register === 4 && value & 1))[1];
  const on = writes.find(([register, value]) => register === 4 && value & 1)[2];
  const slow = writes.find(([register, value, cycle]) => register === 5 && value === 0xa9 && cycle > on)[2];
  assert.ok(Math.abs((slow - on) / 9 - 40) < 6, `${(slow - on) / 9} levels`);
});

test("the shape of an attack works on a second SID", async () => {
  const text = YAML.parse(score({ frames: 0, regate: 600, start_level: 20 }, { sids: [{ id: "a", address: "$D400" }, { id: "b", address: "$D420" }], length: 0.125 }));
  text.voices.push({ ...text.voices[0], id: 2, sid: "b", channel: 1 });
  text.timeline[0].layers.v2 = "a";
  const { records, count } = await sharedEngine().trace({ sid: bytesOf(YAML.stringify(text)), seconds: 1, clock: "PAL" });
  const seen = new Map();
  for (let i = 0; i < count; i += 1) if (records[4 * i + 1] === 4) seen.set(records[4 * i], [...(seen.get(records[4 * i]) ?? []), records[4 * i + 2]]);
  const [first, second] = [...seen.values()].map((values) => values.join(",").match(/33,32,33/g)?.length ?? 0);
  assert.ok(first >= 3 && second === first, `${first} and ${second} attacks`);
});

test("wrong values are refused with the field", () => {
  const parse = (hard_restart, options) => () => parseSidwave(score(hard_restart, options));
  assert.throws(parse({ frames: 2, regate: true }), /hard_restart\.regate: needs frames: 0/);
  assert.throws(parse({ frames: 0, regate: 9999 }), /hard_restart\.regate/);
  assert.throws(parse({ frames: 0, regate: "yes" }), /hard_restart\.regate/);
  assert.throws(parse({ start_level: 0 }), /hard_restart\.start_level/);
  assert.throws(parse({ frames: 0, adsr: [0, 0, 0, 0] }), /zero frames disables the restart/);
  for (const field of [{ frames: 0, regate: true }, { start_level: 9 }]) assert.throws(parse(field, { sidwave: "1.7", call_rate: 0, length: 0.25 }), /regate|start_level/);
});

test("a tune with shaped attacks is recovered with the same fields and sounds the same", async () => {
  const engine = sharedEngine();
  for (const [hard_restart, expected] of [
    [{ frames: 0, regate: true }, /regate: true/],
    [{ frames: 0, regate: 1500, adsr: [0, 0, 0, 0] }, /regate: 1[4-9]00\n\s+adsr: \[0, 0, 0, 0\]/],
    [{ frames: 2, start_level: 40 }, /start_level: (36|40|44)/],
  ]) {
    const sid = bytesOf(score(hard_restart, { length: 0.25, player: { steady_writes: true }, adsr: [6, 9, 4, 6] }));
    const { score: yaml } = await reconstructSid(sid, { engine, seconds: 6, audible: true });
    assert.match(yaml, expected);
    const { report } = await judgeReplica({ bytes: sid }, { bytes: bytesOf(yaml) }, { seconds: 5, engine, audioEngine: engine, registersOnly: true });
    assert.equal(report.score, 100, JSON.stringify(report.groups[0]));
  }
});

test("a noise hit in the call before the next attack is recovered", async () => {
  // Each note lasts ten calls. The table switches the gate off for the last one and changes the waveform there.
  const engine = sharedEngine(), text = YAML.parse(score({ frames: 0, regate: true }, { player: { steady_writes: true }, length: 0.25, call_rate: 100 }));
  text.instruments.a.wavetable = [{ wave: "saw", calls: 9 }, { wave: "noise", gate: false, calls: 1 }];
  const sid = bytesOf(YAML.stringify(text)), { score: yaml } = await reconstructSid(sid, { engine, seconds: 6, audible: true });
  const hits = async (bytes) => {
    const { records, count } = await engine.trace({ sid: bytes, seconds: 5, clock: "PAL" });
    let hits = 0, control = 0;
    for (let i = 0; i < count; i += 1) if (records[4 * i + 1] === 4) {
      if (records[4 * i + 2] === 0x80 && control !== 0x80) hits += 1;
      control = records[4 * i + 2];
    }
    return hits;
  };
  const [original, recovered] = [await hits(sid), await hits(bytesOf(yaml))];
  assert.ok(original > 20 && Math.abs(original - recovered) <= 1, `${recovered} of ${original} hits`);
});

test("a start level is reached at once after a note with a slow release", async () => {
  // The restart keeps the fastest release, so the counter of the envelope is ready for the fast attack. The sustain/release of
  // the note must not reach the chip before the gate goes on.
  for (const steady_writes of [false, true]) {
    const sid = bytesOf(score({ frames: 2, adsr: [0, 0, 12, 0], start_level: 60 }, { length: 0.25, player: { steady_writes }, adsr: [9, 9, 12, 12] }));
    const attacks = attacksOf(await sharedEngine().trace({ sid, seconds: 3, clock: "PAL" })).slice(1);
    assert.ok(attacks.length > 8);
    for (const { wait } of attacks) assert.ok(wait < 1000, `the envelope rises after ${wait} cycles`);
  }
});

test("a note that starts without a gate ends the note before with its own release", async () => {
  // The second note only closes the gate, with the fastest release. Written after the gate, the release would begin 33 ms late.
  for (const steady_writes of [false, true]) {
    const doc = YAML.parse(score({ frames: 0, regate: true }, { length: 0.25, player: { steady_writes }, adsr: [0, 0, 15, 9] }));
    doc.instruments.off = { waveform: "saw", adsr: [0, 0, 0, 0], hard_restart: { frames: 0, regate: true }, wavetable: [{ wave: "saw", gate: false, frames: 20 }] };
    doc.voices[0].patterns.a.groove = "C4 C4@off C4 C4@off";
    let gate = 0;
    const ends = (await calls(YAML.stringify(doc), 2)).filter((writes) => {
      const was = gate;
      for (const [register, value] of writes) if (register === 4) gate = value & 1;
      return was && !gate;
    });
    const [first] = ends;
    assert.ok(first, "a note is ended");
    const at = (register) => first.findIndex(([r]) => r === register);
    assert.ok(at(6) < at(4), `${steady_writes}: ${first.map(([r, v]) => `${r}=${v.toString(16)}`).join(" ")}`);
  }
});

/** The time from the gate to the rise of the envelope for each attack of voice 1, in milliseconds. */
const waits = async (sid, seconds = 3) => attacksOf(await sharedEngine().trace({ sid, seconds, clock: "PAL" })).filter(({ voice }) => voice === 0).slice(1).map(({ wait }) => 1000 * wait / PAL);

for (const [name, options] of [["the plain player", {}], ["steady writes", { player: { steady_writes: true } }]]) test(`late_start lets every attack begin late with ${name}`, async () => {
  // Without a restart the gate goes off 20 ms before, or in the same call. The counter can be on its way to 32768 since then.
  for (const [frames, regate] of [[2], [0], [0, true]]) {
    const of = async (late_start) => waits(bytesOf(score({ frames, ...(regate ? { regate } : {}), late_start }, { ...options, length: 0.5, adsr: [2, 9, 8, 6] })));
    const [late, usual] = [await of(true), await of(false)];
    assert.ok(late.length > 8 && late.every((wait) => wait > (frames ? 32 : 12) && wait < 36), `${frames}: ${late}`);
    // Without it, the state of the counter decides, and after a hard restart most attacks begin at once.
    if (frames) assert.ok(usual.length > 8 && 2 * usual.filter((wait) => wait > 12).length < usual.length, `${frames} without: ${usual}`);
  }
});

test("late_start refuses what it cannot do", () => {
  assert.throws(() => parseSidwave(score({ late_start: 1 })), /late_start: expected a boolean/);
  for (const other of [{ start_level: 40 }, { frames: 0, regate: 1500 }, { frames: 0, regate: true, adsr: [0, 0, 0, 0] }]) assert.throws(() => parseSidwave(score({ late_start: true, ...other })), /late_start: cannot be combined/);
  assert.throws(() => parseSidwave(score({ late_start: true }, { sidwave: "1.7", call_rate: 0 })), /late_start/);
});

test("the start of each attack is recovered from a tune with samples", { timeout: 120_000 }, async () => {
  // Two instruments take turns: one begins at once, the other one late. The samples play on another voice.
  const text = YAML.stringify({ sidwave: "1.8", tempo: 150, call_rate: 50, player: { soft_start: false },
    samples: { method: "oscillator", on_voice: 3, rate: 7000, defs: { tone: { synth: { osc: "sine", freq: 440, ms: 400 } } }, triggers: [{ sample: "tone", bar: 1, beat: 1 }, { sample: "tone", bar: 2, beat: 1 }, { sample: "tone", bar: 3, beat: 1 }] },
    instruments: { now: { waveform: "saw", adsr: [2, 6, 8, 4] }, late: { waveform: "pulse", adsr: [2, 6, 8, 4], hard_restart: { late_start: true } } },
    voices: [{ id: 1, instrument: "now", patterns: { a: { length: 0.5, groove: "C4 E4@late G4 C5@late" } } }], timeline: [{ bars: 3, layers: { v1: "a" } }] });
  const sid = bytesOf(text), late = (list) => list.map((wait) => wait > 20);
  const { score: yaml } = await reconstructSid(sid, { engine: sharedEngine(), seconds: 4, audible: true });
  const [own, again] = [late(await waits(sid)), late(await waits(bytesOf(yaml)))];
  assert.ok(own.includes(true) && own.includes(false));
  assert.deepEqual(again.slice(0, own.length - 1), own.slice(0, again.length).slice(0, own.length - 1));
});

test("attacks of the score that begin on the other side than in the tune are found at any lag", () => {
  const attack = (cycle, late, voice = 0) => ({ chip: 0, voice, cycle, wait: late ? 33_000 : 300, late });
  const own = [attack(1_000, false), attack(41_000, true), attack(90_000, false), attack(90_000, true, 1), attack(200_000, true)];
  const others = own.map((each, i) => ({ ...each, cycle: each.cycle + 25_000 + 40 * i, late: i === 1 || i === 3 ? !each.late : each.late })).slice(0, 4);
  assert.deepEqual(differentStarts(own, others), [own[1], own[3]]);
  assert.deepEqual(differentStarts(own, []), []);
});

test("a tune without samples whose attacks begin late is recovered with late attacks", { timeout: 120_000 }, async () => {
  // Every second note begins late. The registers alone do not say so, and the score starts at another state of the counter.
  const text = score({ frames: 2 }, { length: 0.5, adsr: [2, 9, 8, 6] });
  const doc = YAML.parse(text), [name] = Object.keys(doc.instruments);
  doc.instruments.late = { ...doc.instruments[name], waveform: "tri", hard_restart: { frames: 2, late_start: true } };
  doc.voices = [{ id: 1, instrument: name, patterns: { a: { length: 0.5, groove: "C4 E4@late G4 C5@late" } } }];
  doc.timeline = [{ bars: 3, layers: { v1: "a" } }];
  const sid = bytesOf(YAML.stringify(doc)), late = (list) => list.map((wait) => wait > 20);
  const { score: yaml } = await reconstructSid(sid, { engine: sharedEngine(), seconds: 4, audible: true });
  const [own, again] = [late(await waits(sid)), late(await waits(bytesOf(yaml)))], n = Math.min(own.length, again.length) - 1;
  assert.ok(n > 6 && own.includes(true));
  assert.match(yaml, /late_start: true/);
  assert.deepEqual(again.slice(0, n), own.slice(0, n));
});
